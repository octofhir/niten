use super::*;

fn canonical(s: &str) -> bool {
    matches_re!(s, r"^https?://[^\s|#]+$")
}
fn semver(s: &str) -> bool {
    s.len() <= 120
        && matches_re!(
            s,
            r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*))*)?$"
        )
}

fn settings(g: &Value) -> Result<(), String> {
    if !g.as_object().is_some_and(|o| {
        o.keys().all(|k| {
            matches!(
                k.as_str(),
                "pages"
                    | "packageId"
                    | "version"
                    | "title"
                    | "publisher"
                    | "canonical"
                    | "terminology"
                    | "packages"
                    | "description"
            )
        })
    }) {
        return Err("Invalid guide settings.".into());
    }
    if let Some(pages) = g.get("pages") {
        pages::validate(pages)?;
    }
    if g.get("description").is_some_and(|s| !s.is_string()) {
        return Err("Enter a guide description.".into());
    }
    let id = text(&g["packageId"]);
    if id.len() > 64 || !matches_re!(id, r"^[a-z][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)+$") {
        return Err("Use a lowercase dotted package ID up to 64 characters.".into());
    }
    if !semver(text(&g["version"])) {
        return Err("Use an exact package version such as 0.1.0.".into());
    }
    if text(&g["title"]).trim().is_empty() || g.get("publisher").is_some_and(|s| !s.is_string()) {
        return Err("Provide a guide title and optional publisher.".into());
    }
    let base = text(&g["canonical"]);
    if !matches_re!(base, r"^https?://[^\s?#|]+$")
        || !reqwest::Url::parse(base).is_ok_and(|url| {
            url.username().is_empty() && url.password().is_none() && url.host().is_some()
        })
    {
        return Err("Enter an HTTP(S) canonical base URL.".into());
    }
    let mut terms = HashSet::new();
    if g.get("terminology").is_some_and(|ts| {
        !ts.is_array()
            || list(ts)
                .iter()
                .any(|t| text(t).trim().is_empty() || !terms.insert(text(t)))
    }) {
        return Err("Select unique terminology URLs.".into());
    }
    if g.get("packages").is_some_and(|p| !p.is_object()) {
        return Err("Expected a package version map.".into());
    }
    Ok(())
}

pub(crate) fn workspace(w: &Value) -> Result<&'static str, String> {
    let profiles = list(&w["profiles"]);
    if w["niten"] != 1
        || profiles.is_empty()
        || !w["samples"].as_object().is_some_and(|samples| {
            samples.values().all(|xs| {
                xs.is_array() && list(xs).len() <= 50 && list(xs).iter().all(Value::is_object)
            })
        })
    {
        return Err("Expected a Niten v1 workspace with profiles and samples.".into());
    }
    if w.get("terminology").is_some_and(|t| !t.is_array()) {
        return Err("terminology must be an array.".into());
    }
    let deps = &w["dependencies"];
    if w.get("dependencies").is_some()
        && (!deps.is_object()
            || deps.get(text(&profiles[0]["url"])).is_some()
            || deps.as_object().into_iter().flatten().any(|(url, pin)| {
                !profiles.iter().any(|p| p["url"] == *url)
                    || text(&pin["name"]).trim().is_empty()
                    || text(&pin["version"]).trim().is_empty()
                    || !pin["core"].is_boolean()
            }))
    {
        return Err("Invalid package dependencies. Put a local profile first and supply each pinned profile, package name, version and core flag.".into());
    }
    fn release(p: &Value) -> &str {
        if p["fhirVersion"].is_null() {
            "4.0.1"
        } else {
            text(&p["fhirVersion"])
        }
    }
    let fhir = match release(&profiles[0]) {
        "4.0.1" => "4.0.1",
        "5.0.0" => "5.0.0",
        "6.0.0-ballot5" => "6.0.0-ballot5",
        _ => {
            return Err(
                "Unsupported FHIR version. Use R4 4.0.1, R5 5.0.0 or R6 6.0.0-ballot5.".into(),
            );
        }
    };
    if profiles.iter().any(|p| release(p) != fhir) {
        return Err("Profiles from different FHIR releases cannot share a workspace. Create a workspace for the other release.".into());
    }
    let mut terms = HashSet::new();
    for t in list(&w["terminology"]) {
        let (ty, url) = (text(&t["resourceType"]), text(&t["url"]));
        if !matches!(ty, "CodeSystem" | "ValueSet" | "ConceptMap") || !canonical(url) {
            return Err(
                "Expected a ValueSet, CodeSystem or ConceptMap with a canonical URL.".into(),
            );
        }
        if ty == "ConceptMap" {
            terminology::validate_map(t, fhir == "4.0.1")?
        }
        if !terms.insert((ty, url)) {
            return Err("Duplicate terminology resource.".into());
        }
    }
    let core = crate::snapshot::core(profiles)?;
    let core_urls: HashSet<_> = core
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(_, sd)| sd["url"].as_str())
        .collect();
    let mut urls = HashMap::new();
    let mut names = HashSet::new();
    for p in profiles {
        let (ty, name, url) = (text(&p["type"]), text(&p["name"]), text(&p["url"]));
        let valid_name = if deps.get(url).is_some() {
            !name.trim().is_empty()
        } else {
            matches_re!(name, r"^[A-Z][a-zA-Z0-9_]{0,253}$")
        };
        if p["resourceType"] != "StructureDefinition"
            || p["derivation"] != "constraint"
            || (core[ty]["kind"] != "resource" && ty != "Extension")
            || !p["baseDefinition"].is_string()
            || !canonical(url)
            || !valid_name
            || text(&p["id"]).is_empty()
            || text(&p["status"]).is_empty()
            || !p["differential"]["element"].is_array()
        {
            return Err(format!(
                "Expected a FHIR {fhir} resource or extension constraint with a differential."
            ));
        }
        if urls.insert(url, p).is_some() || !names.insert(name) || core_urls.contains(url) {
            return Err("Duplicate profile name or URL.".into());
        }
        let mut ids = HashSet::new();
        for el in list(&p["differential"]["element"]) {
            let id = text(&el["id"]);
            if id.encode_utf16().count() >= 600
                || id.split('.').count() >= 45
                || id.split('.').next() != Some(ty)
                || !el["path"].is_string()
                || !ids.insert(id)
            {
                return Err("Invalid or duplicate element ID.".into());
            }
            if el.get("binding").is_some_and(|x| !x.is_object())
                || el
                    .get("constraint")
                    .is_some_and(|xs| !xs.is_array() || !list(xs).iter().all(Value::is_object))
            {
                return Err("Expected an element binding object and an array of constraint objects when present.".into());
            }
        }
    }
    let mut verified = HashSet::new();
    for mut p in profiles {
        let mut chain = HashSet::new();
        while !verified.contains(text(&p["url"])) {
            if !chain.insert(text(&p["url"])) {
                return Err("Circular profile inheritance.".into());
            }
            let (base, pin) = terminology::split(text(&p["baseDefinition"]));
            if core[text(&p["type"])]["url"] == base && (pin.is_empty() || pin == fhir) {
                break;
            }
            p = urls
                .get(base)
                .copied()
                .filter(|q| q["type"] == p["type"] && (pin.is_empty() || q["version"] == pin))
                .ok_or("Missing or incompatible base profile.")?;
        }
        verified.extend(chain);
    }
    Ok(fhir)
}

pub(super) fn request<'a>(input: &'a Value, g: &Value) -> Result<(&'a str, Value), String> {
    if !input.as_object().is_some_and(|o| {
        o.contains_key("workspace")
            && o.keys()
                .all(|k| matches!(k.as_str(), "workspace" | "guide" | "format" | "examples"))
    }) {
        return Err("Unexpected or missing arguments for package.".into());
    }
    let w = &input["workspace"];
    let release = workspace(w)?;
    if input
        .get("format")
        .is_some_and(|v| !matches!(text(v), "html" | "site" | "tgz" | "check"))
    {
        return Err("Choose html, site, check or tgz.".into());
    }
    settings(g)?;
    let mut deps = json!({});
    let mut pin = |name: &str, v: &str| -> Result<(), String> {
        if !matches_re!(name, r"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$") || !semver(v) {
            return Err(format!(
                "Expected a package dependency with an exact version. Check {name}"
            ));
        }
        if name == g["packageId"] || (deps.get(name).is_some() && deps[name] != v) {
            return Err(format!("Conflicting package dependency {name}"));
        }
        deps[name] = json!(v);
        Ok(())
    };
    pin(&format!("hl7.fhir.r{}.core", &release[..1]), release)?;
    for (_, entry) in w["dependencies"].as_object().into_iter().flatten() {
        pin(text(&entry["name"]), text(&entry["version"]))?;
    }
    for (name, v) in g["packages"].as_object().into_iter().flatten() {
        pin(name, text(v))?
    }
    Ok((release, deps))
}
