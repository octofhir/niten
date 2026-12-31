use super::*;
use pages::Targets;

pub(super) fn split(canonical: &str) -> (&str, &str) {
    canonical.split_once('|').unwrap_or((canonical, ""))
}

pub(super) fn validate_map(map: &Value, r4: bool) -> Result<(), String> {
    let mut pairs = HashSet::new();
    let invalid = "Add a mapping group with explicit codes.";
    if list(&map["group"]).is_empty() {
        return Err(invalid.into());
    }
    for g in list(&map["group"]) {
        if g.get("unmapped").is_some() || !g["element"].is_array() {
            return Err(invalid.into());
        }
        for side in ["source", "target"] {
            let url = text(&g[side]);
            if !matches_re!(url, r"^(?:https?://|urn:)[^\s|#]+(?:\|[^\s|#]+)?$") {
                return Err(format!("Enter a valid {side} system URL."));
            }
            let version = g.get(format!("{side}Version"));
            if (r4 && url.contains('|')) || (!r4 && version.is_some()) {
                return Err("Use the system version format for this FHIR release.".into());
            }
            if version.is_some_and(|v| !matches_re!(text(v), r"^[^\s|#]+$")) {
                return Err("Invalid system version.".into());
            }
        }
        if list(&g["element"]).is_empty() {
            return Err("Each mapping group needs a source code.".into());
        }
        for source in list(&g["element"]) {
            if source.get("valueSet").is_some()
                || source.get("target").is_some_and(|t| !t.is_array())
            {
                return Err(invalid.into());
            }
            let code = text(&source["code"]);
            if !matches_re!(code, r"^\S+(?: \S+)*$") {
                return Err("Enter a valid source code.".into());
            }
            if !pairs.insert((
                text(&g["source"]),
                text(&g["sourceVersion"]),
                text(&g["target"]),
                text(&g["targetVersion"]),
                code,
            )) {
                return Err("Duplicate source code. Add another target to the same row.".into());
            }
            if source.get("noMap").is_some_and(|v| {
                r4 || !v.is_boolean() || (v == true && source.get("target").is_some())
            }) {
                return Err("Invalid noMap for this release or target.".into());
            }
            if source["noMap"] == true {
                continue;
            }
            let targets = list(&source["target"]);
            if targets.is_empty() {
                return Err("Add a target or mark the source unmapped.".into());
            }
            let mut codes = HashSet::new();
            for t in targets {
                if ["valueSet", "dependsOn", "product"]
                    .iter()
                    .any(|k| t.get(*k).is_some())
                {
                    return Err(invalid.into());
                }
                let (field, other) = if r4 {
                    ("equivalence", "relationship")
                } else {
                    ("relationship", "equivalence")
                };
                if t.get(other).is_some() {
                    return Err("Unexpected mapping field for this FHIR release.".into());
                }
                let rel = text(&t[field]);
                if r4 && rel == "unmatched" {
                    if targets.len() != 1 || t.get("code").is_some() {
                        return Err("Unmatched must be the only target and have no code.".into());
                    }
                    continue;
                }
                let valid = if r4 {
                    matches!(
                        rel,
                        "equivalent"
                            | "relatedto"
                            | "equal"
                            | "wider"
                            | "subsumes"
                            | "narrower"
                            | "specializes"
                            | "inexact"
                            | "disjoint"
                    )
                } else {
                    matches!(
                        rel,
                        "equivalent"
                            | "related-to"
                            | "source-is-narrower-than-target"
                            | "source-is-broader-than-target"
                            | "not-related-to"
                    )
                };
                if !valid {
                    return Err(format!("Unknown mapping {field}."));
                }
                let code = text(&t["code"]);
                if !matches_re!(code, r"^\S+(?: \S+)*$") {
                    return Err("Enter a valid target code.".into());
                }
                if !codes.insert(code) {
                    return Err(format!("Duplicate target code: {code}"));
                }
                let needs_comment = if r4 {
                    matches!(rel, "narrower" | "inexact")
                } else {
                    map["status"] != "draft"
                        && matches!(rel, "source-is-broader-than-target" | "not-related-to")
                };
                if needs_comment && text(&t["comment"]).trim().is_empty() {
                    return Err(format!("Explain the {rel} mapping in a comment."));
                }
            }
        }
    }
    Ok(())
}

pub(super) fn warnings(w: &Value, g: &Value) -> Vec<Value> {
    let selected: HashSet<_> = list(&g["terminology"]).iter().map(text).collect();
    let local: HashMap<_, _> = list(&w["terminology"])
        .iter()
        .map(|t| ((text(&t["resourceType"]), text(&t["url"])), t))
        .collect();
    let mut result = vec![];
    let mut seen = HashSet::new();
    let mut reference = |source: &str, ty: &str, canonical: &str, version: &str| {
        let (url, pin) = split(canonical);
        let Some(term) = local.get(&(ty, url)) else {
            return;
        };
        let requested = if version.is_empty() { pin } else { version };
        let available = term["version"].as_str().unwrap_or(text(&g["version"]));
        let mut item = json!({"source":source,"type":ty,"url":url});
        if !selected.contains(url) {
            item["reason"] = json!("omitted")
        } else if !matches!(requested, "" | "*") && requested != available {
            item["reason"] = json!("version-mismatch");
            item["available"] = json!(available)
        } else {
            return;
        }
        if !requested.is_empty() {
            item["requested"] = json!(requested)
        }
        if seen.insert(item.to_string()) {
            result.push(item)
        }
    };
    for p in list(&w["profiles"]) {
        if w["dependencies"].get(text(&p["url"])).is_some() {
            continue;
        }
        for elem in list(&p["differential"]["element"]) {
            let source = format!("{} · {}", text(&p["name"]), text(&elem["id"]));
            let binding = &elem["binding"];
            reference(&source, "ValueSet", text(&binding["valueSet"]), "");
            for part in list(&binding["additional"]) {
                reference(&source, "ValueSet", text(&part["valueSet"]), "")
            }
        }
    }
    for term in list(&w["terminology"]) {
        let url = text(&term["url"]);
        if !selected.contains(url) {
            continue;
        }
        let source = term["name"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or(url);
        match text(&term["resourceType"]) {
            "ConceptMap" => {
                for group in list(&term["group"]) {
                    for side in ["source", "target"] {
                        reference(
                            source,
                            "CodeSystem",
                            text(&group[side]),
                            text(&group[format!("{side}Version")]),
                        )
                    }
                }
                for key in [
                    "sourceCanonical",
                    "targetCanonical",
                    "sourceScopeCanonical",
                    "targetScopeCanonical",
                ] {
                    reference(source, "ValueSet", text(&term[key]), "")
                }
            }
            "CodeSystem" => {
                reference(source, "CodeSystem", text(&term["supplements"]), "");
                reference(source, "ValueSet", text(&term["valueSet"]), "");
            }
            _ => {
                for key in ["include", "exclude"] {
                    for part in list(&term["compose"][key]) {
                        reference(
                            source,
                            "CodeSystem",
                            text(&part["system"]),
                            text(&part["version"]),
                        );
                        for url in list(&part["valueSet"]) {
                            reference(source, "ValueSet", text(url), "")
                        }
                    }
                }
            }
        }
    }
    result
}

fn labels(c: &Value) -> String {
    list(&c["designation"])
        .iter()
        .map(|d| {
            format!(
                "<br><small>{}</small> · {}",
                esc(d["language"].as_str().unwrap_or("Other")),
                e(&d["value"])
            )
        })
        .collect()
}
fn display(c: &Value) -> String {
    let mut s = e(&c["code"]);
    if !text(&c["display"]).is_empty() {
        s.push_str(&format!(" · {}", e(&c["display"])))
    }
    s
}
fn link(links: &Targets, canonical: &str, version: &str) -> String {
    let (url, pin) = split(canonical);
    let version = if version.is_empty() { pin } else { version };
    let label = if version.is_empty() {
        esc(url)
    } else {
        format!("{} | {}", esc(url), esc(version))
    };
    if let Some(t) = links
        .get(&format!("resource:{url}"))
        .filter(|t| version.is_empty() || t.version == version)
    {
        format!("<a href=\"{}\">{label}</a>", t.href)
    } else {
        label
    }
}
fn concepts(
    rows: &mut String,
    entries: &[Value],
    parent: &str,
    depth: usize,
) -> Result<(), String> {
    if depth > 50 {
        return Err("Code hierarchy is too deep.".into());
    }
    for c in entries {
        render::row(
            rows,
            [
                format!("<code>{}</code>", e(&c["code"])),
                esc(parent),
                e(&c["display"]) + &labels(c),
                e(&c["definition"]),
            ],
        )?;
        concepts(rows, list(&c["concept"]), text(&c["code"]), depth + 1)?;
    }
    Ok(())
}

pub(super) fn tables(r: &Value, links: &Targets) -> Result<String, String> {
    let mut rows = String::new();
    match text(&r["resourceType"]) {
        "CodeSystem" => {
            concepts(&mut rows, list(&r["concept"]), "", 0)?;
            Ok(render::table(
                "Concepts",
                ["Code", "Parent", "Display", "Definition"],
                rows,
            ))
        }
        "ConceptMap" => {
            let mut out = String::new();
            for g in list(&r["group"]) {
                let caption = format!(
                    "{} → {}",
                    link(links, text(&g["source"]), text(&g["sourceVersion"])),
                    link(links, text(&g["target"]), text(&g["targetVersion"]))
                );
                let mut group = String::new();
                for src in list(&g["element"]) {
                    let source = display(src);
                    if src["noMap"] == true {
                        render::row(
                            &mut group,
                            [
                                source.clone(),
                                "Unmapped".into(),
                                "—".into(),
                                e(&src["comment"]),
                            ],
                        )?
                    }
                    for t in list(&src["target"]) {
                        render::row(
                            &mut group,
                            [
                                source.clone(),
                                e(t.get("relationship").unwrap_or(&t["equivalence"])),
                                display(t),
                                e(&t["comment"]),
                            ],
                        )?
                    }
                }
                out.push_str(&render::table(
                    &caption,
                    ["Source", "Relation", "Target", "Comment"],
                    group,
                ));
                render::limit(out.len())?;
            }
            Ok(out)
        }
        "ValueSet" => {
            for (key, name) in [("include", "Include"), ("exclude", "Exclude")] {
                for part in list(&r["compose"][key]) {
                    let mut refs = vec![];
                    if let Some(url) = part["system"].as_str() {
                        refs.push(link(links, url, text(&part["version"])))
                    }
                    for url in list(&part["valueSet"]) {
                        refs.push(link(links, text(url), ""))
                    }
                    let mut rules: Vec<_> = list(&part["concept"])
                        .iter()
                        .map(|c| display(c) + &labels(c))
                        .collect();
                    for f in list(&part["filter"]) {
                        rules.push(format!(
                            "{} {} {}",
                            e(&f["property"]),
                            e(&f["op"]),
                            e(&f["value"])
                        ))
                    }
                    let scope = if rules.is_empty() {
                        "All"
                    } else if part["filter"].is_array() {
                        "Filters"
                    } else {
                        "Codes"
                    };
                    render::row(
                        &mut rows,
                        [
                            name.into(),
                            scope.into(),
                            refs.join("<br>"),
                            rules.join("<br>"),
                        ],
                    )?;
                }
            }
            Ok(render::table(
                "Composition",
                ["Rule", "Scope", "Source", "Criteria"],
                rows,
            ))
        }
        _ => Ok(String::new()),
    }
}
