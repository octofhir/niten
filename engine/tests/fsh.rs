#![cfg(feature = "maki")]
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    process::{Command, Stdio},
};

fn compile(version: &str, sources: &[&str]) -> Value {
    // A real on-disk package layout, independent of any downloaded packages.
    let home = tempfile::tempdir().unwrap();
    let release = match version {
        "5.0.0" => "r5",
        "6.0.0-ballot5" => "r6",
        _ => "r4",
    };
    let package = format!("hl7.fhir.{release}.core");
    let dir = home
        .path()
        .join(format!(".fhir/packages/{package}#{version}/package"));
    fs::create_dir_all(&dir).unwrap();
    fs::write(
        dir.join("package.json"),
        json!({
            "name":package,"version":version,"type":"fhir.core",
            "canonical":"http://hl7.org/fhir","fhir-version-list":[version]
        })
        .to_string(),
    )
    .unwrap();
    for (ty, fields) in [
        (
            "Patient",
            vec![
                ("name", "HumanName", "*"),
                ("birthDate", "date", "1"),
                ("gender", "code", "1"),
                ("identifier", "Identifier", "*"),
            ],
        ),
        (
            "Observation",
            vec![
                ("subject", "Reference", "1"),
                ("effective[x]", "dateTime", "1"),
            ],
        ),
        (
            "Extension",
            vec![
                ("extension", "Extension", "*"),
                ("url", "uri", "1"),
                ("value[x]", "string", "1"),
            ],
        ),
        ("Identifier", vec![("system", "uri", "1")]),
        ("HumanName", vec![("family", "string", "1")]),
    ] {
        let mut elements = vec![json!({"id":ty,"path":ty,"min":0,"max":"*"})];
        for (name, code, max) in fields {
            let path = format!("{ty}.{name}");
            elements.push(json!({"id":path,"path":path,"min":0,"max":max,"type":[{"code":code}],"short":"Inherited"}))
        }
        let value = json!({
            "resourceType":"StructureDefinition","id":ty,"name":ty,"url":format!("http://hl7.org/fhir/StructureDefinition/{ty}"),
            "status":"active","abstract":false,"type":ty,"fhirVersion":version,"purpose":"Inherited",
            "kind":if matches!(ty,"Patient"|"Observation"){"resource"}else{"complex-type"},
            "derivation":"specialization","snapshot":{"element":elements}
        });
        fs::write(
            dir.join(format!("StructureDefinition-{ty}.json")),
            value.to_string(),
        )
        .unwrap();
    }
    let files = sources
        .iter()
        .enumerate()
        .map(|(i, text)| json!({"name":format!("{i}.fsh"),"text":text}))
        .collect::<Vec<_>>();
    let mut child = Command::new(env!("CARGO_BIN_EXE_niten-fsh"))
        .env("HOME", home.path())
        .env("USERPROFILE", home.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let input = json!({"canonical":"https://example.org/fhir","fhirVersion":version,"files":files});
    child
        .stdin
        .take()
        .unwrap()
        .write_all(input.to_string().as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    assert_eq!(
        fs::read_dir(home.path()).unwrap().count(),
        1,
        "wrote to HOME"
    );
    assert_eq!(
        fs::read_dir(&dir).unwrap().count(),
        6,
        "wrote to shared package"
    );
    serde_json::from_slice(&output.stdout).unwrap()
}
#[test]
fn shared_rules_expand_across_files_and_preserve_author_metadata() {
    let result = compile(
        "4.0.1",
        &[
            "Profile: ClinicPatient\nParent: $Patient\n* ^url = \"https://clinic/test\" // canonical\n* insert Common\n* insert Required(name)\n* name ^short = \"See https://a.test // note\" // comment",
            "Alias: $Patient = http://hl7.org/fhir/StructureDefinition/Patient\nRuleSet: Required(field)\n* {field} 1.. MS // rule\nRuleSet: Common\n* birthDate 1..1",
        ],
    );
    assert_eq!(result["warnings"], json!([]), "{result}");
    let profile = &result["profiles"][0];
    assert_eq!(profile["id"], "ClinicPatient");
    assert_eq!(profile["url"], "https://clinic/test");
    assert_eq!(profile["status"], "draft");
    assert!(profile.get("purpose").is_none() && profile.get("snapshot").is_none());
    let elements = &profile["differential"]["element"];
    assert_eq!(
        elements[0],
        json!({"id":"Patient.birthDate","path":"Patient.birthDate","min":1,"max":"1"})
    );
    assert_eq!(
        elements[1],
        json!({"id":"Patient.name","path":"Patient.name","min":1,"mustSupport":true,"short":"See https://a.test // note"})
    );
}
#[test]
fn diagnostics_report_original_file_and_line_and_never_return_partial_output() {
    for rule in [
        "* burthDate 1..1",
        "* insert Missing",
        "* birthDate 3..1",
        "* name 1..oops",
        "* name unknown",
        "* name ^unknownField = true",
    ] {
        let result = compile(
            "4.0.1",
            &[
                "Profile: A\nParent: Patient\n* name MS",
                &format!("\n// Header\nProfile: B\nParent: Patient\n{rule}"),
            ],
        );
        assert!(result.get("profiles").is_none(), "{rule}: {result}");
        let diagnostic = &result["diagnostics"][0];
        assert_eq!(diagnostic["file"], 1, "{rule}: {result}");
        assert_eq!(diagnostic["line"], 5, "{rule}: {result}");
    }
}
