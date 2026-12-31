#![cfg(feature = "packages")]

use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::atomic::{AtomicUsize, Ordering},
};

const PATIENT: &str = "http://hl7.org/fhir/StructureDefinition/Patient";
const BASE: &str = "https://example.org/StructureDefinition/Base";
const CHILD: &str = "https://example.org/StructureDefinition/Child";

fn invoke(request: Value, home: Option<&Path>) -> Value {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_niten-packages"));
    if let Some(dir) = home {
        cmd.env("HOME", dir).env("USERPROFILE", dir);
    }
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(request.to_string().as_bytes())
        .unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success());
    serde_json::from_slice(&out.stdout).unwrap()
}

struct Home(PathBuf);
impl Home {
    fn new() -> Self {
        static ID: AtomicUsize = AtomicUsize::new(0);
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!(
                "test-packages-{}-{}",
                std::process::id(),
                ID.fetch_add(1, Ordering::Relaxed)
            ));
        fs::create_dir(&root).unwrap();
        Self(root)
    }
    fn package(&self, cache: &str, name: &str, version: &str, deps: Value) -> PathBuf {
        let sep = if cache == ".fcm" { "-" } else { "#" };
        let dir = self
            .0
            .join(cache)
            .join("packages")
            .join(format!("{name}{sep}{version}"))
            .join("package");
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("package.json"),
            json!({"name":name,"version":version,"fhirVersions":["4.0.1"],"dependencies":deps})
                .to_string(),
        )
        .unwrap();
        dir
    }
    fn run(&self, input: Value) -> Value {
        invoke(input, Some(&self.0))
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

fn definition(name: &str, url: &str, version: &str, base: &str) -> Value {
    json!({
        "resourceType":"StructureDefinition","url":url,"version":version,"name":name,"id":name,
        "type":"Patient","kind":"resource","derivation":"constraint","baseDefinition":base,
        "snapshot":{"element":[{"id":"Patient"}]},
        "differential":{"element":[{"id":"Patient.name","path":"Patient.name","min":1}]}
    })
}

fn resolve() -> Value {
    json!({"action":"resolve","name":"local.child","version":"1.2.0","fhirVersion":"4.0.1","url":CHILD})
}

#[test]
fn package_release_aliases_respect_modern_version_precedence() {
    let home = Home::new();
    let dir = home.package(".fhir", "local.child", "1.2.0", json!({}));
    fs::write(
        dir.join("profile.json"),
        definition("Child", CHILD, "1", PATIENT).to_string(),
    )
    .unwrap();
    for (fields, compatible) in [
        (json!({"fhirVersion":"4.0.1"}), true),
        (json!({"fhir-version-list":["4.0.1"]}), true),
        (
            json!({"fhirVersions":["4.0.1"],"fhirVersion":"5.0.0"}),
            true,
        ),
        (
            json!({"fhirVersions":["5.0.0"],"fhir-version-list":["4.0.1"]}),
            false,
        ),
    ] {
        let mut manifest = fields;
        manifest["name"] = json!("local.child");
        manifest["version"] = json!("1.2.0");
        fs::write(dir.join("package.json"), manifest.to_string()).unwrap();
        let result = home.run(resolve());
        assert_eq!(
            result["profiles"][0]["url"] == CHILD,
            compatible,
            "{manifest}: {result}"
        );
    }
}

#[test]
fn package_and_resource_versions_are_independent_and_dependency_scope_is_exact() {
    let home = Home::new();
    let dir = home.package(
        ".fhir",
        "local.child",
        "1.2.0",
        json!({"local.base":"2.0.0","absent":"1.0.0"}),
    );
    let child = definition("Child", CHILD, "3.4.0", &format!("{BASE}|2026"));
    fs::write(dir.join("profile.json"), child.to_string()).unwrap();
    fs::write(dir.join(".index.json"),json!({"files":[{"filename":"profile.json","resourceType":"StructureDefinition","url":CHILD}]}).to_string()).unwrap();
    let parent = definition("Parent", BASE, "2026", PATIENT);
    let wrong = home.package(".fcm", "local.base", "3.0.0", json!({}));
    fs::write(wrong.join("p.json"), parent.to_string()).unwrap();
    assert!(
        home.run(resolve())["error"]
            .as_str()
            .unwrap()
            .contains("baseDefinition")
    );
    let search =
        json!({"action":"search","fhirVersion":"4.0.1","name":"local.child","version":"1.2.0"});
    assert_eq!(
        home.run(search.clone())["missing"],
        json!([{"name":"absent","version":"1.0.0"},{"name":"local.base","version":"2.0.0"}])
    );
    let correct = home.package(
        ".fcm",
        "local.base",
        "2.0.0",
        json!({"local.child":"1.2.0"}),
    );
    fs::write(
        correct.join("p.json"),
        definition("Parent", BASE, "2025", PATIENT).to_string(),
    )
    .unwrap();
    assert!(home.run(resolve())["error"].is_string());
    fs::write(correct.join("p.json"), parent.to_string()).unwrap();
    assert_eq!(
        home.run(search)["missing"],
        json!([{"name":"absent","version":"1.0.0"}])
    );
    let reply = home.run(resolve());
    assert_eq!(reply["profiles"][0]["version"], "2026", "{reply}");
    assert_eq!(reply["profiles"][1]["version"], "3.4.0");
    assert_eq!(reply["profiles"][1]["differential"], child["differential"]);
    assert!(reply["profiles"][1].get("snapshot").is_none());
    assert_eq!(
        reply["dependencies"][BASE],
        json!({"name":"local.base","version":"2.0.0","core":false})
    );
    assert!(reply["warnings"].to_string().contains("absent#1.0.0"));
    assert_eq!(
        home.run(json!({"action":"list","fhirVersion":"5.0.0"}))["packages"],
        json!([])
    );
    let mut req = resolve();
    req["url"] = json!(format!("{CHILD}|3.5.0"));
    assert!(home.run(req)["error"].is_string());
    fs::write(
        dir.join("profile.json"),
        definition("Child", CHILD, "3.4.0", CHILD).to_string(),
    )
    .unwrap();
    assert!(
        home.run(resolve())["error"]
            .as_str()
            .unwrap()
            .contains("Cyclic")
    );
}

#[test]
fn neither_requests_nor_index_entries_can_supply_arbitrary_paths() {
    let home = Home::new();
    let dir = home.package(".fhir", "local.child", "1.2.0", json!({}));
    fs::write(
        dir.parent().unwrap().join("outside.json"),
        definition("Outside", CHILD, "1", PATIENT).to_string(),
    )
    .unwrap();
    for file in ["../outside.json", "..\\outside.json", "symlink.json"] {
        #[cfg(unix)]
        if file == "symlink.json" {
            std::os::unix::fs::symlink("../outside.json", dir.join(file)).unwrap();
        }
        fs::write(
            dir.join(".index.json"),
            json!({"files":{(file):{"resourceType":"StructureDefinition","url":CHILD}}})
                .to_string(),
        )
        .unwrap();
        assert!(home.run(resolve())["error"].is_string());
    }
    for (field, value) in [
        ("name", "../local.child"),
        ("url", "file:///outside.json"),
        ("path", "../outside.json"),
        ("fhirVersion", "4.3.0"),
    ] {
        let mut req = resolve();
        req[field] = json!(value);
        assert!(home.run(req)["error"].is_string());
    }
}

#[test]
fn unindexed_search_returns_all_matching_profiles_without_snapshots() {
    let home = Home::new();
    let dir = home.package(".fcm", "local.child", "1.2.0", json!({}));
    for i in 0..125 {
        fs::write(
            dir.join(format!("p{i}.json")),
            definition(&format!("Clinic{i}"), &format!("{CHILD}{i}"), "1", PATIENT).to_string(),
        )
        .unwrap();
    }
    let mut req = resolve();
    req["action"] = json!("search");
    req["query"] = json!("cLiNiC");
    let reply = home.run(req);
    assert_eq!(reply["profiles"].as_array().unwrap().len(), 125);
    assert!(reply["profiles"][0].get("snapshot").is_none());
    assert!(reply["profiles"][0].get("differential").is_none());
}

#[test]
#[ignore = "requires the local US Core 7.0.0, HRex 1.2.0 and R5 extension 5.2.0 packages"]
fn installed_us_core_vital_signs_hrex_and_r5_extensions() {
    let mut req = json!({"action":"search","fhirVersion":"4.0.1","name":"hl7.fhir.us.core","version":"7.0.0","query":"us-core-patient"});
    let found = invoke(req.clone(), None);
    let url = "http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient";
    assert_eq!(found["profiles"][0]["url"], url, "{found}");
    req["action"] = json!("resolve");
    req["url"] = json!(url);
    let patient = invoke(req.clone(), None);
    assert_eq!(
        patient["profiles"][0]["version"], "7.0.0",
        "{}",
        patient["error"]
    );
    assert!(patient["profiles"][0].get("snapshot").is_none());
    assert!(
        patient["terminology"]
            .as_array()
            .unwrap()
            .iter()
            .any(|vs| vs["id"] == "us-core-usps-state")
    );
    req["url"] = json!("http://hl7.org/fhir/us/core/StructureDefinition/us-core-pulse-oximetry");
    let pulse = invoke(req, None);
    assert_eq!(
        pulse["coreUrls"],
        json!(["http://hl7.org/fhir/StructureDefinition/vitalsigns"])
    );
    assert_eq!(pulse["profiles"][1]["id"], "us-core-vital-signs");
    assert_eq!(pulse["profiles"][2]["id"], "us-core-pulse-oximetry");
    let hrex = invoke(
        json!({"action":"resolve","fhirVersion":"4.0.1","name":"hl7.fhir.us.davinci-hrex","version":"1.2.0","url":"http://hl7.org/fhir/us/davinci-hrex/StructureDefinition/hrex-organization"}),
        None,
    );
    assert_eq!(
        hrex["profiles"][0]["id"], "us-core-organization",
        "{}",
        hrex["error"]
    );
    assert_eq!(hrex["profiles"][0]["version"], "7.0.0");
    let ext = invoke(
        json!({"action":"resolve","fhirVersion":"5.0.0","name":"hl7.fhir.uv.extensions.r5","version":"5.2.0","url":"http://hl7.org/fhir/StructureDefinition/patient-birthPlace"}),
        None,
    );
    assert_eq!(ext["profiles"][0]["type"], "Extension", "{}", ext["error"]);
    assert_eq!(ext["profiles"][0]["fhirVersion"], "5.0.0");
}

#[test]
fn malformed_manifests_are_isolated_and_package_versions_never_replace_business_versions() {
    let home = Home::new();
    let broken = home.package(".fhir", "broken", "1", json!({}));
    fs::write(broken.join("package.json"), "[]").unwrap();
    let dir = home.package(".fhir", "local.child", "1.2.0", json!({}));
    let mut sd = definition("Child", CHILD, "1.2.0", PATIENT);
    sd.as_object_mut().unwrap().remove("version");
    fs::write(dir.join("profile.json"), sd.to_string()).unwrap();
    let reply = home.run(resolve());
    assert!(reply["profiles"][0].get("version").is_none());
    assert_eq!(reply["dependencies"][CHILD]["version"], "1.2.0");
    let mut req = resolve();
    req["url"] = json!(format!("{CHILD}|1.2.0"));
    assert!(home.run(req)["error"].is_string());
}
