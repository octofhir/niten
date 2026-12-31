use super::*;
use crate::revision::revision as version_hash;
use crate::{desktop::project_worker, snapshot};
use std::collections::VecDeque;
use std::time::Instant;

fn defaults(kind: &str) -> Vec<Value> {
    let empty = json!({"resourceType":kind});
    let example = match kind {
        "Patient" => json!({
            "resourceType":"Patient","identifier":[{"system":"https://example.org/mrn","value":"P001"}],
            "name":[{"family":"Chen","given":["Alex"]}],"birthDate":"1990-05-14","gender":"female"
        }),
        "Observation" => json!({
            "resourceType":"Observation","status":"final","code":{"text":"Heart rate"},
            "subject":{"reference":"Patient/p1"},"effectiveDateTime":"2025-01-01"
        }),
        _ => empty.clone(),
    };
    vec![example, empty]
}

struct Side<'a> {
    workspace: &'a Value,
    profiles: &'a [Value],
    chain: Vec<&'a Value>,
    summary: Value,
    examples: Vec<Value>,
}

impl<'a> Side<'a> {
    fn new(workspace: &'a Value, profiles: &'a [Value], url: &str) -> Result<Self, String> {
        let mut side = Self {
            workspace,
            profiles,
            chain: vec![],
            summary: Value::Null,
            examples: vec![],
        };
        let Some(profile) = profiles.iter().find(|p| p["url"] == url) else {
            return Ok(side);
        };
        side.chain = lineage(profile, profiles)?;
        let mut issues = vec![];
        let mut sources = vec![];
        for p in &side.chain {
            let pin = workspace["dependencies"].get(text(&p["url"]));
            if pin.is_none() {
                for mut issue in snapshot::issues(p, profiles) {
                    issue["profile"] = p["name"].clone();
                    issues.push(issue);
                }
            }
            let mut source = json!({"name":p["name"], "url":p["url"]});
            put(&mut source, "version", p.get("version"));
            put(&mut source, "pin", pin);
            sources.push(source);
        }
        let saved = &workspace["samples"][url];
        let generated = saved.is_null() && profile["type"] != "Extension";
        side.examples = if generated {
            defaults(text(&profile["type"]))
        } else {
            list(saved).to_vec()
        };
        side.summary = json!({
            "name":profile["name"],"type":profile["type"],"sampleCount":side.examples.len(),
            "generated":generated,"issues":issues,"lineage":sources
        });
        put(&mut side.summary, "version", profile.get("version"));
        Ok(side)
    }

    fn validate(
        &self,
        inputs: &[Sample],
        version: &str,
        deadline: Instant,
    ) -> Result<Vec<Value>, String> {
        let Some(profile) = self.chain.last() else {
            return Ok(vec![]);
        };
        let profiles = self
            .profiles
            .iter()
            .filter(|p| self.workspace["dependencies"][text(&p["url"])]["core"] != true)
            .map(|p| {
                let mut sd = p.clone();
                sd["fhirVersion"] = version.into();
                sd
            })
            .collect::<Vec<_>>();
        let terms = list(&self.workspace["terminology"])
            .iter()
            .filter(|r| r["resourceType"] != "ConceptMap")
            .collect::<Vec<_>>();
        let mut rows = vec![];
        for chunk in inputs.chunks(50) {
            let examples = chunk.iter().map(|row| row.value).collect::<Vec<_>>();
            let result = project_worker(
                "engine",
                &json!({
                    "url":profile["url"],"profiles":profiles,"terminology":terms,"examples":examples
                }),
                deadline,
            )?;
            if result.get("error").is_some() {
                return Err("Project validation failed. Use validate for details.".into());
            }
            let results = list(&result["results"]);
            let base = list(&result["baseValidity"]);
            if !result["schema"].is_object()
                || results.len() != chunk.len()
                || base.len() != chunk.len()
            {
                return Err("Incomplete response from the local engine.".into());
            }
            for (r, valid) in results.iter().zip(base) {
                rows.push(verdict(r, valid)?);
            }
        }
        Ok(rows)
    }
}

// Match occurrences by the complete example, regardless of key order. A
// modified resource with the same ID still needs two independent validations.
struct Sample<'a> {
    value: &'a Value,
    before: Option<usize>,
    after: Option<usize>,
}

fn corpus<'a>(left: &'a [Value], right: &'a [Value], source: &str) -> Vec<Sample<'a>> {
    let mut rows = vec![];
    let mut available = HashMap::<_, VecDeque<usize>>::new();
    if source != "after" {
        for (i, value) in left.iter().enumerate() {
            available
                .entry(version_hash(value))
                .or_default()
                .push_back(i);
            rows.push(Sample {
                value,
                before: Some(i),
                after: None,
            });
        }
    }
    if source != "before" {
        for (i, value) in right.iter().enumerate() {
            if let Some(j) = available
                .get_mut(&version_hash(value))
                .and_then(VecDeque::pop_front)
            {
                rows[j].after = Some(i);
            } else {
                rows.push(Sample {
                    value,
                    before: None,
                    after: Some(i),
                });
            }
        }
    }
    rows
}

fn verdict(result: &Value, base: &Value) -> Result<Value, String> {
    if !result["valid"].is_boolean() || !result["errors"].is_array() {
        return Err("Invalid example verdict.".into());
    }
    let status = if result["incomplete"] == true {
        "incomplete"
    } else if result["valid"] == false || !list(&result["errors"]).is_empty() {
        "failed"
    } else if !list(&result["warnings"]).is_empty() {
        "warnings"
    } else {
        "passed"
    };
    let mut diagnostics = vec![];
    for (field, severity) in [("errors", "error"), ("warnings", "warning")] {
        for item in list(&result[field]) {
            let mut d = json!({"severity":severity});
            put(&mut d, "code", item.get("type"));
            put(&mut d, "key", item.get("constraint-key"));
            put(&mut d, "message", item.get("message"));
            if let Some(path) = item["path"].as_array() {
                d["path"] = path
                    .iter()
                    .map(|x| {
                        x.as_str()
                            .map(str::to_owned)
                            .unwrap_or_else(|| x.to_string())
                    })
                    .collect::<Vec<_>>()
                    .join(".")
                    .into();
            }
            diagnostics.push(d);
        }
    }
    // Validator traversal order can change. Keep a multiset of diagnostics.
    diagnostics.sort_by_cached_key(Value::to_string);
    Ok(json!({"status":status,"baseValid":base,"diagnostics":diagnostics}))
}

fn mark_changes(before: &mut Value, after: &mut Value) {
    let mut available = HashMap::<_, Vec<&mut Value>>::new();
    for d in before["diagnostics"].as_array_mut().unwrap() {
        available.entry(d.to_string()).or_default().push(d);
    }
    for d in after["diagnostics"].as_array_mut().unwrap() {
        if available
            .get_mut(&d.to_string())
            .and_then(Vec::pop)
            .is_none()
        {
            d["delta"] = "added".into();
        }
    }
    for d in available.into_values().flatten() {
        d["delta"] = "removed".into();
    }
}

fn outcome(a: &Value, b: &Value, blocked: bool) -> &'static str {
    if a.is_null() || b.is_null() {
        return "unavailable";
    }
    if blocked || a["status"] == "incomplete" || b["status"] == "incomplete" {
        return "incomplete";
    }
    match (a["status"] == "failed", b["status"] == "failed") {
        (false, true) => "regression",
        (true, false) => "fixed",
        _ if a != b => "changed",
        (true, true) => "still-failing",
        _ => "unchanged",
    }
}

fn impact(left: &Side, right: &Side, version: &str, from: &str, deadline: Instant) -> Value {
    let samples = corpus(&left.examples, &right.examples, from);
    let mut result = json!({"examplesFrom":from});
    // A failed validation worker should not discard the semantic comparison.
    let mut check = |side: &Side, key: &str| {
        side.validate(&samples, version, deadline)
            .unwrap_or_else(|error| {
                result[key] = error.into();
                vec![]
            })
            .into_iter()
    };
    let mut a = check(left, "beforeError");
    let mut b = check(right, "afterError");
    let blocked = [left, right]
        .iter()
        .any(|s| !list(&s.summary["issues"]).is_empty());
    let mut counts = json!({"regression":0,"fixed":0,"changed":0,"still-failing":0,"unchanged":0,"incomplete":0,"unavailable":0});
    let mut examples = vec![];
    for sample in samples {
        let mut before = a.next().unwrap_or_default();
        let mut after = b.next().unwrap_or_default();
        let label = outcome(&before, &after, blocked);
        if !matches!(label, "incomplete" | "unavailable") {
            mark_changes(&mut before, &mut after);
        }
        counts[label] = (counts[label].as_u64().unwrap() + 1).into();
        let mut row = json!({"before":before,"after":after,"change":label});
        if let Some(i) = sample.before {
            row["beforeIndex"] = i.into()
        }
        if let Some(i) = sample.after {
            row["afterIndex"] = i.into()
        }
        examples.push(row);
    }
    result["counts"] = counts;
    result["examples"] = Value::Array(examples);
    result
}

fn declarations(left: &Side, right: &Side) -> Vec<Value> {
    let mut changes = vec![];
    for url in unique(
        left.chain
            .iter()
            .chain(&right.chain)
            .map(|p| text(&p["url"])),
    ) {
        let a = left.chain.iter().copied().find(|p| p["url"] == url);
        let b = right.chain.iter().copied().find(|p| p["url"] == url);
        let p = b.or(a).unwrap();
        let id = text(&p["type"]);
        let start = changes.len();
        let old = left.workspace["dependencies"].get(url);
        let new = right.workspace["dependencies"].get(url);
        if old != new {
            changes.push(change(id, "package", old, new))
        }
        if a.is_none() || b.is_none() {
            changes.push(change(
                id,
                "definition",
                a.and_then(|p| p.get("name")),
                b.and_then(|p| p.get("name")),
            ));
        }
        let empty = json!({"type":id});
        let a = a.unwrap_or(&empty);
        let b = b.unwrap_or(&empty);
        changes.extend(fields(
            id,
            a,
            b,
            &["differential", "snapshot", "type", "url", "baseDefinition"],
        ));
        for k in ["baseDefinition", "type"] {
            if a.get(k) != b.get(k) {
                changes.push(change(id, k, a.get(k), b.get(k)));
            }
        }
        changes.extend(rule_changes(entries(a), entries(b)));
        for row in &mut changes[start..] {
            row["profile"] = p["name"].clone();
            row["url"] = url.into();
        }
    }
    changes
}

fn terminology(left: &Value, right: &Value) -> Vec<Value> {
    fn key(t: &Value) -> (&str, &str) {
        (text(&t["resourceType"]), text(&t["url"]))
    }
    let a = list(&left["terminology"]);
    let b = list(&right["terminology"]);
    let old: HashMap<_, _> = a.iter().map(|t| (key(t), t)).collect();
    let new: HashMap<_, _> = b.iter().map(|t| (key(t), t)).collect();
    unique(a.iter().chain(b).map(key))
        .filter_map(|k| {
            let (a, b) = (old.get(&k), new.get(&k));
            if a == b {
                return None;
            }
            let status = if a.is_none() {
                "added"
            } else if b.is_none() {
                "removed"
            } else {
                "changed"
            };
            let mut row = json!({"resourceType":k.0,"url":k.1,"status":status});
            put(&mut row, "before", a.and_then(|p| p.get("version")));
            put(&mut row, "after", b.and_then(|p| p.get("version")));
            Some(row)
        })
        .collect()
}

pub fn compare_workspaces(args: &Value, version: &str, deadline: Instant) -> Result<Value, String> {
    report(
        &args["workspace"],
        &args["other"],
        text(&args["url"]),
        version,
        &args["examplesFrom"],
        deadline,
    )
}

fn report(
    before: &Value,
    after: &Value,
    url: &str,
    version: &str,
    selection: &Value,
    deadline: Instant,
) -> Result<Value, String> {
    let from = selection.as_str().unwrap_or("both");
    if !matches!(from, "before" | "after" | "both") {
        return Err("Choose before, after or both example sets.".into());
    }
    let ordered = |w: &Value| {
        let profiles = list(&w["profiles"]);
        profiles
            .iter()
            .map(|p| snapshot::ordered(p, profiles))
            .collect::<Vec<_>>()
    };
    let before_profiles = ordered(before);
    let after_profiles = ordered(after);
    let left = Side::new(before, &before_profiles, url)?;
    let right = Side::new(after, &after_profiles, url)?;
    if !left.chain.is_empty()
        && !right.chain.is_empty()
        && left.summary["type"] != right.summary["type"]
    {
        return Err(
            "This canonical URL changed resource type. Compare profiles of the same type.".into(),
        );
    }
    let semantic = project_worker(
        "diff",
        &json!({
            "fhirVersion":version,"url":url,"before":left.profiles,"after":right.profiles
        }),
        deadline,
    )?;
    if let Some(error) = semantic["error"].as_str() {
        return Err(error.into());
    }
    if !semantic["changes"].is_array() || !semantic["notes"].is_array() {
        return Err("Invalid FHIR Diff response.".into());
    }
    Ok(json!({
        "url":url,"fhirVersion":version,
        "revision":version_hash(left.workspace),"otherRevision":version_hash(right.workspace),
        "before":left.summary,"after":right.summary,"semantic":semantic,
        "declarations":declarations(&left,&right),"terminology":terminology(left.workspace,right.workspace),
        "impact":impact(&left,&right,version,from,deadline)
    }))
}

pub fn compare(input: &Value) -> Result<Value, String> {
    let version = input.get("fhirVersion").map_or("4.0.1", text);
    let mut profiles = vec![];
    let mut urls = HashSet::new();
    for side in ["after", "before"] {
        let workspace = &input[side]["workspace"];
        let values = list(&workspace["profiles"]);
        if values.is_empty() {
            return Err("Expected a workspace with profiles.".into());
        }
        check_release(values, version)?;
        let mut seen = HashSet::new();
        for p in values {
            let url = text(&p["url"]);
            if url.is_empty() || !seen.insert(url) || !p["differential"]["element"].is_array() {
                return Err("Expected a unique profile URL and differential.".into());
            }
            if urls.insert(url) {
                profiles.push(json!({"url":url,"type":p["type"],"name":p["name"]}));
            }
        }
        if let Some(samples) = workspace["samples"].as_object() {
            for examples in samples.values() {
                if !examples.is_array()
                    || list(examples).len() > 50
                    || !list(examples).iter().all(Value::is_object)
                {
                    return Err("Expected up to 50 example objects per profile.".into());
                }
            }
        }
    }
    let url = input["preferred"]
        .as_str()
        .filter(|u| urls.contains(u))
        .unwrap_or_else(|| text(&profiles[0]["url"]));
    // Preserve the selector on failure so a different profile can be inspected.
    Ok(
        match report(
            &input["before"]["workspace"],
            &input["after"]["workspace"],
            url,
            version,
            &input["examplesFrom"],
            Instant::now() + crate::desktop::PROJECT_TIMEOUT,
        ) {
            Ok(mut report) => {
                report["from"] = input["before"]["revision"].clone();
                report["to"] = input["after"]["revision"].clone();
                json!({"profiles":profiles,"report":report})
            }
            Err(problem) => json!({"profiles":profiles,"problem":problem}),
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_sample_identity_includes_every_occurrence_and_ignores_object_order() {
        let sample = json!({"resourceType":"Patient","id":"private"});
        let left = [sample.clone(), sample];
        let right = [
            json!({"id":"private","resourceType":"Patient","active":true}),
            json!({"id":"private","resourceType":"Patient"}),
        ];
        let rows = corpus(&left, &right, "both");
        let positions = rows.iter().map(|r| (r.before, r.after)).collect::<Vec<_>>();
        assert_eq!(
            positions,
            [(Some(0), Some(1)), (Some(1), None), (None, Some(0))]
        );
        assert_eq!(corpus(&left, &right, "before").len(), 2);
        assert!(corpus(&left, &[], "after").is_empty());
    }

    #[test]
    fn repeated_findings_are_counted_and_incomplete_checks_are_never_regressions() {
        let x = json!({"type":"FS1000","path":["Patient","name"],"message":"Name required"});
        let y = json!({"type":"FS2000","path":["Patient","identifier"]});
        let failed = |errors: Value| {
            verdict(&json!({"valid":false,"errors":errors}), &Value::Bool(true)).unwrap()
        };
        let mut a = failed(json!([x, y, x]));
        let mut b = failed(json!([y, x]));
        assert_eq!(
            outcome(&a, &failed(json!([y, x, x])), false),
            "still-failing"
        );
        assert_eq!(outcome(&a, &b, false), "changed");
        let pass = verdict(&json!({"valid":true,"errors":[]}), &Value::Bool(true)).unwrap();
        assert_eq!(outcome(&a, &pass, false), "fixed");
        assert_eq!(outcome(&pass, &b, false), "regression");
        assert_eq!(outcome(&pass, &b, true), "incomplete");
        assert_eq!(
            outcome(&pass, &json!({"status":"incomplete"}), false),
            "incomplete"
        );
        assert_eq!(outcome(&Value::Null, &b, false), "unavailable");
        mark_changes(&mut a, &mut b);
        let removed = list(&a["diagnostics"])
            .iter()
            .filter(|d| d["delta"] == "removed")
            .collect::<Vec<_>>();
        assert_eq!(removed.len(), 1);
        assert_eq!(removed[0]["path"], "Patient.name");
        assert!(
            list(&b["diagnostics"])
                .iter()
                .all(|d| d.get("delta").is_none())
        );
    }
}
