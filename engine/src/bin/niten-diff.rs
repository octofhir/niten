//! Offline semantic comparison of one canonical profile across two workspaces.
use fhir_diff::{Definition, Filter, Loaded, Package, Pool, diff, model::release};
use serde::Deserialize;
use serde_json::{Value, json};
use std::io;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    fhir_version: String,
    url: String,
    before: Vec<Value>,
    after: Vec<Value>,
}

fn pool(side: &str, version: &str, url: &str, profiles: Vec<Value>) -> Result<Pool, String> {
    // Only the selected profile is owned by the root package. The others can
    // resolve bases and references, but cannot be paired as replacements.
    let mut root = Package {
        name: side.to_owned(),
        fhir_versions: vec![version.to_owned()],
        ..Default::default()
    };
    let mut dependencies = Package::default();
    for (index, profile) in profiles.into_iter().enumerate() {
        let file = format!("profiles[{index}]");
        if profile.get("fhirVersion").is_some_and(|v| v != version) {
            return Err(format!("{side}: {file} must target FHIR {version}"));
        }
        if profile["resourceType"] != "StructureDefinition"
            || profile["derivation"] != "constraint"
            || !profile["differential"]["element"].is_array()
            || profile["baseDefinition"].as_str().is_none_or(str::is_empty)
            || profile["url"].as_str().is_none_or(str::is_empty)
        {
            return Err(format!(
                "{side}: {file} must be a constraint StructureDefinition with a URL, baseDefinition and differential"
            ));
        }
        let target = if profile["url"] == url {
            if !root.definitions.is_empty() {
                return Err(format!("{side}: duplicate profile URL {url}"));
            }
            &mut root
        } else {
            &mut dependencies
        };
        target.definitions.push(Definition {
            file,
            json: profile,
        });
    }

    let loaded = Loaded {
        package: root,
        dependencies: vec![dependencies],
    };
    let pool = Pool::new(&loaded);
    // A conversion error must never look like a profile addition or removal.
    if let Some(selected) = loaded.package.definitions.first()
        && let Some((file, reason)) = pool.skipped.iter().find(|(file, _)| *file == selected.file)
    {
        return Err(format!("{side}: {file}: {reason}"));
    }
    Ok(pool)
}

fn compare(request: Request) -> Result<Value, String> {
    let version = &request.fhir_version;
    if !matches!(version.as_str(), "4.0.1" | "5.0.0" | "6.0.0-ballot5") {
        return Err(format!("Unsupported FHIR version: {version}"));
    }
    if octofhir_fhirschema::get_schemas(release(std::slice::from_ref(version))).is_empty() {
        return Err(format!("Missing embedded FHIR {version} schemas"));
    }
    if request.url.trim().is_empty() || request.url.contains('|') {
        return Err("Expected an unversioned canonical profile URL".into());
    }
    // Pool::pair would borrow missing dependencies from the other revision.
    let before = pool("before", version, &request.url, request.before)?;
    let after = pool("after", version, &request.url, request.after)?;
    let report = diff("before", &before, "after", &after, &Filter::default());
    let profile = report
        .profiles
        .first()
        .ok_or_else(|| format!("Profile not found in either workspace: {}", request.url))?;
    Ok(json!({
        "status": profile.status,
        "changes": profile.changes,
        "notes": report.notes
    }))
}

pub(crate) fn main() {
    let reply = serde_json::from_reader(io::stdin().lock())
        .map_err(|e| format!("Invalid comparison request: {e}"))
        .and_then(compare)
        .unwrap_or_else(|error| json!({"error":error}));
    println!("{reply}");
}
