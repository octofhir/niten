//! CLI/MCP workspaces use the same structural checks as guide export. A
//! translation reports explicit assertions, including negative and unmapped
//! rows, without trying to infer a reverse or transitive match.
use super::*;
use icu_locale_core::Locale;
use std::cell::OnceCell;
use std::collections::HashMap;
use term_squid_core::Canonical;

pub(super) fn validate(w: &Value) -> Result<&'static str, Error> {
    Ok(crate::guide::validate_workspace(w)?)
}

fn language(tag: &str) -> Result<Locale, Error> {
    Locale::try_from_str(tag)
        .map_err(|_| Error::new("invalid_input", format!("Invalid language tag: {tag}")))
}

// Prefer the exact requested locale, even if a base-language designation
// precedes it in the CodeSystem. Other regions aren't interchangeable.
fn localized<'a>(concept: &'a Value, requested: &Locale) -> Result<Option<&'a str>, Error> {
    let mut fallback = None;
    for designation in list(&concept["designation"]) {
        let tag = text(&designation["language"]);
        if tag.is_empty() {
            continue;
        }
        let locale = language(tag)?;
        let value = designation["value"].as_str().filter(|v| !v.is_empty());
        if &locale == requested {
            return Ok(value);
        }
        if fallback.is_none() && locale == Locale::from(requested.id.language) {
            fallback = value;
        }
    }
    Ok(fallback)
}

// A fragment can supply a label without establishing membership. Index only
// the CodeSystems actually used as targets, once per request.
struct System<'a> {
    resource: &'a Value,
    labels: OnceCell<HashMap<String, &'a Value>>,
}
impl<'a> System<'a> {
    fn folded(&self) -> bool {
        self.resource["caseSensitive"] == false
    }

    fn concept(&self, code: &str) -> Option<&'a Value> {
        let labels = self.labels.get_or_init(|| {
            let mut index = HashMap::new();
            let mut pending = list(&self.resource["concept"])
                .iter()
                .rev()
                .collect::<Vec<_>>();
            while let Some(concept) = pending.pop() {
                if let Some(key) = concept["code"].as_str() {
                    index.insert(
                        if self.folded() {
                            key.to_lowercase()
                        } else {
                            key.to_owned()
                        },
                        concept,
                    );
                }
                pending.extend(list(&concept["concept"]).iter().rev());
            }
            index
        });
        if self.folded() {
            labels.get(&code.to_lowercase())
        } else {
            labels.get(code)
        }
        .copied()
    }
}

fn system(group: &Value, field: &str) -> Result<Canonical, Error> {
    Canonical::parse(
        text(&group[field]),
        group[format!("{field}Version")].as_str(),
    )
    .map_err(|e| Error::new("invalid_input", e))
}
fn canonical(c: &Canonical) -> String {
    match &c.version {
        Some(v) => format!("{}|{v}", c.url),
        None => c.url.clone(),
    }
}

pub(super) fn translate(args: &Value) -> Result<Value, Error> {
    for field in ["url", "system", "code", "target", "language"] {
        if (matches!(field, "url" | "system" | "code") || args.get(field).is_some())
            && text(&args[field]).trim().is_empty()
        {
            return Err(format!("Invalid {field}").into());
        }
    }
    let resources = list(&args["workspace"]["terminology"]);
    let unknown = "Unknown ConceptMap or version.";
    let requested = Canonical::parse(text(&args["url"]), None).map_err(|_| unknown)?;
    let map = resources
        .iter()
        .find(|r| {
            r["resourceType"] == "ConceptMap"
                && r["url"] == requested.url
                && requested
                    .version
                    .as_deref()
                    .is_none_or(|v| r["version"] == v)
        })
        .ok_or(unknown)?;
    let locale = args["language"].as_str().map(language).transpose()?;
    let systems: HashMap<_, _> = resources
        .iter()
        .filter(|r| r["resourceType"] == "CodeSystem")
        .map(|resource| {
            (
                text(&resource["url"]),
                System {
                    resource,
                    labels: OnceCell::new(),
                },
            )
        })
        .collect();
    let resolve = |id: &Canonical| {
        systems.get(id.url.as_str()).filter(|s| {
            id.version
                .as_deref()
                .is_none_or(|v| s.resource["version"] == v)
        })
    };
    let code = text(&args["code"]);
    let folded = code.to_lowercase();
    let mut mappings = vec![];
    // The shared validator excludes conditional mappings and checks the
    // release-specific equivalence/relationship and version fields.
    for group in list(&map["group"]) {
        let src = system(group, "source")?;
        let dst = system(group, "target")?;
        let source = canonical(&src);
        let target = canonical(&dst);
        if args["system"] != src.url && args["system"] != source {
            continue;
        }
        if args.get("target").is_some() && args["target"] != dst.url && args["target"] != target {
            continue;
        }
        let insensitive = resolve(&src).is_some_and(System::folded);
        let destination = resolve(&dst);
        for row in list(&group["element"]) {
            let key = text(&row["code"]);
            if key != code && (!insensitive || key.to_lowercase() != folded) {
                continue;
            }
            if row["noMap"] == true || row["target"][0]["equivalence"] == "unmatched" {
                mappings.push(json!({"source":source,"target":target,"noMap":true}));
                continue;
            }
            for t in list(&row["target"]) {
                let concept = destination.and_then(|s| s.concept(text(&t["code"])));
                let label = match (concept, &locale) {
                    (Some(c), Some(tag)) => localized(c, tag)?,
                    _ => None,
                };
                let display = label
                    .or_else(|| t["display"].as_str().filter(|s| !s.is_empty()))
                    .or_else(|| concept.and_then(|c| c["display"].as_str()));
                let relation = t.get("relationship").unwrap_or(&t["equivalence"]);
                let mut hit = json!({"source":source,"target":target,"code":t["code"],"relationship":relation});
                if let Some(display) = display {
                    hit["display"] = display.into()
                }
                if let Some(comment) = t.get("comment") {
                    hit["comment"] = comment.clone()
                }
                mappings.push(hit);
            }
        }
    }
    Ok(json!({"mappings":mappings}))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOURCE: &str = "https://example.org/source";
    const TARGET: &str = "https://example.org/target";
    const MAP: &str = "https://example.org/map";

    fn profile() -> Value {
        json!({
            "resourceType":"StructureDefinition","type":"Patient","name":"Local","id":"local",
            "url":"https://example.org/Local","status":"draft","derivation":"constraint",
            "baseDefinition":"http://hl7.org/fhir/StructureDefinition/Patient","differential":{"element":[]}
        })
    }

    #[test]
    fn inheritance_checks_versioned_parents_cycles_and_element_ids() {
        let mut child = profile();
        child["baseDefinition"] = "https://example.org/Base|1".into();
        let mut base = profile();
        base["url"] = "https://example.org/Base".into();
        base["name"] = "Base".into();
        base["version"] = "1".into();
        let mut w = json!({"niten":1,"profiles":[child,base],"samples":{},
            "dependencies":{"https://example.org/Base":{"name":"example.base","version":"1.0.0","core":false}}});
        assert_eq!(validate(&w).unwrap(), "4.0.1");
        w["profiles"][1]["version"] = "2".into();
        assert!(validate(&w).is_err());
        w["profiles"][1]["version"] = "1".into();
        w["profiles"][1]["baseDefinition"] = "https://example.org/Local".into();
        assert!(validate(&w).is_err());
        w["profiles"][1]["baseDefinition"] =
            "http://hl7.org/fhir/StructureDefinition/Patient".into();
        let el = json!({"id":"Patient.name","path":"Patient.name"});
        w["profiles"][0]["differential"]["element"] = json!([el, el]);
        assert!(validate(&w).is_err());
    }

    fn example(version: &str) -> Value {
        let mut p = profile();
        p["fhirVersion"] = version.into();
        let r4 = version == "4.0.1";
        let rel = if r4 { "equivalence" } else { "relationship" };
        let negative = if r4 { "disjoint" } else { "not-related-to" };
        let mut group = json!({"source":SOURCE,"target":TARGET,"element":[
            {"code":"H","target":[
                {"code":"A",(rel):"equivalent","display":"Map label"},
                {"code":"B",(rel):negative,"comment":"Different concept"}
            ]},
            if r4 {json!({"code":"X","target":[{"equivalence":"unmatched"}]})} else {json!({"code":"X","noMap":true})}
        ]});
        if r4 {
            group["targetVersion"] = "1".into()
        } else {
            group["target"] = format!("{TARGET}|1").into()
        }
        let terms = json!([
            {"resourceType":"CodeSystem","url":SOURCE,"caseSensitive":false},
            {"resourceType":"CodeSystem","url":TARGET,"version":"1","caseSensitive":false,
             "concept":[{"code":"parent","concept":[
                 {"code":"a","display":"Default label","designation":[
                     {"language":"fr","value":"Base language"},
                     {"language":"fr-CA","value":"Regional label"}
                 ]},
                 {"code":"b","display":"Other"}
             ]}]},
            {"resourceType":"ConceptMap","url":MAP,"version":"3","group":[group]}
        ]);
        json!({"workspace":{"niten":1,"samples":{},"profiles":[p],"terminology":terms},
               "url":format!("{MAP}|3"),"system":SOURCE,"target":TARGET,"code":"h","language":"FR-ca"})
    }

    #[test]
    fn exact_locale_then_base_then_map_label_and_explicit_negative_rows() {
        for version in ["4.0.1", "5.0.0", "6.0.0-ballot5"] {
            let mut args = example(version);
            assert_eq!(validate(&args["workspace"]).unwrap(), version);
            let hit = translate(&args).unwrap();
            let negative = if version == "4.0.1" {
                "disjoint"
            } else {
                "not-related-to"
            };
            assert_eq!(
                hit["mappings"],
                json!([
                    {"source":SOURCE,"target":format!("{TARGET}|1"),"code":"A","relationship":"equivalent","display":"Regional label"},
                    {"source":SOURCE,"target":format!("{TARGET}|1"),"code":"B","relationship":negative,"comment":"Different concept","display":"Other"}
                ])
            );
            args["language"] = "fr-BE".into();
            assert_eq!(
                translate(&args).unwrap()["mappings"][0]["display"],
                "Base language"
            );
            args["language"] = "en".into();
            assert_eq!(
                translate(&args).unwrap()["mappings"][0]["display"],
                "Map label"
            );
            args["code"] = "X".into();
            assert_eq!(
                translate(&args).unwrap()["mappings"],
                json!([{"source":SOURCE,"target":format!("{TARGET}|1"),"noMap":true}])
            );
            args["code"] = "unknown".into();
            assert_eq!(translate(&args).unwrap()["mappings"], json!([]));
        }
    }

    #[test]
    fn translations_are_directional_and_version_pins_never_fall_back_to_other_systems() {
        let mut args = example("5.0.0");
        args["target"] = format!("{TARGET}|2").into();
        assert_eq!(translate(&args).unwrap()["mappings"], json!([]));
        args["target"] = format!("{TARGET}|1").into();
        args["workspace"]["terminology"][1]["version"] = "2".into();
        let hits = translate(&args).unwrap();
        assert_eq!(hits["mappings"][0]["display"], "Map label");
        assert!(hits["mappings"][1].get("display").is_none());
        args["system"] = TARGET.into();
        args["target"] = SOURCE.into();
        args["code"] = "a".into();
        assert_eq!(translate(&args).unwrap()["mappings"], json!([]));
        args["language"] = "en_US".into();
        assert!(translate(&args).is_err());
        args["language"] = "en".into();
        args["url"] = format!("{MAP}|4").into();
        assert!(translate(&args).is_err());
    }

    #[test]
    fn workspace_rejects_conditional_maps_and_wrong_release_fields() {
        let mut args = example("4.0.1");
        args["workspace"]["terminology"][2]["group"][0]["element"][0]["target"][0]["dependsOn"] =
            json!([]);
        assert!(validate(&args["workspace"]).is_err());
        let mut args = example("6.0.0-ballot5");
        args["workspace"]["terminology"][2]["group"][0]["targetVersion"] = "1".into();
        assert!(validate(&args["workspace"]).is_err());
    }
}
