//! Read-only inspection and revision-checked changes to one differential.
use super::*;
use crate::snapshot;
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

fn entries(profile: &Value) -> &[Value] {
    list(&profile["differential"]["element"])
}

fn element_id<'a>(profile: &Value, value: &'a Value) -> Result<&'a str, Error> {
    let ty = text(&profile["type"]);
    let id = text(value);
    if !value.is_string()
        || id.encode_utf16().count() >= 600
        || id.split('.').count() >= 45
        || !(id == ty || id.strip_prefix(ty).is_some_and(|s| s.starts_with('.')))
    {
        return Err("Expected a qualified element ID for the selected profile.".into());
    }
    Ok(id)
}

fn inspect(w: &Value, profile: &Value, id: &str) -> Result<Value, Error> {
    let m = snapshot::model(profile, list(&w["profiles"]), id)?;
    let effective = m
        .elements
        .get(id)
        .ok_or_else(|| Error::new("not_found", "Unknown element ID."))?;
    let local = entries(profile).iter().find(|e| e["id"] == id);
    Ok(json!({
        "id":id,"inherited":m.base(id),"local":local,"effective":effective,
        "children":m.children.get(id).map(Vec::as_slice).unwrap_or_default(),
        "lineage":m.lineage,"issues":m.issues
    }))
}

fn diff(w: &Value, profile: &Value, other: Option<&Value>) -> Result<Value, Error> {
    if let Some(other) = other {
        let next = selected(other, &profile["url"])?;
        let mut after: HashMap<_, _> = entries(next)
            .iter()
            .map(|row| (text(&row["id"]), row))
            .collect();
        let mut changes = Vec::with_capacity(entries(profile).len());
        // Keep the old declaration order, then append additions in their new order.
        for before in entries(profile) {
            let id = text(&before["id"]);
            let updated = after.remove(id);
            if Some(before) != updated {
                changes.push(json!({"id":id,"before":before,"after":updated}));
            }
        }
        for added in entries(next) {
            let id = text(&added["id"]);
            if after.contains_key(id) {
                changes.push(json!({"id":id,"before":null,"after":added}));
            }
        }
        return Ok(
            json!({"comparison":"differentials","otherRevision":revision(other),"changes":changes}),
        );
    }
    let m = snapshot::model(profile, list(&w["profiles"]), "")?;
    let mut changes = vec![];
    for element in entries(profile) {
        let id = text(&element["id"]);
        let inherited = m.base(id);
        let fields = element
            .as_object()
            .into_iter()
            .flatten()
            .filter(|(k, _)| !matches!(k.as_str(), "id" | "path"))
            .map(|(key, local)| json!({"field":key,"inherited":inherited[key],"local":local}))
            .collect::<Vec<_>>();
        changes.push(json!({"id":id,"fields":fields}));
    }
    Ok(json!({"comparison":"inherited","changes":changes}))
}

fn nonblank(s: &str) -> bool {
    s.chars()
        .any(|c| c == '\u{85}' || !c.is_whitespace() && c != '\u{feff}')
}

// These string-only objects mirror the MCP schemas in src/entities/workspace/model/agentFields.json.
fn check_rule(rule: &Value, label: &str, required: &[&str]) -> Result<(), Error> {
    static VALUE_SET: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(
            r"^(?:https?://[^\s|#/?]+(?:[/?][^\s|#]*)?|urn:[A-Za-z0-9-]+:[^\s|#]+)(?:\|[^\s|#]+)?$",
        )
        .unwrap()
    });
    let obj = rule
        .as_object()
        .filter(|obj| required.iter().all(|k| obj.contains_key(*k)))
        .ok_or_else(|| format!("{label} requires {}.", required.join(", ")))?;
    for (key, item) in obj {
        let s = text(item);
        let ok = match (label == "binding", key.as_str()) {
            (true, "strength") => matches!(s, "required" | "extensible" | "preferred" | "example"),
            (true, "valueSet") => !s.contains('\u{feff}') && VALUE_SET.is_match(s),
            (true, "description") | (false, "source" | "human" | "expression") => nonblank(s),
            (false, "key") => {
                (1..=64).contains(&s.len())
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
            }
            (false, "severity") => matches!(s, "error" | "warning"),
            _ => return Err(format!("Unexpected field in {label}.").into()),
        };
        if !item.is_string() || !ok {
            return Err(format!("Invalid value for {label}.{key}.").into());
        }
    }
    Ok(())
}

fn check_changes(changes: &Value, url: &Value) -> Result<(), Error> {
    let changes = changes
        .as_object()
        .filter(|v| !v.is_empty())
        .ok_or("Provide at least one change.")?;
    for (key, value) in changes {
        if !matches!(
            key.as_str(),
            "min" | "max" | "mustSupport" | "short" | "definition" | "binding" | "constraint"
        ) {
            return Err("Unsupported edit field. See niten_describe.".into());
        }
        if value.is_null() {
            continue;
        }
        let valid = match key.as_str() {
            "binding" => {
                check_rule(value, key, &["strength", "valueSet"])?;
                continue;
            }
            "constraint" => {
                let rules = value
                    .as_array()
                    .filter(|a| !a.is_empty())
                    .ok_or("Use a nonempty constraint array or null to clear.")?;
                let mut seen = HashSet::new();
                for (i, rule) in rules.iter().enumerate() {
                    check_rule(
                        rule,
                        &format!("constraint[{i}]"),
                        &["key", "severity", "human", "expression"],
                    )?;
                    if rule.get("source").is_some_and(|v| v != url) {
                        return Err("Only local invariants can be edited.".into());
                    }
                    if !seen.insert(text(&rule["key"])) {
                        return Err("Duplicate invariant key in constraint.".into());
                    }
                }
                continue;
            }
            "min" => value
                .as_f64()
                .is_some_and(|n| n.fract() == 0.0 && (0.0..=i32::MAX as f64).contains(&n)),
            "max" => value.as_str().is_some_and(|s| {
                s == "*"
                    || s == "0"
                    || !s.is_empty() && !s.starts_with('0') && s.bytes().all(|c| c.is_ascii_digit())
            }),
            "mustSupport" => value.is_boolean(),
            _ => value.as_str().is_some_and(nonblank),
        };
        if !valid {
            return Err(format!("Invalid value for {key}.").into());
        }
    }
    Ok(())
}

fn set_rule(profile: &mut Value, id: &str, changes: &Value) -> Result<Value, Error> {
    let rows = profile["differential"]["element"]
        .as_array_mut()
        .ok_or("Expected a differential.")?;
    let index = rows.iter().position(|row| row["id"] == id);
    let mut next = index
        .map(|i| rows[i].clone())
        .unwrap_or_else(|| json!({"id":id,"path":snapshot::path(id)}));
    let obj = next
        .as_object_mut()
        .ok_or("Expected an element definition.")?;
    for (k, v) in changes.as_object().into_iter().flatten() {
        if v.is_null() {
            obj.remove(k);
        } else if k == "min" {
            obj.insert(k.clone(), json!(v.as_f64().unwrap() as u32));
        } else {
            obj.insert(k.clone(), v.clone());
        }
    }
    if obj.len() <= 2 {
        if let Some(i) = index {
            rows.remove(i);
        }
        return Ok(Value::Null);
    }
    match index {
        Some(i) => rows[i] = next.clone(),
        None => rows.push(next.clone()),
    }
    Ok(next)
}

fn edit(w: &Value, profile: &Value, args: &Value, source: &str) -> Result<Value, Error> {
    let url = text(&profile["url"]);
    if !w["dependencies"][url].is_null() {
        return Err(Error::new(
            "read_only",
            "Package profiles are read-only. Edit a local child profile.",
        ));
    }
    let apply = args
        .get("apply")
        .map_or(Some(false), Value::as_bool)
        .ok_or("apply must be a boolean.")?;
    if apply && args.get("expectedRevision").is_none() {
        return Err("An expectedRevision from preview is required to apply.".into());
    }
    if args
        .get("expectedRevision")
        .is_some_and(|expected| expected != source)
    {
        return Err(Error::new(
            "revision_conflict",
            "The source workspace has changed. Preview again.",
        ));
    }
    check_changes(&args["changes"], &profile["url"])?;
    let id = element_id(profile, &args["id"])?;
    let before = inspect(w, profile, id)?["local"].take();
    let mut next = w.clone();
    let profiles = next["profiles"]
        .as_array_mut()
        .ok_or("Expected workspace profiles.")?;
    let target = profiles
        .iter_mut()
        .find(|p| p["url"] == url)
        .ok_or_else(|| Error::new("not_found", "Profile URL not found."))?;
    let after = set_rule(target, id, &args["changes"])?;
    let changed = before != after;
    let mut issues = vec![];
    let mut dropped = vec![];
    // Inheritance follows baseDefinition (including its optional version).
    // A parent edit may invalidate a child even when the edited profile is valid.
    for i in 0..profiles.len() {
        let p = &profiles[i];
        if !w["dependencies"][text(&p["url"])].is_null()
            || !snapshot::lineage(p, profiles)?
                .iter()
                .any(|q| q["url"] == url)
        {
            continue;
        }
        for mut issue in snapshot::model(p, profiles, "")?.issues {
            issue["url"] = p["url"].clone();
            issues.push(issue);
        }
        if changed && !p["snapshot"].is_null() {
            dropped.push(p["url"].clone());
            profiles[i].as_object_mut().unwrap().remove("snapshot");
        }
    }
    if apply && !issues.is_empty() {
        return Err(Error::new(
            "invalid_edit",
            "Resolve the profile issues shown by preview before applying.",
        ));
    }
    let mut result = json!({"id":id,"before":before,"after":after,"changed":changed,"issues":issues,
        "droppedSnapshots":dropped,"applied":apply,"nextRevision":if changed {revision(&next)}else{source.to_owned()}});
    if apply {
        result["workspace"] = if changed { next } else { w.clone() }
    }
    Ok(result)
}

pub(super) fn run(command: &str, args: &Value, sd: &Value, source: &str) -> Result<Value, Error> {
    let w = &args["workspace"];
    match command {
        "inspect" => inspect(
            w,
            sd,
            element_id(sd, args.get("id").unwrap_or(&sd["type"]))?,
        ),
        "diff" => diff(w, sd, args.get("other")),
        "edit" => edit(w, sd, args, source),
        _ => Err("Unknown command.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request() -> Value {
        let patient = json!({
            "url":"https://test/base","type":"Patient","version":"1.0",
            "baseDefinition":"http://hl7.org/fhir/StructureDefinition/Patient",
            "differential":{"element":[{"id":"Patient.name","path":"Patient.name","min":1}]}
        });
        let child = json!({
            "url":"https://test/child","type":"Patient","baseDefinition":"https://test/base|1.0",
            "differential":{"element":[]},"snapshot":{"element":[]}
        });
        json!({"workspace":{"niten":1,"profiles":[patient,child],"samples":{"https://test/child":[{"resourceType":"Patient"}]}},"url":"https://test/child","id":"Patient.name"})
    }
    fn call(command: &str, args: &Value) -> Result<Value, Error> {
        let w = &args["workspace"];
        run(command, args, selected(w, &args["url"])?, &revision(w))
    }
    fn checked(command: &str, args: &Value) -> Value {
        call(command, args).unwrap_or_else(|_| panic!("{command} failed"))
    }

    #[test]
    fn inspection_expands_existing_paths_without_inventing_unknown_fields() {
        let mut args = request();
        let r = checked("inspect", &args);
        assert_eq!(
            r["lineage"],
            json!(["https://test/base", "https://test/child"])
        );
        assert_eq!(r["inherited"]["min"], 1);
        assert!(r["effective"].get("constraint").is_none());
        assert!(
            list(&r["children"])
                .iter()
                .any(|id| id == "Patient.name.family")
        );
        args["id"] = json!("Patient.name.family");
        assert_eq!(
            checked("inspect", &args)["effective"]["type"][0]["code"],
            "string"
        );
        for (id, expected) in [
            ("Patient.name.fake", "not_found"),
            ("Patient.unknown", "not_found"),
            ("Observation.name", "invalid_input"),
            ("name", "invalid_input"),
        ] {
            args["id"] = json!(id);
            assert_eq!(call("inspect", &args).unwrap_err().code, expected, "{id}");
        }
    }

    #[test]
    fn preview_apply_and_diff_agree_and_parent_edits_expire_child_snapshots() {
        let mut args = request();
        args["url"] = json!("https://test/base");
        args["changes"] = json!({"mustSupport":true});
        let preview = checked("edit", &args);
        assert_eq!(preview["droppedSnapshots"], json!(["https://test/child"]));
        assert!(preview.get("workspace").is_none());
        args["apply"] = json!(true);
        assert_eq!(call("edit", &args).unwrap_err().code, "invalid_input");
        args["expectedRevision"] = json!("stale");
        assert_eq!(call("edit", &args).unwrap_err().code, "revision_conflict");
        args["expectedRevision"] = json!(revision(&args["workspace"]));
        let applied = checked("edit", &args);
        assert!(
            applied["workspace"]["profiles"][1]
                .get("snapshot")
                .is_none()
        );
        assert_eq!(applied["nextRevision"], preview["nextRevision"]);
        assert_eq!(
            applied["workspace"]["samples"],
            args["workspace"]["samples"]
        );
        assert_eq!(
            checked("diff", &args)["changes"][0]["fields"][0],
            json!({"field":"min","inherited":0,"local":1})
        );
        args["other"] = applied["workspace"].clone();
        let diff = checked("diff", &args);
        assert_eq!(diff["changes"][0]["after"], preview["after"]);
        assert_eq!(diff["otherRevision"], preview["nextRevision"]);
        args["changes"] = json!({"min":1});
        let noop = checked("edit", &args);
        assert_eq!(noop["changed"], false);
        assert_eq!(noop["workspace"], args["workspace"]);
    }

    #[test]
    fn inherited_conflicts_and_pinned_definitions_block_apply() {
        let mut args = request();
        args["changes"] = json!({"min":0});
        assert_eq!(
            checked("edit", &args)["issues"][0]["message"],
            "Cannot loosen inherited cardinality."
        );
        args["apply"] = json!(true);
        args["expectedRevision"] = json!(revision(&args["workspace"]));
        assert_eq!(call("edit", &args).unwrap_err().code, "invalid_edit");
        args["workspace"]["dependencies"]["https://test/base"] =
            json!({"name":"test","version":"1.0","core":false});
        args["url"] = json!("https://test/base");
        args["apply"] = json!(false);
        args["expectedRevision"] = json!(revision(&args["workspace"]));
        assert_eq!(call("edit", &args).unwrap_err().code, "read_only");
    }

    #[test]
    fn changes_are_nullable_and_nested_objects_are_strict() {
        let url = json!("https://test/child");
        let binding = json!({"strength":"required","valueSet":"urn:oid:1.2.3|1.0"});
        let invariant = json!({"key":"test-1","expression":"exists()","human":"Required","severity":"error","source":url});
        assert!(check_changes(&json!({"constraint":[invariant],"binding":binding}), &url).is_ok());
        assert!(
            check_changes(
                &json!({"binding":null,"constraint":null,"short":null}),
                &url
            )
            .is_ok()
        );
        for bad in [
            json!({}),
            json!({"id":null}),
            json!({"min":2147483648_i64}),
            json!({"max":"02"}),
            json!({"definition":"  "}),
            json!({"mustSupport":1}),
            json!({"constraint":[]}),
            json!({"constraint":[invariant,invariant]}),
            json!({"binding":{"strength":"preferred","valueSet":"https://vs|a|b"}}),
        ] {
            assert_eq!(
                check_changes(&bad, &url).unwrap_err().code,
                "invalid_input",
                "{bad}"
            )
        }
        let mut foreign = invariant;
        foreign["source"] = json!("https://test/other");
        assert!(check_changes(&json!({"constraint":[foreign]}), &url).is_err());
    }
}
