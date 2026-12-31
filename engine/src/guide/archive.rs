//! Read back the exact archive produced by Niten. The only input is the
//! compressed byte stream. Never consult an installed package or the editor.
use super::*;
use flate2::bufread::GzDecoder;
use octofhir_canonical_core::package::{PackageIndex, PackageManifest};
use serde::Deserialize;
use std::io::Read;

pub(super) struct Verified {
    pub(super) manifest: Value,
    pub(super) definitions: Vec<Value>,
    pub(super) examples: Vec<Value>,
    pub(super) issues: Vec<Value>,
}

type Files = BTreeMap<String, Value>;

fn unpack(bytes: &[u8]) -> Result<Files, String> {
    let invalid = "The package archive is incomplete or damaged.";
    if bytes.len() > 32 * MIB {
        return Err("Compressed package exceeds 32 MiB.".into());
    }
    let mut archive = tar::Archive::new(GzDecoder::new(bytes).take(192 * MIB as u64));
    let mut files = Files::new();
    for entry in archive.entries().map_err(|_| invalid)? {
        let mut entry = entry.map_err(|_| invalid)?;
        if files.len() >= 25000
            || !entry.header().entry_type().is_file()
            || entry.size() > 16 * MIB as u64
        {
            return Err("Unexpected file type, file count or size in package.".into());
        }
        let path = entry.path_bytes();
        let name = std::str::from_utf8(&path)
            .ok()
            .and_then(|s| s.strip_prefix("package/"))
            .ok_or(invalid)?;
        let leaf = name.strip_prefix("example/").unwrap_or(name);
        if name.len() > 240
            || !leaf.ends_with(".json")
            || leaf.starts_with("..")
            || !leaf
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b))
        {
            return Err("Unexpected file path in package.".into());
        }
        let name = name.to_owned();
        let mut data = Vec::with_capacity(entry.size() as usize);
        if entry.read_to_end(&mut data).map_err(|_| invalid)? as u64 != entry.size() {
            return Err(invalid.into());
        }
        let resource = serde_json::from_slice(&data).map_err(|_| "Unreadable JSON in package.")?;
        if files.insert(name, resource).is_some() {
            return Err("Duplicate package file.".into());
        }
    }
    // tar stops at the first zero block. Check the other end block, gzip
    // checksum and end of input so truncated or concatenated data cannot pass.
    let mut reader = archive.into_inner();
    let mut tail = [0; 512];
    reader.read_exact(&mut tail).map_err(|_| invalid)?;
    if tail != [0; 512]
        || reader.read(&mut [0]).map_err(|_| invalid)? != 0
        || reader.limit() == 0
        || !reader.into_inner().into_inner().is_empty()
    {
        return Err(invalid.into());
    }
    Ok(files)
}

fn indexed(files: &mut Files, prefix: &str) -> Result<Vec<Value>, String> {
    let path = format!("{prefix}.index.json");
    let raw = files
        .remove(&path)
        .ok_or_else(|| format!("Missing {path}."))?;
    let idx = PackageIndex::deserialize(&raw).map_err(|_| format!("Invalid {path}."))?;
    let entries = list(&raw["files"]);
    if raw["index-version"] != 1 || entries.is_empty() || entries.len() != idx.files.len() {
        return Err(format!("Empty or inconsistent file list in {path}."));
    }
    // Retain index order for stable example numbering and reports.
    entries
        .iter()
        .map(|row| {
            let name = text(&row["filename"]);
            let meta = idx
                .files
                .get(name)
                .ok_or_else(|| format!("Invalid entry in {path}."))?;
            let file = files
                .remove(&format!("{prefix}{name}"))
                .ok_or_else(|| format!("Missing file listed in {path}."))?;
            let ty = text(&file["resourceType"]);
            let id = text(&file["id"]);
            if !valid_id(id)
                || !matches_re!(ty, r"^[A-Z][A-Za-z0-9]*$")
                || name != format!("{ty}-{id}.json")
                || meta.resource_type.as_deref() != Some(ty)
                || meta.id.as_deref() != Some(id)
                || (prefix.is_empty()
                    && (meta.url.as_deref() != file["url"].as_str()
                        || text(&file["url"]).is_empty()
                        || meta.version.as_deref() != file["version"].as_str()))
            {
                return Err(format!("Resource metadata does not match {path}."));
            }
            Ok(file)
        })
        .collect()
}

fn dependencies(
    ig: &Value,
    manifest: &PackageManifest,
    release: &str,
) -> Result<Vec<Value>, String> {
    let core = format!("hl7.fhir.r{}.core", &release[..1]);
    let mut missing: BTreeMap<_, _> = manifest
        .dependencies
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    if missing.get(core.as_str()) != Some(&release) || missing.contains_key(manifest.name.as_str())
    {
        return Err("Check the FHIR core version and package dependencies in package.json.".into());
    }
    if ig.get("dependsOn").is_some_and(|v| !v.is_array()) {
        return Err("Invalid ImplementationGuide.dependsOn.".into());
    }
    let mut uris = HashSet::new();
    for dep in list(&ig["dependsOn"]) {
        let id = text(&dep["packageId"]);
        let uri = text(&dep["uri"]);
        if id.is_empty()
            || reqwest::Url::parse(uri).is_err()
            || uri == ig["url"]
            || !uris.insert(uri)
            || missing.remove(id).is_none_or(|v| dep["version"] != v)
        {
            return Err("ImplementationGuide.dependsOn must identify each dependency once, with the package version in package.json.".into());
        }
    }
    missing.remove(core.as_str());
    Ok(missing.into_iter().map(|(id, version)| json!({
        "kind":"missing-guide-reference", "source":"ImplementationGuide",
        "path":"ImplementationGuide.dependsOn", "package":id,
        "message":format!("{id} {version} is listed in package.json only. Check that the installed package contains a matching ImplementationGuide with a canonical URL.")
    })).collect())
}

fn references(
    ig: &Value,
    definitions: &[Value],
    examples: &[Value],
    release: &str,
) -> Result<(), String> {
    let mut targets = HashMap::new();
    let mut profiles = HashMap::new();
    let mut urls = HashSet::new();
    for r in definitions {
        if !urls.insert(text(&r["url"])) {
            return Err("Duplicate canonical URL in package.".into());
        }
        if r["resourceType"] == "StructureDefinition" {
            if r["fhirVersion"].as_str().unwrap_or("4.0.1") != release
                || list(&r["snapshot"]["element"]).is_empty()
            {
                return Err(
                    "A profile has no snapshot or targets a different FHIR version.".into(),
                );
            }
            profiles.insert(text(&r["url"]), &r["type"]);
        }
    }
    if profiles.is_empty() {
        return Err("The guide must include at least one local profile or extension.".into());
    }
    for (group, example) in [(definitions, false), (examples, true)] {
        for r in group {
            if !example && r["resourceType"] == "ImplementationGuide" {
                continue;
            }
            let reference = format!("{}/{}", text(&r["resourceType"]), text(&r["id"]));
            if targets
                .insert(reference, (example, &r["resourceType"]))
                .is_some()
            {
                return Err("Duplicate FHIR resource in package.".into());
            }
        }
    }
    for entry in list(&ig["definition"]["resource"]) {
        let reference = text(&entry["reference"]["reference"]);
        let Some((example, ty)) = targets.remove(reference) else {
            return Err("A guide reference is duplicated or points to a missing file.".into());
        };
        let r4 = release == "4.0.1";
        let profile = if r4 {
            text(&entry["exampleCanonical"])
        } else {
            text(&entry["profile"][0])
        };
        if entry.get("exampleBoolean").is_some()
            || entry.get("exampleCanonical").is_some() != (example && r4)
            || entry.get("profile").is_some() != (example && !r4)
            || entry.get("isExample").is_some() != (example && !r4)
            || (example
                && !r4
                && (entry["isExample"] != true || list(&entry["profile"]).len() != 1))
            || (example && profiles.get(profile) != Some(&ty))
        {
            return Err("A guide example must link to a packaged profile of its resource type using the selected FHIR version.".into());
        }
    }
    if !targets.is_empty() {
        return Err("The guide does not list every packaged definition and example.".into());
    }
    Ok(())
}

pub(super) fn verify(bytes: &[u8]) -> Result<Verified, String> {
    let mut files = unpack(bytes)?;
    let manifest = files
        .remove("package.json")
        .ok_or("Missing package.json.")?;
    let pkg = PackageManifest::deserialize(&manifest).map_err(|_| "Invalid package.json.")?;
    let definitions = indexed(&mut files, "")?;
    let examples = if files.contains_key("example/.index.json") {
        indexed(&mut files, "example/")?
    } else {
        vec![]
    };
    if !files.is_empty() {
        return Err("A package file is missing from the index.".into());
    }
    let mut guides = definitions
        .iter()
        .filter(|r| r["resourceType"] == "ImplementationGuide");
    let ig = guides
        .next()
        .filter(|_| guides.next().is_none())
        .ok_or("Expected exactly one ImplementationGuide.")?;
    let release = text(&manifest["fhirVersions"][0]);
    let canonical = pkg.canonical.as_deref().unwrap_or("");
    if !matches!(release, "4.0.1" | "5.0.0" | "6.0.0-ballot5")
        || list(&manifest["fhirVersions"]).len() != 1
        || ig["fhirVersion"] != manifest["fhirVersions"]
        || pkg.package_type.as_deref() != Some("fhir.ig")
        || pkg.name != ig["packageId"]
        || pkg.name != ig["id"]
        || ig["title"] != manifest["title"]
        || pkg.version.is_empty()
        || pkg.version != ig["version"]
        || canonical.is_empty()
        || ig["url"] != format!("{canonical}/ImplementationGuide/{}", pkg.name)
    {
        return Err("The guide and package.json disagree on the package ID, version, canonical URL or FHIR release.".into());
    }
    let issues = dependencies(ig, &pkg, release)?;
    references(ig, &definitions, &examples, release)?;
    Ok(Verified {
        manifest,
        definitions,
        examples,
        issues,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::packages::pack_files;

    const IG: &str = "ImplementationGuide-org.example.demo.json";
    const SD: &str = "StructureDefinition-demo.json";
    const URL: &str = "https://example.org/StructureDefinition/demo";

    fn fixture(release: &str) -> Files {
        let guide = "https://example.org/ImplementationGuide/org.example.demo";
        let mut reference = json!({"reference":{"reference":"Patient/sample"}});
        if release == "4.0.1" {
            reference["exampleCanonical"] = json!(URL);
        } else {
            reference["profile"] = json!([URL]);
            reference["isExample"] = json!(true);
        }
        Files::from([
            (
                "package.json".into(),
                json!({
                    "name":"org.example.demo","version":"1.0.0","canonical":"https://example.org",
                    "type":"fhir.ig","fhirVersions":[release],
                    "dependencies":{(format!("hl7.fhir.r{}.core",&release[..1])):release,"org.example.base":"1.2.3"}
                }),
            ),
            (
                ".index.json".into(),
                json!({"index-version":1,"files":[
                    {"filename":SD,"resourceType":"StructureDefinition","id":"demo","url":URL,"version":"2.0.0"},
                    {"filename":IG,"resourceType":"ImplementationGuide","id":"org.example.demo","url":guide,"version":"1.0.0"}
                ]}),
            ),
            (
                IG.into(),
                json!({
                    "resourceType":"ImplementationGuide","id":"org.example.demo","packageId":"org.example.demo",
                    "url":guide,"version":"1.0.0","fhirVersion":[release],
                    "definition":{"resource":[{"reference":{"reference":"StructureDefinition/demo"}},reference]},
                    "dependsOn":[{"uri":"https://example.org/ImplementationGuide/base","packageId":"org.example.base","version":"1.2.3"}]
                }),
            ),
            (
                SD.into(),
                json!({
                    "resourceType":"StructureDefinition","id":"demo","type":"Patient","url":URL,
                    "fhirVersion":release,"version":"2.0.0","snapshot":{"element":[{"id":"Patient","path":"Patient"}]}
                }),
            ),
            (
                "example/.index.json".into(),
                json!({"index-version":1,"files":[
                    {"filename":"Patient-sample.json","resourceType":"Patient","id":"sample"}
                ]}),
            ),
            (
                "example/Patient-sample.json".into(),
                json!({"resourceType":"Patient","id":"sample"}),
            ),
        ])
    }

    #[test]
    fn independent_readback_of_all_three_releases() {
        for release in ["4.0.1", "5.0.0", "6.0.0-ballot5"] {
            let mut files = fixture(release);
            let result = verify(&pack_files(files.clone()).unwrap()).unwrap();
            assert!(result.issues.is_empty());
            assert_eq!(
                result.definitions,
                [&files[SD], &files[IG]].map(Clone::clone)
            );
            assert_eq!(result.examples[0], files["example/Patient-sample.json"]);
            assert_eq!(result.manifest, files["package.json"]);
            files.get_mut(SD).unwrap()["type"] = json!("Observation");
            assert!(verify(&pack_files(files).unwrap()).is_err());
        }
    }

    #[test]
    fn detects_stale_indexes_and_broken_links() {
        let files = fixture("4.0.1");
        for (file, path) in [
            ("package.json", "/version"),
            ("package.json", "/canonical"),
            ("package.json", "/dependencies/hl7.fhir.r4.core"),
            (IG, "/dependsOn/0/uri"),
            (IG, "/dependsOn/0/version"),
            (IG, "/dependsOn/0/packageId"),
            (IG, "/definition/resource/0/reference/reference"),
            (IG, "/definition/resource/1/exampleCanonical"),
            (SD, "/version"),
            (SD, "/url"),
            (SD, "/fhirVersion"),
            (".index.json", "/files/0/filename"),
            ("example/.index.json", "/files/0/id"),
        ] {
            let mut changed = files.clone();
            *changed.get_mut(file).unwrap().pointer_mut(path).unwrap() = json!("broken");
            assert!(
                verify(&pack_files(changed).unwrap()).is_err(),
                "{file} {path}"
            );
        }
        let mut changed = files.clone();
        let index = changed.get_mut(".index.json").unwrap();
        index["files"][1] = index["files"][0].clone();
        assert!(verify(&pack_files(changed).unwrap()).is_err());
        let mut changed = files.clone();
        changed.insert("unlisted.json".into(), json!({}));
        assert!(verify(&pack_files(changed).unwrap()).is_err());
        let mut changed = files;
        changed
            .get_mut(IG)
            .unwrap()
            .as_object_mut()
            .unwrap()
            .remove("dependsOn");
        let report = verify(&pack_files(changed).unwrap()).unwrap();
        assert_eq!(report.issues.len(), 1);
        assert_eq!(report.issues[0]["package"], "org.example.base");
    }

    #[test]
    fn checks_gzip_checksum_and_end_of_stream() {
        let mut bytes = pack_files(fixture("4.0.1")).unwrap();
        assert!(verify(&bytes[..bytes.len() - 1]).is_err());
        bytes.push(1);
        assert!(verify(&bytes).is_err());
        bytes.pop();
        let crc = bytes.len() - 8;
        bytes[crc] ^= 1;
        assert!(verify(&bytes).is_err());
    }
}
