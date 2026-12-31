//! Replay only the files a recipient has, with an empty resource index seeded
//! from the embedded release and the exact packages named in package.json.
use super::*;
use crate::packages::GuidePackages;

pub(super) fn attach(ig: &mut Value, packages: &GuidePackages, deps: &Value, core: &str) {
    let mut refs = vec![];
    for (name, version) in deps.as_object().into_iter().flatten() {
        if name != core
            && let Some(url) = packages.guide_url(name)
        {
            refs.push(json!({"packageId":name,"version":version,"uri":url}));
        }
    }
    if !refs.is_empty() {
        ig["dependsOn"] = json!(refs);
    }
}

fn load(definitions: &[Value], packages: &GuidePackages, fhir: &str) -> Result<Vec<Value>, String> {
    let mut seen = HashSet::new();
    let mut size = 0;
    let mut external = Vec::new();
    let mut queries = references::targets(definitions, fhir);
    while !queries.is_empty() {
        let start = external.len();
        for (ty, target) in queries {
            if !seen.insert((ty.clone(), target.clone())) {
                continue;
            }
            if seen.len() > 1024 {
                return Err("Too many external references to check offline.".into());
            }
            if let Some(resource) = packages.resolve(&ty, &target)? {
                if definitions.iter().chain(&external).any(|r| {
                    r["resourceType"] == ty
                        && r["url"] == resource["url"]
                        && r["version"] == resource["version"]
                }) {
                    continue;
                }
                size += resource.to_string().len();
                if size > 32 * MIB {
                    return Err(
                        "The referenced definitions exceed the offline verification limit.".into(),
                    );
                }
                external.push(resource);
            }
        }
        if external.len() == start {
            break;
        }
        queries = references::targets(&external[start..], fhir);
    }
    Ok(external)
}

pub(super) fn check(
    bytes: &[u8],
    packages: &GuidePackages,
    expected: &Value,
    samples: &[Example],
) -> Result<Value, String> {
    let archive::Verified {
        manifest,
        definitions,
        examples,
        mut issues,
    } = archive::verify(bytes)?;
    let fhir = text(&manifest["fhirVersions"][0]);
    if &manifest["dependencies"] != expected || examples.len() != samples.len() {
        return Err("The package does not match the selected dependencies or examples.".into());
    }
    for issue in &mut issues {
        let name = text(&issue["package"]);
        if !packages.installed(name) {
            let version = text(&manifest["dependencies"][name]);
            issue["message"] = json!(format!(
                "Install {name} {version} locally to check its resources and include its guide URL."
            ));
            issue["kind"] = json!("missing-package");
        } else {
            issue["message"] = json!(format!(
                "{name} has no unique matching guide URL. Only the package version is recorded."
            ));
        }
    }
    let external = match load(&definitions, packages, fhir) {
        Ok(files) => files,
        Err(e) => {
            issues.push(json!({"kind":"dependency","source":"Dependencies","message":e}));
            vec![]
        }
    };
    // Unpinned lookups can explain a version mismatch. Never add those
    // resources to the validator or follow any of their references.
    let mut findings = references::inspect(&definitions, &external, fhir);
    for issue in &mut findings {
        if issue["kind"] == "missing"
            && issue["requested"].is_string()
            && let Ok(Some(other)) = packages.resolve(text(&issue["type"]), text(&issue["url"]))
        {
            issue["kind"] = json!("version");
            issue["available"] = json!(other["version"].as_str().unwrap_or("unversioned"));
        }
    }
    issues.extend(findings);
    let mut checks = vec![];
    if !examples.is_empty() {
        let ig = definitions
            .iter()
            .find(|r| r["resourceType"] == "ImplementationGuide")
            .unwrap();
        let mut replay = vec![];
        for (r, s) in examples.into_iter().zip(samples) {
            // Preserve UI numbering only after checking the archive association.
            let key = format!("{}/{}", text(&r["resourceType"]), text(&r["id"]));
            let entry = list(&ig["definition"]["resource"])
                .iter()
                .find(|e| e["reference"]["reference"] == key)
                .ok_or("Missing example reference.")?;
            let profile = if fhir == "4.0.1" {
                &entry["exampleCanonical"]
            } else {
                &entry["profile"][0]
            };
            if profile != &s.check["url"] || r != s.resource {
                return Err("Exported example or profile association changed.".into());
            }
            replay.push(Example {
                resource: r,
                check: json!({"url":profile,"index":s.check["index"]}),
            });
        }
        let mut profiles = Vec::new();
        let mut terms = Vec::new();
        for r in definitions.iter().chain(&external) {
            match text(&r["resourceType"]) {
                "StructureDefinition" => profiles.push(r),
                "ValueSet" | "CodeSystem" => terms.push(r),
                _ => {}
            }
        }
        if validate_examples(&mut replay, &profiles, &terms).is_err() {
            issues.push(json!({"kind":"replay","source":"Examples","message":"Could not validate the archived profiles. Review dependencies and profile rules."}));
        } else {
            checks = replay.into_iter().map(|s| s.check).collect();
        }
    }
    let complete = issues.is_empty()
        && checks
            .iter()
            .all(|c| matches!(text(&c["status"]), "passed" | "warnings"));
    Ok(
        json!({"complete":complete,"sha256":hash(bytes),"issues":issues,"checks":checks,"externalResources":external.len()}),
    )
}
