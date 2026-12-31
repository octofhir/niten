//! A folder update has no generated FSH fallback. Only propose edits to
//! unambiguous lines that Maki can reproduce from the entire source group.
use crate::review::{fsh, source};
use serde_json::{Value, json};
use std::collections::BTreeSet;

const SIMPLE: &str = "Only direct cardinality and Must Support rules can be updated in the folder. Use Export to review other edits.";
const AMBIGUOUS: &str = "This rule may come from a RuleSet, a nested rule or several lines. Edit it in the original FSH to avoid changing other definitions.";

pub(super) fn preview(
    files: &[Value],
    canonical: &str,
    fhir: &str,
    selected: &Value,
) -> Result<Value, String> {
    preview_with(
        files,
        canonical,
        fhir,
        selected,
        crate::desktop::compile_fsh,
    )
}

fn preview_with(
    files: &[Value],
    canonical: &str,
    fhir: &str,
    selected: &Value,
    worker: impl Fn(&Value) -> Result<Value, String>,
) -> Result<Value, String> {
    let compile = |sources: &[Value]| -> Result<Vec<Value>, String> {
        let input = sources
            .iter()
            .map(|f| json!({"name":f["name"],"text":f["text"]}))
            .collect::<Vec<_>>();
        let mut result = worker(&json!({"files":input,"canonical":canonical,"fhirVersion":fhir}))?;
        if result["needsCore"] == true {
            return Err("Install the matching FHIR core package before reviewing changes.".into());
        }
        for key in ["diagnostics", "warnings"] {
            if let Some(issue) = result[key].as_array().and_then(|rows| rows.first()) {
                let message = issue["message"]
                    .as_str()
                    .or_else(|| issue.as_str())
                    .unwrap_or("Review the FSH rules.");
                return Err(format!("Maki could not verify this edit. {message}"));
            }
        }
        match result["profiles"].take() {
            Value::Array(rows) if !rows.is_empty() => Ok(rows),
            _ => Err("Maki could not verify the profile definitions.".into()),
        }
    };
    let original = compile(files)?;
    let url = selected["url"].as_str().ok_or(SIMPLE)?;
    let mut desired = original.clone();
    let target = desired.iter_mut().find(|p| p["url"] == url).ok_or(
        "This profile is not in the open folder. Reopen the project to review its sources.",
    )?;
    *target = selected.clone();
    let report = fsh::check(&desired, &original, fhir);
    if let Some(note) = report.notes.first() {
        return Err(note.clone());
    }
    let mut elements = BTreeSet::new();
    for change in report.changes.iter().filter(|c| c["layer"] == "definition") {
        if change["url"] != url {
            return Err("Review one profile at a time before updating the folder.".into());
        }
        let id = change["id"].as_str().ok_or(SIMPLE)?;
        let row = element(selected, id).ok_or(SIMPLE)?;
        // Treat editor input as data. No path or cardinality may inject FSH
        // syntax, and a slice must never be mistaken for an ordinary element.
        let path = id.split_once('.').ok_or(SIMPLE)?.1;
        if !path.split('.').all(|s| {
            let field = s.strip_suffix("[x]").unwrap_or(s);
            !field.is_empty() && field.bytes().all(|b| b.is_ascii_alphanumeric())
        }) || row["path"] != id
            || row.get("min").is_some_and(|v| !v.is_u64())
            || row
                .get("max")
                .is_some_and(|v| v != "*" && !v.as_str().is_some_and(|m| m.parse::<u32>().is_ok()))
            || row.get("mustSupport").is_some_and(|v| !v.is_boolean())
            || !matches!(
                change["field"].as_str(),
                Some("min" | "max" | "mustSupport" | "element")
            )
        {
            return Err(SIMPLE.into());
        }
        elements.insert(id);
    }
    if elements.is_empty() {
        return Err("No FSH changes to save for this profile.".into());
    }
    let mut candidate = source::patch(files, &report.changes, &desired).ok_or(AMBIGUOUS)?;
    let mut changed = files
        .iter()
        .zip(&candidate)
        .enumerate()
        .filter(|(_, (a, b))| a["text"] != b["text"]);
    let (index, _) = changed.next().ok_or(SIMPLE)?;
    if changed.next().is_some() {
        return Err("This edit would change multiple files. Review one file at a time.".into());
    }
    let before = files[index]["text"].as_str().ok_or(SIMPLE)?;
    let proposed = candidate[index]["text"].as_str().ok_or(SIMPLE)?;
    let after = if !before.ends_with('\n') {
        proposed
            .strip_suffix("\r\n")
            .or_else(|| proposed.strip_suffix('\n'))
            .unwrap_or(proposed)
    } else {
        proposed
    };
    let after = after.to_owned();
    let rows = diff(before, &after, &elements)?;
    let mut probe = files.to_vec();
    let mut unclaimed = before.split_inclusive('\n').collect::<Vec<_>>();
    let mut needs_probe = false;
    for row in &rows {
        if !row.before.is_empty() {
            unclaimed[row.line - 1] = "\n";
            needs_probe = true;
        }
    }
    // Removing the direct lines from a scratch copy exposes any overlapping
    // RuleSet contributions, including parameterized inserts. This also catches
    // attempted appends over constraints that have no owning source line.
    let residual = if needs_probe {
        probe[index]["text"] = unclaimed.concat().into();
        compile(&probe).map_err(|_| AMBIGUOUS)?
    } else {
        original
    };
    let owner = residual.iter().find(|p| p["url"] == url).ok_or(AMBIGUOUS)?;
    for id in &elements {
        if element(owner, id).is_some_and(|row| {
            ["min", "max", "mustSupport"]
                .iter()
                .any(|key| row.get(*key).is_some())
        }) {
            return Err(format!("{id}. {AMBIGUOUS}"));
        }
    }
    candidate[index]["text"] = json!(after);
    let compiled = compile(&candidate)?;
    let verified = fsh::check(&desired, &compiled, fhir);
    if !verified.notes.is_empty() || !verified.changes.is_empty() {
        return Err("The edited FSH does not reproduce the profiles and their inherited rules. Review the original FSH before saving.".into());
    }
    Ok(json!({
        "file":files[index]["path"], "text":after, "changes":rows,
        "profile":selected["name"], "url":url, "elements":elements, "compiled":compiled
    }))
}

fn element<'a>(profile: &'a Value, id: &str) -> Option<&'a Value> {
    profile["differential"]["element"]
        .as_array()?
        .iter()
        .find(|el| el["id"] == id)
}

#[derive(serde::Serialize)]
struct Change<'a> {
    line: usize,
    before: &'a str,
    after: &'a str,
    id: &'a str,
}

// source::patch replaces lines in place, then inserts new rules as one group
// at the end of the selected declaration. Its untouched suffix can include
// other profiles. Never report those lines as replacements.
fn diff<'a>(
    before: &'a str,
    after: &'a str,
    elements: &BTreeSet<&'a str>,
) -> Result<Vec<Change<'a>>, String> {
    let old = before.lines().collect::<Vec<_>>();
    let new = after.lines().collect::<Vec<_>>();
    let inserted = new.len().checked_sub(old.len()).ok_or(SIMPLE)?;
    let suffix = old
        .iter()
        .rev()
        .zip(new.iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    let mut pending = elements.clone();
    let mut rows = vec![];
    for (i, line) in new.iter().take(new.len() - suffix).enumerate() {
        let prior = if i < old.len() - suffix { old[i] } else { "" };
        if prior == *line {
            continue;
        }
        let path = line
            .strip_prefix('*')
            .and_then(|rule| rule.split_whitespace().next())
            .ok_or(SIMPLE)?;
        let id = pending
            .iter()
            .copied()
            .find(|id| id.split_once('.').is_some_and(|(_, p)| p == path))
            .ok_or(AMBIGUOUS)?;
        pending.remove(id);
        rows.push(Change {
            line: i + 1,
            before: prior,
            after: line,
            id,
        });
    }
    if !pending.is_empty() || inserted > rows.len() {
        return Err(AMBIGUOUS.into());
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: &str = "https://example.org/guide";
    const URL: &str = "https://example.org/guide/StructureDefinition/clinic";
    const FILE: &str = "input/fsh/profiles/patient.fsh";
    const SOURCE: &str = "\u{feff}Profile: Clinic\r\nParent: Patient\r\n* insert Shared\r\n* birthDate 1..1 // intake\r\n\r\nProfile: Other\r\nParent: Patient\r\n* active MS";

    fn inputs(source: &str) -> [Value; 2] {
        [
            json!({"name":"shared.fsh","path":"input/fsh/shared.fsh","text":"RuleSet: Shared\n* name 1..*\n"}),
            json!({"name":"patient.fsh","path":FILE,"text":source}),
        ]
    }

    fn profile() -> Value {
        json!({
            "resourceType":"StructureDefinition","name":"Clinic","type":"Patient",
            "id":"clinic","url":URL,"status":"draft","fhirVersion":"4.0.1",
            "kind":"resource","derivation":"constraint",
            "baseDefinition":"http://hl7.org/fhir/StructureDefinition/Patient",
            "differential":{"element":[
                {"id":"Patient.name","path":"Patient.name","min":1,"max":"*"},
                {"id":"Patient.birthDate","path":"Patient.birthDate","min":1,"max":"1"}
            ]}
        })
    }

    fn edited() -> Value {
        let mut p = profile();
        p["differential"]["element"][1]["mustSupport"] = json!(true);
        p
    }

    #[test]
    fn direct_and_added_rules_preserve_shared_sources_and_neighboring_profiles() {
        let mut desired = edited();
        desired["differential"]["element"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":"Patient.gender","path":"Patient.gender","mustSupport":true}));
        let mut other = profile();
        other["id"] = json!("other");
        other["name"] = json!("Other");
        other["url"] = json!("https://example.org/guide/StructureDefinition/other");
        other["differential"]["element"] =
            json!([{"id":"Patient.active","path":"Patient.active","mustSupport":true}]);
        let expected = SOURCE.replace("1..1 // intake", "1..1 MS // intake\r\n* gender MS");
        let output = preview_with(&inputs(SOURCE), BASE, "4.0.1", &desired, |req| {
            assert_eq!(req["canonical"], BASE);
            assert_eq!(req["fhirVersion"], "4.0.1");
            assert_eq!(req["files"][0]["text"], inputs(SOURCE)[0]["text"]);
            assert!(req["files"][1].get("path").is_none());
            let text = req["files"][1]["text"].as_str().unwrap();
            let mut p = profile();
            if text == expected {
                p = desired.clone();
            } else if text != SOURCE {
                assert!(!text.contains("birthDate"));
                p["differential"]["element"].as_array_mut().unwrap().pop();
            }
            Ok(json!({"profiles":[p,other],"warnings":[]}))
        })
        .unwrap();
        assert_eq!(output["text"], expected);
        assert_eq!(output["file"], FILE);
        assert_eq!(output["compiled"], json!([desired, other]));
        assert_eq!(
            output["changes"],
            json!([
                {"line":4,"id":"Patient.birthDate","before":"* birthDate 1..1 // intake","after":"* birthDate 1..1 MS // intake"},
                {"line":5,"id":"Patient.gender","before":"","after":"* gender MS"}
            ])
        );
    }

    #[test]
    fn no_generated_fallback_for_shared_or_uncertain_edits() {
        let worker = |_: &Value| Ok(json!({"profiles":[profile()]}));
        let mut shared = profile();
        shared["differential"]["element"][0]["min"] = json!(2);
        // The inserted RuleSet alone supplies Patient.name.
        assert!(
            preview_with(&inputs(SOURCE), BASE, "4.0.1", &shared, worker)
                .unwrap_err()
                .contains("RuleSet")
        );
        // Blanking the direct line still yields a constraint on birthDate.
        assert!(
            preview_with(&inputs(SOURCE), BASE, "4.0.1", &edited(), worker)
                .unwrap_err()
                .contains("RuleSet")
        );
        let duplicate = SOURCE.replace("* birthDate", "* birthDate MS\r\n* birthDate");
        assert!(preview_with(&inputs(&duplicate), BASE, "4.0.1", &edited(), worker).is_err());
        let mut changed = edited();
        changed["publisher"] = json!("A different publisher");
        assert!(preview_with(&inputs(SOURCE), BASE, "4.0.1", &changed, worker).is_err());
        assert!(
            preview_with(&inputs(SOURCE), BASE, "4.0.1", &profile(), worker)
                .unwrap_err()
                .contains("No FSH changes")
        );
    }

    #[test]
    fn reject_incomplete_compilation_and_inexact_differential() {
        for bad in [
            json!({"needsCore":true}),
            json!({"diagnostics":[{"message":"Unknown path"}]}),
            json!({"profiles":[edited()],"warnings":["Review this"]}),
            json!({"profiles":[profile()]}),
        ] {
            let result = preview_with(&inputs(SOURCE), BASE, "4.0.1", &edited(), |req| {
                let text = req["files"][1]["text"].as_str().unwrap();
                if text.contains("1..1 MS") {
                    return Ok(bad.clone());
                }
                let mut p = profile();
                if !text.contains("birthDate") {
                    p["differential"]["element"].as_array_mut().unwrap().pop();
                }
                Ok(json!({"profiles":[p]}))
            });
            assert!(result.is_err(), "{bad}");
        }
    }

    #[test]
    fn append_preserves_missing_final_newline() {
        let source = "Profile: Clinic\r\nParent: Patient\r\n* name 1..*";
        let expected = format!("{source}\r\n* birthDate 1..1");
        let result = preview_with(&inputs(source), BASE, "4.0.1", &profile(), |req| {
            let mut p = profile();
            if req["files"][1]["text"] == source {
                p["differential"]["element"].as_array_mut().unwrap().pop();
            } else {
                assert_eq!(req["files"][1]["text"], expected);
            }
            Ok(json!({"profiles":[p]}))
        })
        .unwrap();
        assert_eq!(result["text"], expected);
        assert_eq!(result["changes"][0]["line"], 4);
    }
}
