//! Offline ImplementationGuide export. Only explicitly selected examples are
//! validated or packaged. Check reports never include their resource bodies.
use crate::revision::revision;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};

macro_rules! matches_re {
    ($text:expr, $re:literal) => {{
        static RE: std::sync::LazyLock<regex::Regex> =
            std::sync::LazyLock::new(|| regex::Regex::new($re).unwrap());
        RE.is_match($text)
    }};
}
mod archive;
mod pages;
mod references;
mod render;
mod terminology;
mod validate;
mod verify;

pub(crate) use validate::workspace as validate_workspace;

const MIB: usize = 1024 * 1024;
fn text(v: &Value) -> &str {
    v.as_str().unwrap_or("")
}
fn list(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}
fn title(r: &Value) -> &str {
    ["title", "name", "id"]
        .iter()
        .map(|key| text(&r[*key]))
        .find(|s| !s.is_empty())
        .unwrap_or("")
}
fn valid_id(s: &str) -> bool {
    matches_re!(s, r"^[A-Za-z0-9.-]{1,64}$")
}
fn hash(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}
fn esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}
fn e(v: &Value) -> String {
    if v.is_null() {
        String::new()
    } else if let Some(s) = v.as_str() {
        esc(s)
    } else {
        esc(&v.to_string())
    }
}

struct Example {
    resource: Value,
    check: Value,
}

fn examples(w: &Value, selection: Option<&Value>, fhir: &str) -> Result<Vec<Example>, String> {
    let Some(selection) = selection else {
        return Ok(vec![]);
    };
    if !selection.is_array() || list(selection).len() > 250 {
        return Err("Expected up to 250 example selections.".into());
    }
    let mut examples = Vec::new();
    let mut ids = HashSet::new();

    for item in list(selection) {
        let (Some(url), Some(index), Some(2)) = (
            item["url"].as_str(),
            item["index"].as_u64(),
            item.as_object().map(|o| o.len()),
        ) else {
            return Err("Choose an example by profile URL and zero-based index.".into());
        };
        let mut resource = w["samples"][url][index as usize].clone();
        let profile = list(&w["profiles"])
            .iter()
            .find(|p| {
                p["url"] == url
                    && w["dependencies"].get(url).is_none()
                    && p["type"] != "Extension"
                    && resource["resourceType"] == p["type"]
            })
            .ok_or("Choose an existing example of a local resource profile.")?;
        if resource.get("id").is_none() {
            resource["id"] = json!(format!(
                "example-{}",
                &revision(&json!({"url":url,"sample":resource}))[..16]
            ));
        }
        let id = text(&resource["id"]);
        if !valid_id(id) {
            return Err("Invalid example resource ID.".into());
        }
        if !ids.insert(format!("{}/{id}", text(&profile["type"])).to_ascii_lowercase()) {
            return Err("Duplicate example resource ID. Give each example a unique ID.".into());
        }

        examples.push(Example {
            resource,
            check: json!({"url":url,"index":index,"name":profile["name"]}),
        });
    }
    if examples.is_empty() {
        return Ok(examples);
    }
    let profiles: Vec<_> = list(&w["profiles"])
        .iter()
        .filter(|p| w["dependencies"][text(&p["url"])]["core"] != true)
        .map(|p| {
            let mut p = crate::snapshot::ordered(p, list(&w["profiles"]));
            if p["fhirVersion"].is_null() {
                p["fhirVersion"] = json!(fhir);
            }
            p
        })
        .collect();
    let terms: Vec<_> = list(&w["terminology"])
        .iter()
        .filter(|t| t["resourceType"] != "ConceptMap")
        .collect();
    let refs: Vec<_> = profiles.iter().collect();
    validate_examples(&mut examples, &refs, &terms)?;
    Ok(examples)
}

fn validate_examples(
    examples: &mut [Example],
    profiles: &[&Value],
    terms: &[&Value],
) -> Result<(), String> {
    let mut groups: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (i, example) in examples.iter().enumerate() {
        groups
            .entry(text(&example.check["url"]).to_owned())
            .or_default()
            .push(i);
    }
    let deadline = std::time::Instant::now() + crate::desktop::PROJECT_TIMEOUT;
    for (url, group) in groups {
        let samples: Vec<_> = group.iter().map(|&i| &examples[i].resource).collect();
        let result = crate::desktop::project_worker(
            "engine",
            &json!({"url":url,"profiles":profiles,"terminology":terms,"examples":samples}),
            deadline,
        )?;
        if let Some(error) = result["error"].as_str() {
            return Err(error.to_owned());
        }
        let rows = list(&result["results"]);
        if rows.len() != group.len() {
            return Err("Incomplete response from the local engine.".into());
        }
        for (i, row) in group.into_iter().zip(rows) {
            let (Some(valid), Some(errors)) = (row["valid"].as_bool(), row["errors"].as_array())
            else {
                return Err("Invalid example validation response.".into());
            };
            let warnings = list(&row["warnings"]).len();
            let status = if !valid || !errors.is_empty() {
                "failed"
            } else if row["incomplete"] == true {
                "incomplete"
            } else if warnings > 0 {
                "warnings"
            } else {
                "passed"
            };
            let check = &mut examples[i].check;
            check["status"] = json!(status);
            check["errors"] = json!(errors.len());
            check["warnings"] = json!(warnings);
            // Never copy diagnostics containing example values into a guide report.
            if let Some(issue) = errors.first().or_else(|| list(&row["warnings"]).first()) {
                let path = list(&issue["path"])
                    .iter()
                    .map(text)
                    .collect::<Vec<_>>()
                    .join(".");
                let key = text(&issue["constraint-key"]);
                for profile in profiles {
                    if profile["url"] != url {
                        continue;
                    }
                    for element in list(&profile["differential"]["element"]) {
                        if element["path"] != path && element["id"] != path {
                            continue;
                        }
                        check["path"] = element["id"].clone();
                        if let Some(rule) = list(&element["constraint"])
                            .iter()
                            .find(|rule| !key.is_empty() && rule["key"] == key)
                        {
                            if let Some(human) = rule["human"].as_str() {
                                check["reason"] = json!(human);
                            }
                            check["section"] = json!("Invariants");
                        } else if issue["type"] == "FS1012"
                            && element["binding"]["strength"] == "required"
                        {
                            check["section"] = json!("Binding");
                            check["reason"] =
                                json!("The code must belong to the required ValueSet.");
                        }
                        break;
                    }
                }
            }
        }
    }
    Ok(())
}

#[derive(Default)]
struct Package {
    files: BTreeMap<String, Value>,
    index: Vec<Value>,
    paths: HashSet<String>,
    urls: HashSet<String>,
    size: usize,
}
impl Package {
    fn count(&mut self, resource: &Value) -> Result<(), String> {
        self.size += resource.to_string().len();
        if self.size > 60 * MIB {
            return Err("Package resources exceed 60 MiB.".into());
        }
        Ok(())
    }
    fn add(&mut self, mut resource: Value, version: &Value) -> Result<(), String> {
        if resource.get("version").is_none() {
            resource["version"] = version.clone()
        }
        self.count(&resource)?;
        let (ty, id, url) = (
            text(&resource["resourceType"]),
            text(&resource["id"]),
            text(&resource["url"]),
        );
        if !valid_id(id) {
            return Err(format!("Missing or invalid FHIR id for {url}"));
        }
        if !matches_re!(ty, r"^[A-Z][A-Za-z0-9]*$") {
            return Err("Invalid guide resource path.".into());
        }
        let filename = format!("{ty}-{id}.json");
        if !self.paths.insert(filename.to_ascii_lowercase()) || !self.urls.insert(url.to_owned()) {
            return Err(format!("Duplicate package resource {filename}"));
        }
        self.index.push(json!({"filename":filename,"resourceType":ty,"id":id,"url":url,"version":resource["version"]}));
        self.files.insert(filename, resource);
        Ok(())
    }
    fn items(&self) -> Vec<&Value> {
        self.index
            .iter()
            .filter(|i| i["resourceType"] != "ImplementationGuide")
            .map(|i| &self.files[text(&i["filename"])])
            .collect()
    }
}

pub fn export(input: &Value) -> Result<Value, String> {
    let w = &input["workspace"];
    let g = input.get("guide").unwrap_or(&w["guide"]);
    let (fhir, dependencies) = validate::request(input, g)?;
    let profiles = list(&w["profiles"]);
    let format = input.get("format").map_or("tgz", text);
    let samples = examples(w, input.get("examples"), fhir)?;
    let mut pkg = Package::default();
    let (id, version, base) = (
        text(&g["packageId"]),
        text(&g["version"]),
        text(&g["canonical"]).trim_end_matches('/'),
    );
    let chapters = list(&g["pages"]);
    for p in profiles {
        if w["dependencies"].get(text(&p["url"])).is_none() {
            let sd = crate::snapshot::expand_pinned(
                &crate::snapshot::ordered(p, profiles),
                profiles,
                &w["dependencies"],
            )?;
            pkg.add(sd, &g["version"])?;
        }
    }
    for url in list(&g["terminology"]) {
        let mut matches = list(&w["terminology"]).iter().filter(|t| t["url"] == *url);
        let mut term = matches
            .next()
            .filter(|_| matches.next().is_none())
            .cloned()
            .ok_or_else(|| format!("Unknown or ambiguous terminology URL {}", text(url)))?;
        if term["id"].is_null() {
            term["id"] = json!(text(url).rsplit('/').next());
        }
        pkg.add(term, &g["version"])?;
    }
    let mut resources: Vec<_> = pkg
        .items()
        .iter()
        .map(|r| {
            json!({
                "reference":{"reference":format!("{}/{}",text(&r["resourceType"]),text(&r["id"]))},
                "name": title(r)
            })
        })
        .collect();
    let mut sample_index = Vec::new();
    for sample in &samples {
        let r = &sample.resource;
        let (ty, rid) = (text(&r["resourceType"]), text(&r["id"]));
        let filename = format!("{ty}-{rid}.json");
        if !pkg.paths.insert(filename.to_ascii_lowercase()) {
            return Err("Example conflicts with a guide resource.".into());
        }
        pkg.count(r)?;
        pkg.files.insert(format!("example/{filename}"), r.clone());
        sample_index.push(json!({"filename":filename,"resourceType":ty,"id":rid}));
        let mut reference = json!({"reference":{"reference":format!("{ty}/{rid}")},"name":rid});
        if fhir == "4.0.1" {
            reference["exampleCanonical"] = sample.check["url"].clone();
        } else {
            reference["isExample"] = json!(true);
            reference["profile"] = json!([sample.check["url"]]);
        }
        resources.push(reference);
    }
    if !sample_index.is_empty() {
        pkg.files.insert(
            "example/.index.json".into(),
            json!({"index-version":1,"files":sample_index}),
        );
    }
    let targets = pages::targets(chapters, &pkg.items(), false);
    let name: String = id.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    let mut ig = json!({
        "resourceType":"ImplementationGuide","id":id,"url":format!("{base}/ImplementationGuide/{id}"),
        "name":format!("Guide{name}"),"title":g["title"],"status":"draft","packageId":id,
        "fhirVersion":[fhir],"definition":{"resource":resources}
    });
    pages::attach(&mut ig, chapters, fhir == "4.0.1", &targets)?;
    let mut manifest = json!({"name":id,"version":version,"tools-version":3,"type":"fhir.ig",
        "canonical":base,"url":base,"title":g["title"],"description":g["title"],
        "fhirVersions":[fhir],"dependencies":dependencies});
    if !text(&g["description"]).is_empty() {
        ig["description"] = g["description"].clone();
        manifest["description"] = g["description"].clone();
    }
    if !text(&g["publisher"]).is_empty() {
        ig["publisher"] = g["publisher"].clone();
        manifest["author"] = g["publisher"].clone();
    }
    let packages = crate::packages::GuidePackages::open(fhir, &dependencies)?;
    verify::attach(
        &mut ig,
        &packages,
        &dependencies,
        &format!("hl7.fhir.r{}.core", &fhir[..1]),
    );
    pkg.add(ig, &g["version"])?;
    let blocked = samples
        .iter()
        .find(|s| matches!(text(&s.check["status"]), "failed" | "incomplete"));
    let checks: Vec<_> = samples.iter().map(|s| &s.check).collect();
    let mut summary = json!({
        "terminologyWarnings":terminology::warnings(w,g),"fhirVersion":fhir,"dependencies":dependencies,
        "resources":pkg.index.len()+samples.len(),"pageCount":chapters.len(),"exampleCount":samples.len(),
        "checks":checks,"revision":revision(w)
    });
    if matches!(format, "check" | "tgz") {
        summary["ok"] = json!(blocked.is_none());
        summary["artifacts"] = json!(
            pkg.index
                .iter()
                .map(|i| format!("{}/{}", text(&i["resourceType"]), text(&i["id"])))
                .collect::<Vec<_>>()
        );
    }
    if format != "check"
        && let Some(block) = blocked
    {
        let check = &block.check;
        let reason = if check["status"] == "incomplete" {
            "has incomplete validation."
        } else {
            "failed validation."
        };
        return Err(format!(
            "{} example {} {reason} Check the example in the editor or deselect it.",
            text(&check["name"]),
            check["index"].as_u64().unwrap() + 1
        ));
    }
    let bytes = match format {
        "site" => render::site(&manifest, chapters, &pkg.items(), &samples, &targets)?,
        "html" => render::html(&manifest, chapters, &pkg.items(), &samples)?.into_bytes(),
        _ => {
            pkg.files.insert("package.json".into(), manifest);
            pkg.files.insert(
                ".index.json".into(),
                json!({"index-version":1,"files":pkg.index}),
            );
            let bytes = crate::packages::pack_files(pkg.files)?;
            summary["verification"] = verify::check(&bytes, &packages, &dependencies, &samples)?;
            if let Some(failed) = list(&summary["verification"]["checks"])
                .iter()
                .find(|r| r["status"] == "failed")
            {
                if format != "check" {
                    return Err(format!(
                        "Example {} failed validation in the archive. Check its profile and terminology.",
                        failed["index"].as_u64().unwrap() + 1
                    ));
                }
                summary["ok"] = json!(false);
            }
            if format == "check" {
                return Ok(summary);
            }
            bytes
        }
    };
    if bytes.len() > 64 * MIB {
        return Err("Guide output exceeds 64 MiB.".into());
    }
    let ext = if format == "site" { "site.zip" } else { format };
    summary["filename"] = json!(format!("{id}-{version}.{ext}"));
    summary["sha256"] = json!(hash(&bytes));
    summary["contentBase64"] = json!(STANDARD.encode(bytes));
    Ok(summary)
}

#[cfg(test)]
mod tests;
