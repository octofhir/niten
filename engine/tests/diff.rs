use serde_json::{Value, json};
use std::io::Write;
use std::process::{Command, Stdio};

const CORE: &str = "http://hl7.org/fhir/StructureDefinition/Patient";
const BASE: &str = "https://example.org/StructureDefinition/Base";
const URL: &str = "https://example.org/StructureDefinition/Local";

fn invoke(version: &str, before: Value, after: Value) -> Value {
    let mut child = Command::new(env!("CARGO_BIN_EXE_niten-diff"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let input = json!({"fhirVersion":version,"url":URL,"before":before,"after":after});
    child
        .stdin
        .take()
        .unwrap()
        .write_all(input.to_string().as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    serde_json::from_slice(&output.stdout).unwrap()
}

fn profile(url: &str, base: &str, elements: Value) -> Value {
    json!({
        "resourceType":"StructureDefinition", "url":url, "status":"draft",
        "name":url.rsplit('/').next().unwrap(), "kind":"resource", "type":"Patient",
        "derivation":"constraint", "baseDefinition":base,
        "differential":{"element":elements}
    })
}

#[test]
fn only_selected_profile_reports_changes_inherited_from_its_own_dependencies() {
    let mut child = profile(URL, &format!("{BASE}|1.0"), json!([]));
    child["snapshot"] = json!({"element":[{"path":"Patient.name","min":0}]});
    let mut parent = profile(BASE, CORE, json!([]));
    parent["version"] = json!("1.0");
    let unrelated = profile("https://example.org/Unrelated", CORE, json!([]));
    let before = json!([child, parent, unrelated]);
    parent["differential"]["element"] =
        json!([{"id":"Patient.name","path":"Patient.name","min":1}]);
    let reply = invoke("4.0.1", before.clone(), json!([parent, child]));
    assert_eq!(reply["status"], "changed", "{reply}");
    assert_eq!(reply["notes"], json!([]));
    assert_eq!(reply["changes"].as_array().unwrap().len(), 1);
    let change = &reply["changes"][0];
    assert_eq!(change["path"], "Patient.name");
    assert_eq!(change["rule"], "min-increased");
    assert_eq!(change["severity"], "breaking");
    assert_eq!(change["old"], "0");
    assert_eq!(change["new"], "1");

    // An unresolved version must be reported even if the other pool has it.
    parent["version"] = json!("2.0");
    for after in [json!([child, parent]), json!([child])] {
        let reply = invoke("4.0.1", before.clone(), after);
        let note = reply["notes"][0].as_str().unwrap();
        assert!(
            note.starts_with("after:") && note.contains(&format!("{BASE}|1.0")),
            "{reply}"
        );
    }
}

#[test]
fn added_and_removed_profiles_are_never_paired_with_unrelated_profiles() {
    let selected = json!([profile(URL, CORE, json!([]))]);
    let other = json!([profile(BASE, CORE, json!([]))]);
    let added = invoke("4.0.1", other.clone(), selected.clone());
    assert_eq!(added["status"], "added", "{added}");
    assert_eq!(added["changes"][0]["rule"], "profile-added");
    assert_eq!(added["changes"][0]["severity"], "info");
    let removed = invoke("4.0.1", selected, other.clone());
    assert_eq!(removed["status"], "removed", "{removed}");
    assert_eq!(removed["changes"][0]["rule"], "profile-removed");
    assert_eq!(removed["changes"][0]["severity"], "breaking");
    assert!(invoke("4.0.1", other, json!([]))["error"].is_string());
}

#[test]
fn sliced_element_paths_survive_comparison() {
    let before = profile(URL, CORE, json!([]));
    let after = profile(
        URL,
        CORE,
        json!([
            {"id":"Patient.identifier","path":"Patient.identifier",
             "slicing":{"discriminator":[{"type":"value","path":"system"}],"rules":"open"}},
            {"id":"Patient.identifier:mrn","path":"Patient.identifier","sliceName":"mrn","min":1,"max":"1"},
            {"id":"Patient.identifier:mrn.system","path":"Patient.identifier.system","fixedUri":"https://example.org/mrn"}
        ]),
    );
    let reply = invoke("4.0.1", json!([before]), json!([after]));
    assert!(
        reply["changes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["rule"] == "min-increased"
                && c["path"] == "Patient.identifier:mrn"
                && c["severity"] == "breaking"),
        "{reply}"
    );
}

#[test]
fn business_versions_are_distinct_from_the_embedded_release() {
    for version in ["4.0.1", "5.0.0", "6.0.0-ballot5"] {
        let mut profile = profile(URL, &format!("{CORE}|{version}"), json!([]));
        profile["fhirVersion"] = json!(version);
        profile["version"] = json!("1.0.0");
        let before = json!([profile]);
        profile["version"] = json!("2.0.0");
        let reply = invoke(version, before, json!([profile]));
        assert_eq!(reply, json!({"status":"unchanged","changes":[],"notes":[]}));
    }
}

#[test]
fn mixed_releases_and_malformed_inputs_cannot_be_reported_as_additions() {
    let p = profile(URL, CORE, json!([]));
    let mut dependency = profile(BASE, CORE, json!([]));
    dependency["fhirVersion"] = json!("5.0.0");
    let mut malformed = p.clone();
    malformed["name"] = Value::Null;
    for (version, before) in [
        ("4.3.0", json!([p])),
        ("4.0.1", json!([p, dependency])),
        ("4.0.1", json!([p, p])),
        ("4.0.1", json!([malformed])),
    ] {
        let reply = invoke(version, before, json!([p]));
        assert!(
            reply["error"].is_string() && reply.get("status").is_none(),
            "{reply}"
        );
    }
}

#[test]
fn decimal_bounds_compare_without_rounding() {
    let risk = |max: &str| {
        let mut p = profile(
            URL,
            "http://hl7.org/fhir/StructureDefinition/RiskAssessment",
            json!([
                {"id":"RiskAssessment.prediction.probability[x]","path":"RiskAssessment.prediction.probability[x]",
                 "type":[{"code":"decimal"}],"maxValueDecimal":serde_json::from_str::<Value>(max).unwrap()}
            ]),
        );
        p["type"] = json!("RiskAssessment");
        json!([p])
    };
    let reply = invoke("4.0.1", risk("0.50000000000000000001"), risk("0.5"));
    assert_eq!(reply["changes"][0]["rule"], "bound-tightened", "{reply}");
    assert_eq!(reply["changes"][0]["old"], "0.50000000000000000001");
    assert_eq!(
        invoke("4.0.1", risk("0.50"), risk("0.5"))["status"],
        "unchanged"
    );
}
