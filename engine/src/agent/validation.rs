//! Agent validation shares the desktop engine's JSON protocol. Construct requests
//! from an allowlist so browser settings, unrelated examples and remote terminology
//! servers never enter an offline validation worker.
use super::*;
use std::time::{Duration, Instant};

const PROFILE_EXAMPLES: usize = 50;

fn remaining(deadline: Instant) -> Result<Duration, Error> {
    let left = deadline.saturating_duration_since(Instant::now());
    if left < Duration::from_millis(1) {
        return Err(Error::new(
            "project_timeout",
            "Project validation timed out.",
        ));
    }
    Ok(left.min(WORKER_TIMEOUT))
}

fn terminology(w: &Value) -> Vec<&Value> {
    list(&w["terminology"])
        .iter()
        .filter(|t| t["resourceType"] != "ConceptMap")
        .collect()
}

fn engine_request(w: &Value, url: &str, samples: &[Value], version: &str) -> Result<Value, Error> {
    let profiles = list(&w["profiles"]);
    if profiles
        .iter()
        .any(|p| p["fhirVersion"].as_str().unwrap_or("4.0.1") != version)
    {
        return Err("Profiles from different FHIR releases cannot share a workspace. Create a workspace for the other release.".into());
    }
    let active: Vec<_> = profiles
        .iter()
        .filter(|p| w["dependencies"][text(&p["url"])]["core"] != true)
        .map(|p| {
            let mut sd = crate::snapshot::ordered(p, profiles);
            if sd["fhirVersion"].is_null() {
                sd["fhirVersion"] = json!(version);
            }
            sd
        })
        .collect();
    Ok(json!({"profiles":active,"url":url,"examples":samples,"terminology":terminology(w)}))
}

fn examples(samples: Option<&Value>) -> Result<&[Value], Error> {
    match samples {
        None => Ok(&[]),
        Some(Value::Array(xs))
            if xs.len() <= PROFILE_EXAMPLES && xs.iter().all(Value::is_object) =>
        {
            Ok(xs)
        }
        _ => Err("Expected up to 50 example objects.".into()),
    }
}

fn response(request: &Value, mut data: Value, project: bool) -> Result<Value, Error> {
    if !data["error"].is_null() {
        let message = if project {
            "Project validation failed. Use validate for details."
        } else {
            data["error"].as_str().unwrap_or("Validation failed.")
        };
        return Err(Error::new("engine_error", message));
    }
    if request["expand"] == true {
        let complete = data["total"].as_u64().is_some_and(|n| {
            n <= 9_007_199_254_740_991
                && data["members"]
                    .as_array()
                    .is_some_and(|members| members.len() == n.min(500) as usize)
        });
        if !complete {
            return Err(Error::new(
                "engine_failed",
                "Incomplete local expansion. Rebuild the engine.",
            ));
        }
        let members = data["members"].take();
        return Ok(json!({"total":data["total"],"members":members}));
    }
    let count = list(&request["examples"]).len();
    if !data["schema"].is_object()
        || ["results", "baseValidity"]
            .iter()
            .any(|key| data[*key].as_array().is_none_or(|xs| xs.len() != count))
    {
        return Err(Error::new(
            "engine_failed",
            "Incomplete response from the local engine.",
        ));
    }
    // Required fields may arrive in hash-map order from separate workers.
    // Keep CLI and MCP output reproducible without reordering the examples.
    if !project {
        for row in data["results"].as_array_mut().unwrap() {
            for key in ["errors", "warnings"] {
                if let Some(issues) = row.get_mut(key).and_then(Value::as_array_mut) {
                    issues
                        .sort_by_cached_key(|issue| (issue["path"].to_string(), issue.to_string()));
                }
            }
        }
    }
    Ok(data)
}

fn invoke(request: &Value, deadline: Instant, project: bool) -> Result<Value, Error> {
    let timeout = remaining(deadline)?;
    let data = crate::desktop::bounded_worker("engine", request, timeout, 12 * 1024 * 1024)
        .map_err(|error| {
            if error.contains("timed out") || error.contains("timeout") {
                Error::new("engine_timeout", "The validation worker timed out.")
            } else {
                Error::new(
                    "engine_failed",
                    "The local engine failed or exceeded its limits.",
                )
            }
        })?;
    response(request, data, project)
}

#[derive(Default, serde::Serialize)]
struct Counts {
    examples: usize,
    passed: usize,
    failed: usize,
    incomplete: usize,
    unchecked: usize,
    errors: usize,
    warnings: usize,
    issues: usize,
}

impl Counts {
    fn status(&self) -> &'static str {
        if self.errors > 0 || self.failed > 0 {
            "errors"
        } else if self.incomplete > 0 {
            "incomplete"
        } else if self.unchecked > 0 {
            "unchecked"
        } else if self.examples == 0 {
            "dependency"
        } else if self.warnings > 0 {
            "warnings"
        } else {
            "passed"
        }
    }

    fn add(&mut self, other: &Self) {
        self.examples += other.examples;
        self.passed += other.passed;
        self.failed += other.failed;
        self.incomplete += other.incomplete;
        self.unchecked += other.unchecked;
        self.errors += other.errors;
        self.warnings += other.warnings;
        self.issues += other.issues;
    }

    // Never return the worker's diagnostics, resource paths, or actual values
    // from check-project. Only validate returns the detailed engine response.
    fn record(&mut self, index: usize, row: &Value) -> Result<Value, Error> {
        let invalid = || Error::new("engine_failed", "Invalid validation result.");
        let valid = row["valid"].as_bool().ok_or_else(invalid)?;
        let errors = row["errors"].as_array().ok_or_else(invalid)?.len();
        let warnings = match row.get("warnings") {
            None => 0,
            Some(v) => v.as_array().ok_or_else(invalid)?.len(),
        };
        let incomplete = match row.get("incomplete") {
            None => false,
            Some(v) => v.as_bool().ok_or_else(invalid)?,
        };
        let failed = !valid || errors > 0;
        let sample = Counts {
            examples: 1,
            passed: usize::from(!failed && !incomplete),
            failed: usize::from(failed),
            incomplete: usize::from(incomplete),
            errors,
            warnings,
            ..Default::default()
        };
        self.add(&sample);
        Ok(
            json!({"index":index,"status":sample.status(),"errors":errors,"warnings":warnings,"incomplete":incomplete}),
        )
    }
}

fn check_project(w: &Value, version: &str, deadline: Instant) -> Result<Value, Error> {
    let profiles = list(&w["profiles"]);
    if profiles.len() > PROFILE_LIMIT {
        return Err(Error::new(
            "project_limit",
            "Too many project profiles. See describe.",
        ));
    }
    let mut count = 0;
    for (url, group) in w["samples"].as_object().into_iter().flatten() {
        let xs = examples(Some(group))?;
        if !xs.is_empty() && !profiles.iter().any(|p| p["url"] == *url) {
            return Err("Examples refer to a missing profile.".into());
        }
        count += xs.len();
    }
    if count > EXAMPLE_LIMIT {
        return Err(Error::new(
            "project_limit",
            "Too many project examples. See describe.",
        ));
    }
    remaining(deadline)?;
    let mut request = if count == 0 {
        Value::Null
    } else {
        engine_request(w, "", &[], version)?
    };
    let mut totals = Counts::default();
    let mut reports = Vec::with_capacity(profiles.len());
    for p in profiles {
        remaining(deadline)?;
        let url = text(&p["url"]);
        let samples = list(&w["samples"][url]);
        let dependency = w["dependencies"].get(url).is_some();
        let issues = if dependency {
            0
        } else {
            crate::snapshot::issues(p, profiles).len()
        };
        let mut counts = Counts {
            unchecked: usize::from(samples.is_empty() && !dependency),
            errors: issues,
            issues,
            ..Default::default()
        };
        let mut results = Vec::with_capacity(samples.len());
        if !samples.is_empty() {
            request["url"] = json!(url);
            request["examples"] = Value::Array(samples.to_vec());
            let data = invoke(&request, deadline, true)?;
            for (i, row) in list(&data["results"]).iter().enumerate() {
                results.push(counts.record(i, row)?);
            }
        }
        totals.add(&counts);
        let mut report = json!(counts);
        report["name"] = p["name"].clone();
        report["url"] = p["url"].clone();
        report["status"] = json!(counts.status());
        report["results"] = Value::Array(results);
        if let Value::Object(meta) = package_info(w, p) {
            report.as_object_mut().unwrap().extend(meta);
        }
        reports.push(report);
    }
    remaining(deadline)?;
    let status = totals.status();
    let mut totals = json!(totals);
    totals["profiles"] = json!(reports.len());
    Ok(
        json!({"ok":matches!(status,"passed"|"warnings"),"status":status,"totals":totals,"profiles":reports}),
    )
}

pub(super) fn run(
    command: &str,
    args: &Value,
    version: &str,
    deadline: Instant,
) -> Result<Value, Error> {
    let w = &args["workspace"];
    let url = text(&args["url"]);
    match command {
        "check-project" => check_project(w, version, deadline),
        "expand" => {
            if url.trim().is_empty() {
                return Err("Specify a ValueSet canonical URL.".into());
            }
            let request = json!({"expand":true,"fhirVersion":version,"url":url,"profiles":[],"examples":[],"terminology":terminology(w)});
            invoke(&request, deadline, false)
        }
        "validate" => {
            if !list(&w["profiles"]).iter().any(|p| p["url"] == url) {
                return Err(Error::new("not_found", "Profile URL not found."));
            }
            let samples = examples(args.get("examples").or_else(|| w["samples"].get(url)))?;
            remaining(deadline)?;
            let request = engine_request(w, url, samples, version)?;
            invoke(&request, deadline, false)
        }
        _ => Err(Error::new(
            "unknown_command",
            "Unknown command. Use describe.",
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_rejects_excess_or_unassigned_samples_before_launching_workers() {
        let deadline = Instant::now() + PROJECT_TIMEOUT;
        let many = json!({"profiles":vec![json!({});51],"samples":{}});
        assert_eq!(
            check_project(&many, "4.0.1", deadline).unwrap_err().code,
            "project_limit"
        );
        let mut w = json!({"profiles":[],"samples":{}});
        for i in 0..6 {
            let url = format!("https://example.test/Patient{i}");
            w["profiles"]
                .as_array_mut()
                .unwrap()
                .push(json!({"url":url}));
            w["samples"][url] = json!(vec![json!({}); 50]);
        }
        assert_eq!(
            check_project(&w, "4.0.1", deadline).unwrap_err().code,
            "project_limit"
        );
        w["samples"] = json!({"missing":[{}]});
        assert_eq!(
            check_project(&w, "4.0.1", deadline).unwrap_err().code,
            "invalid_input"
        );
        w["samples"] = json!({"https://example.test/Patient0":[{}]});
        assert_eq!(
            check_project(&w, "4.0.1", Instant::now()).unwrap_err().code,
            "project_timeout"
        );
        assert!(examples(Some(&json!(vec![json!({}); 51]))).is_err());
        assert!(examples(Some(&json!([null]))).is_err());
        assert!(examples(Some(&json!(vec![json!({}); 50]))).is_ok());
        assert_eq!(remaining(deadline).ok(), Some(WORKER_TIMEOUT));
    }

    #[test]
    fn summaries_count_overlapping_failures_and_strip_diagnostics() {
        let mut counts = Counts::default();
        assert_eq!(counts.status(), "dependency");
        for (i, (row, status)) in [
            (json!({"valid":true,"errors":[]}), "passed"),
            (
                json!({"valid":true,"errors":[],"warnings":["private warning"]}),
                "warnings",
            ),
            (
                json!({"valid":true,"errors":[],"incomplete":true}),
                "incomplete",
            ),
            (
                json!({"valid":false,"errors":[],"incomplete":true}),
                "errors",
            ),
            (json!({"valid":true,"errors":["private value"]}), "errors"),
        ]
        .iter()
        .enumerate()
        {
            let result = counts.record(i, row).unwrap();
            assert_eq!(result["index"], i);
            assert_eq!(result["status"], *status);
            assert!(!result.to_string().contains("private"));
        }
        assert_eq!(
            json!(counts),
            json!({"examples":5,"passed":2,"failed":2,"incomplete":2,"unchecked":0,"errors":1,"warnings":1,"issues":0})
        );
        assert_eq!(counts.status(), "errors");
        for invalid in [
            json!({"errors":[]}),
            json!({"valid":true,"errors":[],"warnings":0}),
            json!({"valid":true,"errors":[],"incomplete":"yes"}),
        ] {
            assert!(counts.record(0, &invalid).is_err())
        }
    }

    #[test]
    fn validation_orders_diagnostics_without_reordering_or_deduplicating_examples() {
        let request = json!({"examples":[{},{}]});
        let data = json!({"schema":{},"baseValidity":[false,true],"results":[
            {"errors":[{"message":"name"},{"message":"identifier"},{"message":"name"}]},
            {"warnings":[{"path":["z"]},{"path":["a"]}]}
        ]});
        let validated = response(&request, data, false).unwrap();
        assert_eq!(
            validated["results"],
            json!([
                {"errors":[{"message":"identifier"},{"message":"name"},{"message":"name"}]},
                {"warnings":[{"path":["a"]},{"path":["z"]}]}
            ])
        );
    }

    #[test]
    fn worker_responses_must_be_complete_and_expansion_is_capped() {
        let request = json!({"examples":[{}]});
        let data = json!({"schema":{},"results":[{}],"baseValidity":[]});
        assert!(response(&request, data, false).is_err());
        assert!(response(&request, json!({"error":"private detail"}), true).is_err());
        let expansion = json!({"expand":true});
        assert!(response(&expansion, json!({"total":1,"members":[]}), false).is_err());
        assert!(
            response(
                &expansion,
                json!({"total":501,"members":vec![json!({});501]}),
                false
            )
            .is_err()
        );
        let preview = response(
            &expansion,
            json!({"total":501,"members":vec![json!({});500],"extra":"private"}),
            false,
        )
        .unwrap();
        assert_eq!(preview["total"], 501);
        assert_eq!(list(&preview["members"]).len(), 500);
        assert!(preview.get("extra").is_none());
    }

    #[test]
    fn offline_registry_excludes_browser_settings_core_overrides_and_other_examples() {
        let mut w = json!({
            "profiles":[
                {"type":"Patient","url":"https://example.test/p","baseDefinition":"http://hl7.org/fhir/StructureDefinition/Patient","differential":{"element":[]}},
                {"type":"Patient","url":"https://example.test/ext","baseDefinition":"http://hl7.org/fhir/StructureDefinition/Patient","differential":{"element":[]}},
                {"type":"Observation","url":"https://example.test/pin","baseDefinition":"http://hl7.org/fhir/StructureDefinition/Observation","differential":{"element":[]}}
            ],
            "dependencies":{"https://example.test/ext":{"core":false},"https://example.test/pin":{"core":true}},
            "terminology":[{"resourceType":"ConceptMap"},{"resourceType":"ValueSet"}],
            "samples":{"https://example.test/p":[{"name":"private sample"}]},
            "txServer":"https://private.example/"
        });
        let url = "https://example.test/p";
        let saved = w.clone();
        let request = engine_request(&w, url, &[], "4.0.1").unwrap();
        let mut expected = list(&w["profiles"])[..2].to_vec();
        for profile in &mut expected {
            profile["fhirVersion"] = json!("4.0.1");
        }
        assert_eq!(
            request,
            json!({"profiles":expected,"url":url,"examples":[],"terminology":[{"resourceType":"ValueSet"}]})
        );
        assert!(!request.to_string().contains("private"));
        assert_eq!(saved, w);
        w["profiles"][0]["fhirVersion"] = json!("5.0.0");
        assert!(engine_request(&w, url, &[], "5.0.0").is_err());
        for release in ["5.0.0", "6.0.0-ballot5"] {
            for profile in w["profiles"].as_array_mut().unwrap() {
                profile["fhirVersion"] = json!(release);
            }
            let request = engine_request(&w, url, &[], release).unwrap();
            assert_eq!(request["profiles"][0]["fhirVersion"], release);
        }
    }
}
