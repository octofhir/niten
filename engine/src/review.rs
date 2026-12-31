//! Read-only review. Revision reports compare independent workspaces, while FSH
//! reports compare a selection with its recompiled definitions and snapshots.
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

mod compare;
pub(crate) mod fsh;
pub(crate) mod source;

pub use compare::{compare, compare_workspaces};
pub use source::review;

#[cfg(test)]
mod tests;

fn list(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}

fn entries(sd: &Value) -> &[Value] {
    list(&sd["differential"]["element"])
}

fn text(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}

fn slice_name(id: &str) -> Option<&str> {
    id.rsplit('.').next()?.split_once(':').map(|(_, s)| s)
}

fn check_release(profiles: &[Value], version: &str) -> Result<(), String> {
    if !matches!(version, "4.0.1" | "5.0.0" | "6.0.0-ballot5") {
        return Err("Unsupported FHIR version. Use R4 4.0.1, R5 5.0.0 or R6 6.0.0-ballot5.".into());
    }
    for p in profiles {
        if !p["fhirVersion"].is_null() && p["fhirVersion"] != version
            || p["fhirVersion"].is_null() && version != "4.0.1"
        {
            return Err("The workspace release differs from the selected release.".into());
        }
    }
    Ok(())
}

fn lineage<'a>(p: &'a Value, profiles: &'a [Value]) -> Result<Vec<&'a Value>, String> {
    let mut chain = vec![];
    let mut seen = HashSet::new();
    let mut current = Some(p);
    while let Some(layer) = current {
        if !seen.insert(text(&layer["url"])) {
            return Err("Circular profile inheritance.".into());
        }
        chain.push(layer);
        let base = text(&layer["baseDefinition"]);
        let (url, version) = base.split_once('|').unwrap_or((base, ""));
        current = profiles
            .iter()
            .find(|q| q["url"] == url && (version.is_empty() || q["version"] == version));
    }
    chain.reverse();
    Ok(chain)
}

// Preserve declaration order and distinguish a missing field from JSON null.
fn unique<T: Copy + Eq + std::hash::Hash>(
    keys: impl Iterator<Item = T>,
) -> impl Iterator<Item = T> {
    let mut seen = HashSet::new();
    keys.filter(move |key| seen.insert(*key))
}

fn put(obj: &mut Value, key: &str, value: Option<&Value>) {
    if let Some(v) = value {
        obj[key] = v.clone();
    }
}

fn change(id: &str, field: &str, before: Option<&Value>, after: Option<&Value>) -> Value {
    let mut row = json!({"id":id,"field":field});
    put(&mut row, "before", before);
    put(&mut row, "after", after);
    row
}

fn fields(id: &str, a: &Value, b: &Value, exclude: &[&str]) -> Vec<Value> {
    let keys = [a, b]
        .into_iter()
        .filter_map(Value::as_object)
        .flat_map(|obj| obj.keys());
    unique(keys)
        .filter(|k| !exclude.contains(&k.as_str()) && a.get(k.as_str()) != b.get(k.as_str()))
        .map(|k| change(id, k, a.get(k), b.get(k)))
        .collect()
}

fn rule_changes(left: &[Value], right: &[Value]) -> Vec<Value> {
    fn index(rows: &[Value]) -> HashMap<&str, usize> {
        rows.iter()
            .enumerate()
            .map(|(i, e)| (text(&e["id"]), i))
            .collect()
    }
    let a = index(left);
    let b = index(right);
    let old = |id: &str| a.get(id).map(|i| &left[*i]);
    let new = |id: &str| b.get(id).map(|i| &right[*i]);
    let mut changes = vec![];
    // An insertion/removal gets an element row. Compare only shared siblings
    // for order changes, including reslices within an ordered slice.
    let mut groups = HashMap::<&str, Vec<&str>>::new();
    for e in left {
        let id = text(&e["id"]);
        if slice_name(id).is_none() || !b.contains_key(id) {
            continue;
        }
        let Some((group, _)) = id.rsplit_once([':', '/']) else {
            continue;
        };
        if [old(group), new(group)]
            .into_iter()
            .flatten()
            .any(|v| v["slicing"]["ordered"] == true)
        {
            groups.entry(group).or_default().push(id);
        }
    }
    let ids = unique(left.iter().chain(right).map(|e| text(&e["id"]))).collect::<Vec<_>>();
    for &group in &ids {
        if let Some(before) = groups.get(group) {
            let mut after = before.clone();
            after.sort_by_key(|id| b[*id]);
            if *before != after {
                changes.push(change(
                    group,
                    "sliceOrder",
                    Some(&json!(before)),
                    Some(&json!(after)),
                ));
            }
        }
    }
    for id in ids {
        match (old(id), new(id)) {
            (Some(l), Some(r)) => changes.extend(fields(id, l, r, &[])),
            (l, r) => changes.push(change(id, "element", l, r)),
        }
    }
    changes
}

// Compare only explicitly selected outputs. Never add reference definitions to
// the workspace or reuse their snapshots as evidence of a successful export.
pub fn reference(
    result: &mut Value,
    desired: &Value,
    reference: &Value,
    version: &str,
) -> Result<(), String> {
    if reference.is_null() {
        return Ok(());
    }
    let definitions = list(reference);
    if !(1..=100).contains(&definitions.len())
        || definitions.iter().any(|p| {
            p["resourceType"] != "StructureDefinition" || !p["differential"]["element"].is_array()
        })
    {
        return Err(
            "Choose up to 100 StructureDefinition JSON files with differential rules.".into(),
        );
    }
    let report = fsh::check(list(desired), definitions, version);
    result["compatibility"] = json!({"changes":report.changes,"notes":report.notes});
    Ok(())
}

// Generate the fallback first, so an unavailable core package still leaves
// the user a labelled draft. Reuse an original only after recompiling it.
pub fn export(mut input: Value) -> Result<Value, String> {
    let version = input["fhirVersion"].as_str().unwrap_or("4.0.1").to_owned();
    let profiles = list(&input["profiles"]);
    check_release(profiles, &version)?;
    let filename = if let [one] = profiles {
        text(&one["id"]).to_string()
    } else {
        "clinical-core".into()
    };
    let draft = crate::writer::generate(
        list(&input["context"]),
        &input["dependencies"],
        input["url"].as_str(),
    )?;
    input["files"] = json!([{"name":format!("{filename}.fsh"),"text":draft["text"]}]);
    let additional = list(&input["original"]["additional"]);
    let combined = !additional.is_empty();
    if combined {
        let extra = crate::writer::generate(additional, &Value::Null, None)?;
        if list(&extra["issues"]).is_empty() {
            let files = input["original"]["files"]
                .as_array_mut()
                .ok_or("Missing original files.")?;
            files.push(json!({"name":"niten-profiles.fsh", "text":extra["text"]}));
        } else {
            input["original"] = Value::Null;
        }
    }
    let mut result = review(&input)?;
    if result["mode"] == "original" || result["mode"] == "updated" {
        result["combined"] = combined.into();
    } else {
        result["mode"] = "generated".into();
        result["files"] = input["files"].take();
        result["issues"] = draft["issues"].clone();
    }
    reference(
        &mut result,
        &input["profiles"],
        &input["reference"],
        &version,
    )?;
    Ok(result)
}
