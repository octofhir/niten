//! Resolve the references an offline consumer sees. Only traverse authored
//! differentials: snapshots also contain rules inherited from the whole base.
use super::*;
use std::collections::{BTreeSet, VecDeque};
use term_squid_core::Canonical;

const SD: &str = "StructureDefinition";
const VS: &str = "ValueSet";
const CS: &str = "CodeSystem";
const ISSUE_LIMIT: usize = 200;

// Core projections are terminal. External resources can introduce their own
// dependencies and are followed only if a matching reference reaches them.
struct Candidate<'a> {
    version: &'a str,
    resource: Option<&'a Value>,
}
type Index<'a> = HashMap<(&'a str, &'a str), Vec<Candidate<'a>>>;

fn index<'a>(definitions: &'a [Value], dependencies: &'a [Value], fhir: &'a str) -> Index<'a> {
    let mut index = Index::new();
    for r in definitions.iter().chain(dependencies) {
        index
            .entry((text(&r["resourceType"]), text(&r["url"])))
            .or_default()
            .push(Candidate {
                version: text(&r["version"]),
                resource: Some(r),
            });
    }
    if let Ok(core) = crate::snapshot::core(&[json!({"fhirVersion":fhir})]) {
        for (name, sd) in core.as_object().into_iter().flatten() {
            // The ballot 5 archive ships seven definitions unchanged from
            // ballot 4. See the source version checks in generate-core.mjs.
            let version = match (fhir, name.as_str()) {
                (
                    "6.0.0-ballot5",
                    "InsurancePlan" | "EnrollmentRequest" | "EnrollmentResponse" | "Invoice"
                    | "Contract" | "InsuranceProduct" | "StructureMap",
                ) => "6.0.0-ballot4",
                _ => fhir,
            };
            index
                .entry((SD, text(&sd["url"])))
                .or_default()
                .push(Candidate {
                    version,
                    resource: None,
                });
        }
    }
    static TERMS: [std::sync::OnceLock<Vec<Value>>; 3] = [const { std::sync::OnceLock::new() }; 3];
    let (slot, data) = match fhir {
        "4.0.1" => (0, include_str!("../r4-terms.json")),
        "5.0.0" => (1, include_str!("../r5-terms.json")),
        "6.0.0-ballot5" => (2, include_str!("../r6-terms.json")),
        _ => return index,
    };
    for term in
        TERMS[slot].get_or_init(|| serde_json::from_str(data).expect("compiled terminology"))
    {
        index
            .entry((text(&term["resourceType"]), text(&term["url"])))
            .or_default()
            .push(Candidate {
                version: text(&term["version"]),
                resource: None,
            });
    }
    index
}

fn visit(r: &Value, mut check: impl FnMut(&str, &str, Canonical)) {
    let mut add = |path: &str, kind: &str, value: &Value, version: &str| {
        let raw = text(value);
        if raw.is_empty() {
            return;
        }
        if let Some(id) = raw.strip_prefix('#')
            && list(&r["contained"])
                .iter()
                .any(|c| c["resourceType"] == kind && c["id"] == id)
        {
            return;
        }
        // R4 ConceptMap and ValueSet compose clauses carry a separate version.
        // An invalid or conflicting pair must never become an unpinned lookup.
        let mut target = Canonical::parse(raw, (!version.is_empty()).then_some(version))
            .unwrap_or_else(|_| Canonical {
                url: raw.to_owned(),
                version: None,
            });
        if target.version.as_deref() == Some("*") {
            target.version = None;
        }
        check(path, kind, target);
    };
    match text(&r["resourceType"]) {
        SD => {
            add("baseDefinition", SD, &r["baseDefinition"], "");
            for el in list(&r["differential"]["element"]) {
                let path = el["id"].as_str().unwrap_or(text(&el["path"]));
                for ty in list(&el["type"]) {
                    for field in ["profile", "targetProfile"] {
                        for url in list(&ty[field]) {
                            add(path, SD, url, "");
                        }
                    }
                }
                let binding = &el["binding"];
                add(path, VS, &binding["valueSet"], "");
                for part in list(&binding["additional"]) {
                    add(path, VS, &part["valueSet"], "");
                }
                for ext in list(&binding["extension"]) {
                    if matches!(
                        text(&ext["url"]),
                        "http://hl7.org/fhir/StructureDefinition/elementdefinition-maxValueSet"
                            | "http://hl7.org/fhir/StructureDefinition/elementdefinition-minValueSet"
                    ) {
                        add(path, VS, &ext["valueCanonical"], "");
                    }
                }
            }
        }
        VS => {
            for field in ["include", "exclude"] {
                for (i, part) in list(&r["compose"][field]).iter().enumerate() {
                    let path = format!("compose.{field}[{i}]");
                    add(
                        &format!("{path}.system"),
                        CS,
                        &part["system"],
                        text(&part["version"]),
                    );
                    for (j, url) in list(&part["valueSet"]).iter().enumerate() {
                        add(&format!("{path}.valueSet[{j}]"), VS, url, "");
                    }
                }
            }
        }
        CS => {
            add("supplements", CS, &r["supplements"], "");
            add("valueSet", VS, &r["valueSet"], "");
        }
        "ConceptMap" => {
            for field in [
                "sourceCanonical",
                "targetCanonical",
                "sourceScopeCanonical",
                "targetScopeCanonical",
            ] {
                add(field, VS, &r[field], "");
            }
            for (i, prop) in list(&r["property"]).iter().enumerate() {
                add(&format!("property[{i}].system"), CS, &prop["system"], "");
            }
            for (i, group) in list(&r["group"]).iter().enumerate() {
                for side in ["source", "target"] {
                    add(
                        &format!("group[{i}].{side}"),
                        CS,
                        &group[side],
                        text(&group[format!("{side}Version")]),
                    );
                }
            }
        }
        _ => {}
    }
}

fn matches(candidate: &Candidate, target: &Canonical) -> bool {
    target
        .version
        .as_ref()
        .is_none_or(|v| candidate.version == v)
}

/// Exact lookup requests for the pinned package reader. Resolve local and
/// embedded hits first to avoid loading unrelated dependency files.
pub(super) fn targets(definitions: &[Value], fhir: &str) -> Vec<(String, String)> {
    let known = index(definitions, &[], fhir);
    let mut keys = BTreeSet::new();
    for r in definitions {
        visit(r, |_, kind, target| {
            if target.url.starts_with('#')
                || known
                    .get(&(kind, &target.url))
                    .is_some_and(|rows| rows.iter().any(|c| matches(c, &target)))
            {
                return;
            }
            let canonical = match target.version {
                Some(pin) => format!("{}|{pin}", target.url),
                None => target.url,
            };
            keys.insert((kind.to_owned(), canonical));
        });
    }
    keys.into_iter().collect()
}

pub(super) fn inspect(definitions: &[Value], dependencies: &[Value], fhir: &str) -> Vec<Value> {
    let known = index(definitions, dependencies, fhir);
    let mut pending = VecDeque::from_iter(definitions);
    let mut visited = HashSet::new();
    let mut issues = Vec::new();
    while let Some(source) = pending.pop_front() {
        let url = text(&source["url"]);
        if !visited.insert((text(&source["resourceType"]), url, text(&source["version"]))) {
            continue;
        }
        let mut reported = BTreeSet::new();
        visit(source, |path, kind, target| {
            if issues.len() > ISSUE_LIMIT {
                return;
            }
            let found = known
                .get(&(kind, &target.url))
                .map_or(&[][..], Vec::as_slice);
            if let Some(hit) = found.iter().find(|c| matches(c, &target)) {
                if let Some(resource) = hit.resource {
                    pending.push_back(resource);
                }
                return;
            }
            // A primary and additional binding may name the same ValueSet.
            if !reported.insert((path.to_owned(), kind.to_owned(), target.clone())) {
                return;
            }
            if issues.len() == ISSUE_LIMIT {
                issues.push(json!({"kind":"limit","source":"Package","path":"",
                    "message":format!("Only the first {ISSUE_LIMIT} unresolved references are shown.")}));
                return;
            }
            let mut issue = json!({
                "kind": if found.is_empty() { "missing" } else { "version" },
                "source":title(source), "sourceUrl":url,"path":path,
                "type":kind, "url":target.url,
            });
            if let Some(pin) = target.version {
                issue["requested"] = json!(pin);
            }
            if !found.is_empty() {
                let versions = found
                    .iter()
                    .map(|c| {
                        if c.version.is_empty() {
                            "unversioned"
                        } else {
                            c.version
                        }
                    })
                    .collect::<BTreeSet<_>>();
                issue["available"] = json!(versions.into_iter().collect::<Vec<_>>().join(", "));
            }
            issues.push(issue);
        });
        if issues.len() > ISSUE_LIMIT {
            break;
        }
    }
    issues
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uses_exact_embedded_release_and_reports_unknown_hl7_urls() {
        for release in ["4.0.1", "5.0.0", "6.0.0-ballot5"] {
            let p = json!({"resourceType":SD,"url":"https://test/profile","title":"Sample patient",
                "baseDefinition":format!("http://hl7.org/fhir/StructureDefinition/Patient|{release}"),
                "differential":{"element":[
                    {"id":"Patient.gender","binding":{
                        "valueSet":format!("http://hl7.org/fhir/ValueSet/administrative-gender|{release}"),
                        "additional":[{"valueSet":"http://hl7.org/fhir/ValueSet/administrative-gender|0.0.0"}]}},
                    {"id":"Patient.extension:nickname","type":[{"code":"Extension","profile":["http://hl7.org/fhir/StructureDefinition/fictional"]}]},
                    {"id":"Patient.generalPractitioner","type":[{"code":"Reference","targetProfile":["https://test/practitioner|2"]}]}
                ]},
                "snapshot":{"element":[{"id":"Patient.link","binding":{"valueSet":"https://test/inherited"}}]}
            });
            let issues = inspect(&[p], &[], release);
            assert_eq!(issues.len(), 3);
            assert_eq!(
                issues[0],
                json!({"kind":"version","path":"Patient.gender","type":VS,
                "source":"Sample patient","sourceUrl":"https://test/profile",
                "url":"http://hl7.org/fhir/ValueSet/administrative-gender","requested":"0.0.0","available":release})
            );
            assert_eq!(issues[1]["path"], "Patient.extension:nickname");
            assert_eq!(issues[1]["kind"], "missing");
            assert_eq!(issues[2]["requested"], "2");
            assert_eq!(issues[2]["type"], SD);
        }
    }

    #[test]
    fn distinguishes_package_release_from_core_resource_business_version() {
        let package = [json!({"resourceType":SD,"url":"https://test/profile",
        "differential":{"element":[{"id":"Patient.generalPractitioner","type":[
            {"code":"Reference","targetProfile":[
                "http://hl7.org/fhir/StructureDefinition/InsurancePlan|6.0.0-ballot4",
                "http://hl7.org/fhir/StructureDefinition/InsurancePlan|6.0.0-ballot5"
            ]}]},{"id":"Patient.gender","binding":{"valueSet":"https://test/missing",
                "additional":[{"valueSet":"https://test/missing"}]}}
        ]}})];
        let issues = inspect(&package, &[], "6.0.0-ballot5");
        assert_eq!(issues.len(), 2);
        assert_eq!(issues[0]["available"], "6.0.0-ballot4");
        assert_eq!(issues[0]["requested"], "6.0.0-ballot5");
        assert_eq!(issues[1]["url"], "https://test/missing");
    }

    #[test]
    fn follows_only_reachable_dependencies_including_cyclic_compositions() {
        let package = [
            json!({"resourceType":SD, "url":"https://test/child",
                "baseDefinition":"https://test/parent|2",
                "differential":{"element":[{"id":"Patient.code","binding":{"valueSet":"https://test/codes|*"}}]}
            }),
            json!({"resourceType":VS,"url":"https://test/codes","version":"1"}),
        ];
        let deps = [
            json!({"resourceType":SD,"url":"https://test/parent","version":"2","differential":{"element":[
                {"id":"Patient.gender","binding":{"valueSet":"https://test/vs"}}]}}),
            json!({"resourceType":VS,"name":"Gender","url":"https://test/vs","compose":{
                "include":[{"system":"https://test/cs","version":"2"}],
                "exclude":[{"valueSet":["https://test/vs","https://test/missing|1"]}]
            }}),
            json!({"resourceType":CS,"url":"https://test/cs","version":"1"}),
            json!({"resourceType":CS,"url":"https://test/unrelated","supplements":"https://test/broken"}),
            json!({"resourceType":CS,"url":"https://test/missing","version":"1"}),
        ];
        assert_eq!(
            targets(&package, "4.0.1"),
            vec![(SD.to_owned(), "https://test/parent|2".to_owned())]
        );
        let issues = inspect(&package, &deps, "4.0.1");
        assert_eq!(issues.len(), 2);
        assert_eq!(issues[0]["path"], "compose.include[0].system");
        assert_eq!(issues[0]["available"], "1");
        assert_eq!(issues[0]["requested"], "2");
        assert_eq!(issues[1]["path"], "compose.exclude[0].valueSet[1]");
        assert_eq!(issues[1]["kind"], "missing");
        assert_eq!(issues[1]["source"], "Gender");
    }

    #[test]
    fn maps_respect_system_versions_and_collect_unique_requests() {
        let package = [
            json!({"resourceType":"ConceptMap","url":"https://test/map","sourceCanonical":"https://test/vs",
                "group":[{"source":"https://test/system", "sourceVersion":"A", "target":"https://test/system|B"}]}),
            json!({"resourceType":CS, "url":"https://test/system","valueSet":"https://test/vs",
                "supplements":"https://test/system|A"}),
        ];
        assert_eq!(
            targets(&package, "4.0.1"),
            vec![
                (CS.to_owned(), "https://test/system|A".to_owned()),
                (CS.to_owned(), "https://test/system|B".to_owned()),
                (VS.to_owned(), "https://test/vs".to_owned())
            ]
        );
        let issues = inspect(
            &package,
            &[json!({"resourceType":CS,"url":"https://test/system","version":"B"})],
            "4.0.1",
        );
        assert_eq!(issues.len(), 4);
        assert_eq!(issues[1]["path"], "group[0].source");
        assert_eq!(issues[1]["available"], "B, unversioned");
    }

    #[test]
    fn bounds_reports_and_checks_contained_binding_targets() {
        let mut rows = vec![json!({"id":"Patient.gender","binding":{"valueSet":"#local"}})];
        rows.extend((0..=ISSUE_LIMIT).map(
            |i| json!({"id":format!("Patient.identifier:s{i}"),"binding":{"valueSet":"#missing"}}),
        ));
        let package = [json!({"resourceType":SD,"url":"https://test/local",
            "contained":[{"resourceType":VS,"id":"local"}],"differential":{"element":rows}})];
        assert!(targets(&package, "4.0.1").is_empty());
        let issues = inspect(&package, &[], "4.0.1");
        assert_eq!(issues.len(), ISSUE_LIMIT + 1);
        assert_eq!(issues[0]["path"], "Patient.identifier:s0");
        assert_eq!(issues[ISSUE_LIMIT]["kind"], "limit");
    }
}
