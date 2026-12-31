//! Compare the actual authored rules first, then independently rebuild each
//! side to find inherited effects. Stored snapshots may predate an edit.
use super::*;

fn index<'a>(profiles: &'a [Value], label: &str, notes: &mut Vec<String>) -> Vec<&'a Value> {
    let mut result = vec![];
    let mut seen = HashSet::new();
    for p in profiles {
        let url = text(&p["url"]);
        if url.is_empty() || text(&p["type"]).is_empty() {
            notes.push(format!(
                "A {label} definition has no canonical URL or type and could not be compared."
            ));
        } else if !seen.insert(url) {
            notes.push(format!(
                "Duplicate {label} canonical URL {url}. The comparison is incomplete."
            ));
        } else {
            result.push(p);
        }
    }
    result
}

fn metadata(a: &Value, b: &Value, version: &str) -> Vec<Value> {
    let id = text(&a["type"]);
    let mut rows = fields(id, a, b, &["snapshot", "differential"]);
    rows.retain(|r| {
        if r.get("before").is_some() {return true}
        let after = &r["after"];
        match text(&r["field"]) {
            "fhirVersion" => after != version,
            "abstract" => after != false,
            "extension" if id == "Extension" && version != "4.0.1" => *after != json!([{
                "url":"http://hl7.org/fhir/StructureDefinition/structuredefinition-type-characteristics",
                "valueCode":"can-bind"
            }]),
            _ => true,
        }
    });
    for mut row in fields(id, &a["differential"], &b["differential"], &["element"]) {
        row["field"] = format!("differential.{}", text(&row["field"])).into();
        rows.push(row);
    }
    rows
}

fn valid_rows(sd: &Value) -> bool {
    let mut ids = HashSet::new();
    sd["differential"]["element"].is_array()
        && entries(sd).iter().all(|e| {
            let id = text(&e["id"]);
            !id.is_empty() && ids.insert(id)
        })
}

fn remove(v: &mut Value, key: &str) {
    if let Some(obj) = v.as_object_mut() {
        obj.remove(key);
    }
}

// Ignore only known compiler defaults, never a lost explicit source or a
// change to a cardinality introduced by a fixed value.
fn normalized(rows: &[Value], layers: &[&Value], reference: &[Value]) -> Vec<Value> {
    let original: HashMap<_, _> = reference.iter().map(|e| (text(&e["id"]), e)).collect();
    let mut owners = HashMap::new();
    for layer in layers {
        for e in entries(layer) {
            for c in list(&e["constraint"]) {
                owners.insert((text(&e["id"]), text(&c["key"])), &layer["url"]);
            }
        }
    }
    let mut result = vec![];
    for row in rows {
        let id = text(&row["id"]);
        let prior = original.get(id).copied().unwrap_or(&Value::Null);
        let mut e = row.clone();
        if !prior.is_null()
            && prior.get("sliceName").is_none()
            && slice_name(id).is_some_and(|slice| e["sliceName"] == slice)
        {
            remove(&mut e, "sliceName");
        }
        if prior["slicing"].is_object() && e["slicing"].is_object() {
            if prior["slicing"].get("ordered").is_none() && e["slicing"]["ordered"] == false {
                remove(&mut e["slicing"], "ordered");
            }
            if prior["slicing"].get("description").is_none()
                && text(&e["path"]).ends_with(".extension")
                && e["slicing"]["description"] == "Extensions are always sliced by (at least) url"
            {
                remove(&mut e["slicing"], "description");
            }
        }
        if let Some(types) = e.get_mut("type").and_then(Value::as_array_mut) {
            for t in types.iter_mut() {
                for k in ["profile", "targetProfile"] {
                    if let Some(refs) = t.get_mut(k).and_then(Value::as_array_mut) {
                        refs.sort_by(|a, b| text(a).cmp(text(b)));
                    }
                }
            }
            types.sort_by(|a, b| text(&a["code"]).cmp(text(&b["code"])));
        }
        if let Some(rules) = e.get_mut("constraint").and_then(Value::as_array_mut) {
            for c in rules.iter_mut() {
                if let Some(expected) = list(&prior["constraint"])
                    .iter()
                    .find(|i| i["key"] == c["key"])
                    && expected.get("source").is_none()
                    && c["source"].is_string()
                    && owners.get(&(id, text(&c["key"]))).copied() == c.get("source")
                {
                    remove(c, "source");
                }
            }
            rules.sort_by(|a, b| text(&a["key"]).cmp(text(&b["key"])));
        }
        let path = id
            .split('.')
            .map(|s| s.split(':').next().unwrap_or_default())
            .collect::<Vec<_>>()
            .join(".");
        if e["path"] != path
            || e.as_object()
                .is_some_and(|m| m.keys().any(|k| k != "id" && k != "path"))
        {
            result.push(e);
        }
    }
    result
}

fn effective(
    p: &Value,
    profiles: &[Value],
    version: &str,
    label: &str,
    notes: &mut Vec<String>,
) -> Option<Value> {
    let expansion =
        check_release(profiles, version).and_then(|_| crate::snapshot::expand(p, profiles));
    match expansion {
        Ok(sd) if sd["snapshot"]["element"].is_array() => Some(sd),
        result => {
            let message = result.err().unwrap_or_default();
            let safe = [
                "Resolve ",
                "Cannot expand ",
                "Unresolved ",
                "Incomplete base ",
                "Missing slice ",
                "Circular ",
                "The workspace ",
                "Profiles from ",
                "Unsupported FHIR ",
                "Missing parent ",
            ];
            let reason = if safe.iter().any(|s| message.starts_with(s)) {
                message
                    .lines()
                    .next()
                    .unwrap_or_default()
                    .chars()
                    .take(300)
                    .collect::<String>()
            } else {
                "Check the profile and its parent definitions.".into()
            };
            notes.push(format!(
                "Could not compare the {label} snapshot for {}. {reason}",
                text(&p["url"])
            ));
            None
        }
    }
}

#[derive(Default)]
pub(super) struct Comparison {
    pub changes: Vec<Value>,
    pub notes: Vec<String>,
}

pub(super) fn check(profiles: &[Value], compiled: &[Value], version: &str) -> Comparison {
    let mut result = Comparison::default();
    let Comparison { changes, notes } = &mut result;
    if profiles.is_empty() && compiled.is_empty() {
        notes.push("No StructureDefinitions were available for comparison.".into());
        return result;
    }
    let left = index(profiles, "original", notes);
    let right = index(compiled, "compiled", notes);
    for url in unique(left.iter().chain(&right).map(|p| text(&p["url"]))) {
        let a = left.iter().copied().find(|p| p["url"] == url);
        let b = right.iter().copied().find(|p| p["url"] == url);
        let mut add = |layer: &str, mut row: Value| {
            row["url"] = url.into();
            row["layer"] = layer.into();
            changes.push(row);
        };
        let (Some(a), Some(b)) = (a, b) else {
            let id = text(&a.or(b).unwrap()["type"]);
            add(
                "definition",
                change(
                    id,
                    "definition",
                    a.and_then(|p| p.get("name")),
                    b.and_then(|p| p.get("name")),
                ),
            );
            continue;
        };
        for row in metadata(a, b, version) {
            add("definition", row);
        }
        if !valid_rows(a) || !valid_rows(b) {
            notes.push(format!(
                "Cannot compare {url}. Both differentials need unique element IDs."
            ));
            continue;
        }
        let before = normalized(entries(a), &[], &[]);
        let after = normalized(entries(b), &[b], entries(a));
        for row in rule_changes(&before, &after) {
            add("definition", row);
        }
        let old = effective(a, profiles, version, "original", notes);
        let next = effective(b, compiled, version, "compiled", notes);
        let (Some(old), Some(next)) = (old, next) else {
            continue;
        };
        let (Ok(old_layers), Ok(new_layers)) = (lineage(a, profiles), lineage(b, compiled)) else {
            notes.push(format!(
                "Cannot compare {url}. Circular profile inheritance."
            ));
            continue;
        };
        let old_rows = list(&old["snapshot"]["element"]);
        let new_rows = list(&next["snapshot"]["element"]);
        let before = normalized(old_rows, &[], &[]);
        let after = normalized(new_rows, &new_layers, old_rows);
        let authored = old_layers
            .iter()
            .chain(&new_layers)
            .flat_map(|p| entries(p))
            .map(|e| text(&e["id"]))
            .collect::<HashSet<_>>();
        for row in rule_changes(&before, &after) {
            // Constraining a nested datatype materializes its lazy siblings.
            if row["field"] != "element" || authored.contains(text(&row["id"])) {
                add("effective", row);
            }
        }
    }
    result
}
