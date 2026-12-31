use serde_json::{Value, json};
use std::io::Write;
use std::process::{Command, Stdio};

const PATIENT: &str = "http://hl7.org/fhir/StructureDefinition/Patient";
const BASE: &str = "https://example.org/StructureDefinition/BasePatient";
const CHILD: &str = "https://example.org/StructureDefinition/LocalPatient";

fn invoke(input: &str) -> Value {
    let mut child = Command::new(env!("CARGO_BIN_EXE_niten-engine"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(input.as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    serde_json::from_slice(&output.stdout).unwrap()
}

fn check(profiles: Vec<Value>, url: &str, examples: Value) -> Value {
    invoke(&json!({"profiles": profiles, "url": url, "examples": examples}).to_string())
}

fn patient(url: &str, base: &str, path: &str) -> Value {
    json!({
        "resourceType":"StructureDefinition", "url":url, "status":"draft",
        "name":url.rsplit('/').next().unwrap(), "kind":"resource", "type":"Patient",
        "derivation":"constraint", "baseDefinition":base,
        "differential":{"element":[{"id":path, "path":path, "min":1}]}
    })
}

#[test]
fn child_declared_first_inherits_the_custom_parent_and_r4_model() {
    let mut base = patient(BASE, PATIENT, "Patient.name");
    base["version"] = json!("1.2");
    let versioned_base = format!("{BASE}|1.2");
    let child = patient(CHILD, &versioned_base, "Patient.birthDate");
    let reply = check(
        vec![child, base],
        CHILD,
        json!([
            {"resourceType":"Patient", "name":[{"family":"Lee"}], "birthDate":"2000-01-01"},
            {"resourceType":"Patient", "birthDate":"2000-01-01"},
            {"resourceType":"Patient", "name":[{"family":"Lee"}]},
            {"resourceType":"Patient", "name":[{"family":"Lee"}], "birthDate":"invalid"},
            {"resourceType":"Practitioner", "name":[{"family":"Lee"}], "birthDate":"2000-01-01"}
        ]),
    );
    assert_eq!(reply["schema"]["url"], CHILD);
    assert_eq!(reply["schema"]["base"], versioned_base);
    assert_eq!(reply["schema"]["required"], json!(["birthDate"]));
    let results = reply["results"].as_array().unwrap();
    assert_eq!(results.len(), 5);
    assert_eq!(
        reply["baseValidity"],
        json!([true, false, true, false, false])
    );
    assert_eq!(results[0], json!({"valid": true, "errors":[]}));
    for result in &results[1..] {
        assert_eq!(result["valid"], false);
    }
    assert!(
        results[1]["errors"][0]["message"]
            .as_str()
            .unwrap()
            .contains("name")
    );
    assert!(
        results[2]["errors"][0]["message"]
            .as_str()
            .unwrap()
            .contains("birthDate")
    );
    assert_eq!(
        results[3]["errors"][0]["path"],
        json!(["Patient", "birthDate"])
    );
    assert_eq!(results[4]["errors"][0]["path"], json!(["resourceType"]));
}

fn alias(url: &str) -> Value {
    json!({
        "resourceType":"StructureDefinition", "url":url, "status":"draft",
        "name":"Alias", "kind":"complex-type", "type":"Extension",
        "derivation":"constraint", "baseDefinition":"http://hl7.org/fhir/StructureDefinition/Extension",
        "differential":{"element":[
            {"path":"Extension.extension", "max":"0"},
            {"path":"Extension.url", "fixedUri":url},
            {"path":"Extension.value[x]", "min":1, "type":[{"code":"string"}]}
        ]}
    })
}

#[test]
fn extensions_are_addressable_directly_and_from_resources() {
    let url = "https://example.org/StructureDefinition/Alias";
    let extension = alias(url);
    let reply = check(
        vec![extension.clone()],
        url,
        json!([
            {"url":url,"valueString":"alias"}, {"url":url}
        ]),
    );
    assert_eq!(reply["results"][0]["valid"], true);
    assert_eq!(reply["results"][1]["valid"], false);
    let reply = check(
        vec![extension],
        PATIENT,
        json!([
            {"resourceType":"Patient","extension":[{"url":url,"valueInteger":3}]}
        ]),
    );
    assert_eq!(reply["results"][0]["valid"], false);
    assert_eq!(reply["results"][0]["errors"][0]["type"], "FS1006");
}

#[test]
fn component_requirements_are_compared_against_the_immediate_parent() {
    let parent_url = "https://example.org/StructureDefinition/Contact";
    let child_url = "https://example.org/StructureDefinition/LocalContact";
    let with_component = |url: &str, base: &str, name: &str| {
        let mut profile = alias(url);
        profile["name"] = json!(url.rsplit('/').next().unwrap());
        profile["baseDefinition"] = json!(base);
        profile["differential"]["element"] = json!([
            {"id":"Extension.extension","path":"Extension.extension",
             "slicing":{"discriminator":[{"type":"value","path":"url"}],"rules":"open"}},
            {"id":format!("Extension.extension:{name}"),"path":"Extension.extension",
             "sliceName":name,"min":1,"max":"1"},
            {"id":format!("Extension.extension:{name}.url"),"path":"Extension.extension.url",
             "fixedUri":name}
        ]);
        profile
    };
    let parent = with_component(
        parent_url,
        "http://hl7.org/fhir/StructureDefinition/Extension",
        "name",
    );
    let child = with_component(child_url, parent_url, "city");
    let name = json!({"url":"name","valueString":"Lee"});
    let city = json!({"url":"city","valueString":"Leeds"});
    let reply = check(
        vec![child, parent],
        child_url,
        json!([
            {"url":child_url,"extension":[name]},
            {"url":child_url,"extension":[city]},
            {"url":child_url,"extension":[name, city]}
        ]),
    );
    assert_eq!(reply["baseValidity"], json!([true, false, true]), "{reply}");
    assert_eq!(reply["results"][0]["valid"], false, "{reply}");
    assert_eq!(reply["results"][1]["valid"], false, "{reply}");
    assert_eq!(reply["results"][2]["valid"], true, "{reply}");
}

#[test]
fn required_extension_values_are_checked_recursively_by_url() {
    let base = "https://example.org/StructureDefinition/Alias";
    let child = "https://example.org/StructureDefinition/LocalAlias";
    let mut derived = alias(child);
    derived["baseDefinition"] = json!(base);
    derived["differential"]["element"] = json!([]);
    let reply = check(
        vec![derived, alias(base)],
        PATIENT,
        json!([
            {"resourceType":"Patient", "extension":[{"url":base}]},
            {"resourceType":"Patient", "name":[{"extension":[{"url":child}]}]},
            {"resourceType":"Patient", "_birthDate":{"extension":[{"url":base}]}},
            {"resourceType":"Patient", "modifierExtension":[{"url":base,"valueString":null}]},
            {"resourceType":"Patient", "extension":[{"url":base,"valueString":"Lee"}]},
            {"resourceType":"Patient", "extension":[{"url":base,"_valueString":{"id":"metadata"}}]},
            {"resourceType":"Patient", "extension":[{"url":"https://example.org/Other","extension":[{"url":"child","valueInteger":1}]}]}
        ]),
    );
    let results = reply["results"].as_array().unwrap();
    for (index, path) in [
        json!(["Patient", "extension[0]"]),
        json!(["Patient", "name[0]", "extension[0]"]),
        json!(["Patient", "_birthDate", "extension[0]"]),
        json!(["Patient", "modifierExtension[0]"]),
    ]
    .iter()
    .enumerate()
    {
        let result = &results[index];
        assert_eq!(result["valid"], false);
        assert_eq!(result["errors"][0]["type"], "FS1011");
        assert_eq!(&result["errors"][0]["path"], path);
    }
    for result in &results[4..] {
        assert_eq!(result, &json!({"valid":true, "errors":[]}));
    }
}

#[test]
fn partial_or_ambiguous_inheritance_is_rejected_before_validation() {
    let child = patient(CHILD, BASE, "Patient.birthDate");
    let cycle = patient(BASE, CHILD, "Patient.name");
    for (profiles, message) in [
        (vec![], "Unknown profile"),
        (vec![child.clone()], "Unknown baseDefinition"),
        (vec![child.clone(), cycle], "Cyclic baseDefinition"),
        (vec![child.clone(), child], "Duplicate profile URL"),
    ] {
        let reply = check(profiles, CHILD, json!([]));
        assert!(
            reply["error"].as_str().unwrap().contains(message),
            "{reply}"
        );
    }
}

#[test]
fn constraint_cannot_change_resource_type_at_any_level() {
    let observation = "http://hl7.org/fhir/StructureDefinition/Observation";
    let parent = patient(BASE, observation, "Patient.name");
    let child = patient(CHILD, BASE, "Patient.birthDate");
    for url in [BASE, CHILD] {
        let reply = check(vec![child.clone(), parent.clone()], url, json!([]));
        let error = reply["error"].as_str().unwrap();
        assert!(error.contains("Incompatible baseDefinition"), "{reply}");
        assert!(
            error.contains(BASE) && error.contains(observation),
            "{reply}"
        );
    }
}

#[test]
fn skipped_profile_after_compile_failure_is_never_reported_as_valid() {
    let mut profile = patient(BASE, PATIENT, "Patient.name");
    profile["differential"]["element"] = Value::Array(
        (1..38)
            .map(|depth| {
                let path = format!("Patient{}", ".extra".repeat(depth));
                json!({"path":path, "min":1, "type":[{"code":"BackboneElement"}]})
            })
            .collect(),
    );
    let reply = check(vec![profile], BASE, json!([{"resourceType":"Patient"}]));
    assert!(reply["error"].as_str().unwrap().contains("Cannot compile"));
}

#[test]
fn protocol_errors_are_json_and_empty_batches_return_the_schema() {
    assert!(invoke("{")["error"].is_string());
    assert!(check(vec![], PATIENT, json!([null]))["error"].is_string());
    let reply = check(vec![], PATIENT, json!([]));
    assert_eq!(reply["results"], json!([]));
    assert_eq!(reply["schema"]["url"], PATIENT);
}

fn rules(vs: &str, expr: &str) -> Value {
    let mut p = patient(BASE, PATIENT, "Patient");
    p["differential"]["element"] = json!([
    {"id":"Patient","path":"Patient","constraint":[{"key":"demo-1","severity":"error","human":"Check gender","expression":expr}]},
    {"id":"Patient.gender","path":"Patient.gender","binding":{"strength":"required","valueSet":vs}}
    ]);
    json!({"profiles":[p],"url":BASE,"examples":[{"resourceType":"Patient","gender":"male"},{"resourceType":"Patient","gender":"female"}]})
}

#[test]
fn membership_and_bindings_share_versioned_term_squid_systems() {
    let url = "https://example.org/set|1";
    let mut req = rules(url, &format!("gender.memberOf('{url}')"));
    req["terminology"] = json!([
    {"resourceType":"ValueSet","url":"https://example.org/set","version":"1","compose":{"include":[{"system":"https://example.org/sys"}],"exclude":[{"system":"https://example.org/sys","concept":[{"code":"female"}]}]}},
    {"resourceType":"CodeSystem","url":"https://example.org/sys","content":"complete","caseSensitive":true,"concept":[{"code":"male","concept":[{"code":"female"}]}]}
    ]);
    let r = invoke(&req.to_string());
    assert_eq!(r["baseValidity"], json!([true, true]), "{r}");
    assert_eq!(r["results"][0], json!({"valid":true,"errors":[]}));
    let errors = r["results"][1]["errors"].as_array().unwrap();
    assert!(
        errors.iter().any(|e| e["constraint-key"] == "demo-1"),
        "{r}"
    );
    assert!(errors.iter().any(|e| e["expected"] == url), "{r}");
    req["terminology"][0]["version"] = json!("2");
    let r = invoke(&req.to_string());
    assert_eq!(r["results"][0]["incomplete"], true, "{r}");
    let warnings = r["results"][0]["warnings"].as_array().unwrap();
    assert_eq!(
        warnings
            .iter()
            .filter(|w| {
                w["message"].as_str().is_some_and(|s| {
                    s.contains("Membership not checked for https://example.org/set|1")
                })
            })
            .count(),
        1,
        "{r}"
    );
}

#[test]
fn imported_snapshot_cannot_hide_differential_warnings_or_lose_other_constraints() {
    let mut req = rules(
        "http://hl7.org/fhir/ValueSet/administrative-gender|4.0.1",
        "gender = 'female'",
    );
    let p = &mut req["profiles"][0];
    p["differential"]["element"][0]["constraint"][0]["severity"] = json!("warning");
    p["snapshot"] = p["differential"].clone();
    p["snapshot"]["element"][0]["constraint"].as_array_mut().unwrap().push(json!({
        "key":"other-1", "severity":"error", "human":"Check gender", "expression":"gender.exists()"
    }));
    req["examples"][1] = json!({"resourceType":"Patient"});
    let r = invoke(&req.to_string());
    assert_eq!(r["results"][0]["valid"], true, "{r}");
    assert_eq!(
        r["results"][0]["warnings"][0]["constraint-key"], "demo-1",
        "{r}"
    );
    assert_eq!(
        r["results"][1]["errors"][0]["constraint-key"], "other-1",
        "{r}"
    );
    assert_eq!(r["schema"]["constraint"]["demo-1"]["severity"], "warning");
}

#[test]
fn advisories_preserve_export_and_syntax_is_checked_without_examples() {
    let mut req = rules(
        "http://hl7.org/fhir/ValueSet/administrative-gender|4.0.1",
        "gender = 'female'",
    );
    req["profiles"][0]["differential"]["element"][0]["constraint"][0]["severity"] =
        json!("warning");
    let r = invoke(&req.to_string());
    assert_eq!(r["results"][0]["valid"], true, "{r}");
    assert_eq!(
        r["results"][0]["warnings"][0]["constraint-key"], "demo-1",
        "{r}"
    );
    assert_eq!(
        r["schema"]["constraint"]["demo-1"]["severity"], "warning",
        "{r}"
    );
    assert_eq!(r["results"][1], json!({"valid":true,"errors":[]}));
    req["examples"] = json!([]);
    req["profiles"][0]["differential"]["element"][0]["constraint"][0]["expression"] =
        json!("gender.where(");
    assert!(
        invoke(&req.to_string())["error"]
            .as_str()
            .unwrap()
            .contains("demo-1")
    );
}

#[test]
fn missing_codes_in_partial_expansions_are_inconclusive() {
    let mut req = rules("https://example.org/partial", "gender.exists()");
    req["terminology"] = json!([{"resourceType":"ValueSet","url":"https://example.org/partial","expansion":{"total":2,"contains":[{"code":"male","system":"https://example.org/system"}]}}]);
    let r = invoke(&req.to_string());
    assert_eq!(r["results"][0], json!({"valid":true,"errors":[]}));
    assert_eq!(r["results"][1]["incomplete"], true, "{r}");
}

#[test]
fn expansion_paging_parameters_do_not_prove_absence() {
    let url = "https://example.org/page";
    let mut req = rules(url, "gender.exists()");
    for parameter in [
        json!({"name":"offset","valueInteger":5}),
        json!({"name":"count","valueInteger":1}),
        json!({"name":"filter","valueString":"male"}),
    ] {
        req["terminology"] = json!([{
            "resourceType":"ValueSet", "url":url,
            "expansion":{"parameter":[parameter],"contains":[{"code":"male","system":"https://example.org/system"}]}
        }]);
        let reply = invoke(&req.to_string());
        assert_eq!(reply["results"][0], json!({"valid":true,"errors":[]}));
        assert_eq!(reply["results"][1]["incomplete"], true, "{reply}");
        assert_eq!(reply["results"][1]["warnings"][0]["type"], "VS1008");
    }
    // A count limit can cover the whole set when the reported total confirms it.
    let expansion = &mut req["terminology"][0]["expansion"];
    expansion["parameter"] =
        json!([{"name":"count","valueInteger":1},{"name":"offset","valueInteger":0}]);
    expansion["total"] = json!(1);
    let reply = invoke(&req.to_string());
    assert_eq!(reply["results"][1]["valid"], false, "{reply}");
    assert_eq!(reply["results"][1]["errors"][0]["type"], "FS1012");
}

#[test]
fn required_binding_accepts_a_known_member_in_either_coding_order() {
    let url = "https://example.org/page";
    let system = "https://example.org/system";
    let mut base = patient(BASE, PATIENT, "Patient.maritalStatus");
    base["differential"]["element"][0]["binding"] = json!({"strength":"required", "valueSet":url});
    let child = patient(CHILD, BASE, "Patient.maritalStatus");
    let known = json!({"system":system,"code":"known"});
    let unknown = json!({"system":system,"code":"off-page"});
    let mut req = json!({
        "profiles":[base,child], "url":CHILD,
        "terminology":[{"resourceType":"ValueSet","url":url,"expansion":{"total":2,"contains":[known]}}],
        "examples":[
            {"resourceType":"Patient","maritalStatus":{"coding":[unknown,known]}},
            {"resourceType":"Patient","maritalStatus":{"coding":[known,unknown]}},
            {"resourceType":"Patient","maritalStatus":{"coding":[unknown]}}
        ]
    });
    let reply = invoke(&req.to_string());
    assert_eq!(reply["baseValidity"], json!([true, true, null]), "{reply}");
    for index in [0, 1] {
        assert_eq!(reply["results"][index], json!({"valid":true,"errors":[]}));
    }
    let incomplete = &reply["results"][2];
    assert_eq!(incomplete["incomplete"], true, "{reply}");
    assert_eq!(
        incomplete["warnings"][0]["path"],
        json!(["Patient", "maritalStatus", "coding[0]"])
    );

    // A separate FHIRPath check of just the first coding must remain incomplete.
    req["profiles"][1]["differential"]["element"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "id":"Patient","path":"Patient",
            "constraint":[{"key":"first-1","severity":"error","human":"First coding must match",
                "expression":format!("maritalStatus.coding.first().memberOf('{url}')")}]
        }));
    let reply = invoke(&req.to_string());
    assert_eq!(reply["baseValidity"], json!([true, true, null]), "{reply}");
    assert_eq!(reply["results"][0]["incomplete"], true, "{reply}");
    assert_eq!(reply["results"][1], json!({"valid":true,"errors":[]}));
}

#[test]
fn remote_receives_only_parameters_and_never_follows_redirects() {
    use std::{
        io::{BufRead, BufReader, Read},
        net::TcpListener,
        time::Duration,
    };
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let server = format!("http://{}/r4/", listener.local_addr().unwrap());
    let mut req = rules(
        "https://example.org/set|1",
        "gender.memberOf('https://example.org/set|1')",
    );
    req["txServer"] = json!(server);
    req["examples"][0]["name"] = json!([{"family":"Synthetic"}]);
    let worker = std::thread::spawn(move || invoke(&req.to_string()));
    listener.set_nonblocking(true).unwrap();
    let start = std::time::Instant::now();
    let mut calls = 0;
    while !worker.is_finished() && start.elapsed() < Duration::from_secs(10) {
        let Ok((mut stream, _)) = listener.accept() else {
            std::thread::sleep(Duration::from_millis(5));
            continue;
        };
        stream.set_nonblocking(false).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let mut reader = BufReader::new(&stream);
        let mut header = String::new();
        while !header.ends_with("\r\n\r\n") {
            assert!(reader.read_line(&mut header).unwrap() > 0)
        }
        assert!(
            header.starts_with("POST /r4/ValueSet/$validate-code HTTP"),
            "{header}"
        );
        let size = header
            .to_lowercase()
            .lines()
            .find_map(|s| {
                s.strip_prefix("content-length: ")
                    .map(|v| v.parse::<usize>().unwrap())
            })
            .unwrap();
        let mut body = vec![0; size];
        reader.read_exact(&mut body).unwrap();
        let data: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(
            data,
            json!({"resourceType":"Parameters","parameter":[{"name":"url","valueUri":"https://example.org/set"},{"name":"code","valueCode":if calls==0{"male"}else{"female"}},{"name":"valueSetVersion","valueString":"1"},{"name":"inferSystem","valueBoolean":true}]})
        );
        let payload =
            r#"{"resourceType":"Parameters","parameter":[{"name":"result","valueBoolean":true}]}"#;
        if calls == 0 {
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                payload.len(),
                payload
            )
            .unwrap();
        } else {
            write!(stream,"HTTP/1.1 307 Temporary Redirect\r\nLocation: /other\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
        }
        calls += 1;
    }
    let r = worker.join().unwrap();
    assert_eq!(calls, 2, "{r}");
    assert_eq!(r["results"][0], json!({"valid":true,"errors":[]}));
    assert_eq!(r["results"][1]["incomplete"], true, "{r}");
}

#[test]
fn explicit_release_selects_the_embedded_schema_and_its_validation_rules() {
    const DEVICE: &str = "http://hl7.org/fhir/StructureDefinition/Device";
    let examples = json!([
        {"resourceType":"Device","distinctIdentifier":"D-01"},
        {"resourceType":"Device","displayName":"Example device"},
        {"resourceType":"Device","deviceVersion":[{"value":"1"}]}
    ]);
    for (expected, version) in ["4.0.1", "5.0.0", "6.0.0-ballot5"].iter().enumerate() {
        let reply = invoke(
            &json!({
                "fhirVersion":version, "profiles":[], "url":DEVICE, "examples":examples,
            })
            .to_string(),
        );
        assert_eq!(reply["schema"]["version"], *version, "{}", reply["error"]);
        for i in 0..3 {
            assert_eq!(
                reply["results"][i]["valid"],
                i == expected,
                "{version}: {}",
                reply["results"]
            );
        }
    }
    let legacy = check(vec![], DEVICE, json!([]));
    assert_eq!(legacy["schema"]["version"], "4.0.1");
}

#[test]
fn inferred_release_resolves_versioned_bases_and_core_terminology_for_bindings_and_fhirpath() {
    for version in ["4.0.1", "5.0.0", "6.0.0-ballot5"] {
        let set = format!("http://hl7.org/fhir/ValueSet/administrative-gender|{version}");
        let mut req = rules(&set, &format!("gender.memberOf('{set}')"));
        let mut base = patient(CHILD, &format!("{PATIENT}|{version}"), "Patient.gender");
        base["fhirVersion"] = json!(version);
        // The first profile has a business version, but no explicit FHIR release.
        req["profiles"][0]["baseDefinition"] = json!(CHILD);
        req["profiles"][0]["version"] = json!("1.2.3");
        req["profiles"].as_array_mut().unwrap().push(base);
        let reply = invoke(&req.to_string());
        assert_eq!(reply["schema"]["version"], "1.2.3", "{version}: {reply}");
        assert_eq!(
            reply["baseValidity"],
            json!([true, true]),
            "{version}: {reply}"
        );
        for result in reply["results"].as_array().unwrap() {
            assert_eq!(result["valid"], true, "{version}: {result}");
            assert!(result["incomplete"].is_null(), "{version}: {result}");
        }
    }
}

#[test]
fn mixed_and_unknown_releases_are_rejected_even_in_inactive_profiles() {
    let mut base = patient(BASE, PATIENT, "Patient.name");
    let mut child = patient(CHILD, BASE, "Patient.gender");
    base["fhirVersion"] = json!("5.0.0");
    child["fhirVersion"] = json!("6.0.0-ballot5");
    for request in [
        json!({"profiles":[base,child],"url":BASE,"examples":[]}),
        json!({"fhirVersion":"4.0.1","profiles":[base],"url":BASE,"examples":[]}),
    ] {
        let reply = invoke(&request.to_string());
        assert!(
            reply["error"]
                .as_str()
                .unwrap()
                .contains("Mixed FHIR versions"),
            "{reply}"
        );
    }
    for unsupported in ["4.3.0", "5.0", "R5", "6.0.0-ballot3", "6.0.0"] {
        base["fhirVersion"] = json!(unsupported);
        let reply = check(vec![base.clone()], BASE, json!([]));
        assert!(
            reply["error"]
                .as_str()
                .unwrap()
                .contains("Unsupported FHIR version"),
            "{reply}"
        );
    }
    let request = json!({"fhirVersion":"future","profiles":[],"url":PATIENT,"examples":[]});
    let reply = invoke(&request.to_string());
    assert!(
        reply["error"]
            .as_str()
            .unwrap()
            .contains("Unsupported FHIR version"),
        "{reply}"
    );
}

#[test]
fn preview_is_local_versioned_and_bounded() {
    let url = "https://example.org/ValueSet/modes";
    let system = "https://example.org/CodeSystem/modes";
    let codes: Vec<_> = (0..501)
        .map(|i| json!({"code": format!("mode-{i}")}))
        .collect();
    let mut input = json!({
        "expand": true, "profiles": [], "examples": [], "url": url,
        "txServer": "not-a-valid-server",
        "terminology": [
            {"resourceType":"CodeSystem","url":system,"content":"complete","version":"1.0.0","caseSensitive":true,"concept":codes},
            {"resourceType":"ValueSet","url":url,"compose":{"include":[{"system":system,"version":"1.0.0"}]}}
        ]
    });
    let result = invoke(&input.to_string());
    assert_eq!(result["total"], 501);
    assert_eq!(result["members"].as_array().unwrap().len(), 500);
    input["terminology"][1]["compose"]["include"][0]["version"] = json!("2.0.0");
    assert!(
        invoke(&input.to_string())["error"]
            .as_str()
            .unwrap()
            .contains("Cannot expand locally")
    );
}
