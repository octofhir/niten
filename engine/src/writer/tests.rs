use super::*;

fn profile(name: &str, kind: &str, rules: Value) -> Value {
    json!({
        "resourceType":"StructureDefinition","name":name,"type":kind,
        "url":format!("https://example.org/StructureDefinition/{name}"),
        "baseDefinition":format!("http://hl7.org/fhir/StructureDefinition/{kind}"),
        "differential":{"element":rules}
    })
}

fn render(profiles: &[Value]) -> String {
    let output = generate(profiles, &Value::Null, None).unwrap();
    assert_eq!(output["issues"], json!([]), "{output}");
    text(&output["text"]).into()
}

#[test]
fn quotes_root_rules_one_sided_bounds_and_fixed_vs_pattern() {
    let p = profile(
        "Demo",
        "Patient",
        json!([
            {"id":"Patient.name","min":1,"mustSupport":true},
            {"id":"Patient","short":"A \"name\"","definition":"Line 1\nLine 2"},
            {"id":"Patient.photo","max":"0"},
            {"id":"Patient.birthDate","mustSupport":false},
            {"id":"Patient.gender","fixedCode":"female","binding":{"strength":"required","valueSet":"https://example.org/set"}},
            {"id":"Patient.active","patternBoolean":false},
            {"id":"Patient.maritalStatus","patternCodeableConcept":{"coding":[{"code":"S"}]}},
            {"id":"Patient.deceased[x]","fixedBoolean":true}
        ]),
    );
    assert_eq!(
        render(&[p]),
        concat!(
            "Profile: Demo\nParent: Patient\n* ^url = \"https://example.org/StructureDefinition/Demo\"\n",
            "* . ^short = \"A \\\"name\\\"\"\n* . ^definition = \"Line 1\\nLine 2\"\n",
            "* name 1.. MS\n* photo ..0\n* birthDate ^mustSupport = false\n",
            "* gender from https://example.org/set (required)\n* gender = #female (exactly)\n",
            "* active = false\n* maritalStatus ^patternCodeableConcept.coding[0].code = #S\n",
            "* deceased[x] ^fixedBoolean = true\n"
        )
    );
}

#[test]
fn parent_and_slice_order_preserve_the_two_must_support_rules() {
    let base = profile(
        "Base",
        "Patient",
        json!([
            {"id":"Patient.identifier:mrn.value","mustSupport":true},
            {"id":"Patient.identifier.value","min":1,"mustSupport":true},
            {"id":"Patient.identifier:mrn","sliceName":"mrn","max":"1"},
            {"id":"Patient.identifier","slicing":{"discriminator":[{"type":"value","path":"system"}],"ordered":false,"rules":"open"}}
        ]),
    );
    let mut child = profile(
        "Child",
        "Patient",
        json!([
            {"id":"Patient.identifier:mrn","mustSupport":true},
            {"id":"Patient.identifier:mrn/official","min":1,"max":"1"},
            {"id":"Patient.identifier:mrn/official.use","fixedCode":"official"}
        ]),
    );
    child["baseDefinition"] = base["url"].clone();
    let fsh = render(&[base, child]);
    assert_eq!(fsh.matches("identifier contains mrn").count(), 1);
    let mut result = fsh.as_str();
    for line in [
        "* identifier ^slicing.discriminator[0].path = \"system\"",
        "* identifier ^slicing.ordered = false",
        "* identifier ^slicing.rules = #open",
        "* identifier contains mrn 0..1",
        "* identifier[mrn].value MS",
        "* identifier.value MS",
        "Profile: Child\nParent: Base",
        "* identifier[mrn] MS",
        "* identifier[mrn] contains official 1..1",
        "* identifier[mrn][official].use = #official (exactly)",
    ] {
        result = result
            .split_once(line)
            .unwrap_or_else(|| panic!("missing {line} in {result}"))
            .1;
    }
    assert_eq!(path_of("Patient"), ".");
    assert_eq!(
        path_of("Patient.identifier:mrn/a/b.value"),
        "identifier[mrn][a][b].value"
    );
    assert_eq!(
        path_of("Observation.value[x]:valueQuantity/pressure.unit"),
        "valueQuantity[pressure].unit"
    );
}

#[test]
fn package_references_keep_urls_and_selection_controls_the_loss_report() {
    let mut pinned = profile("Pinned", "Patient", json!([]));
    pinned["unknown"] = "external".into();
    pinned["version"] = "1.0".into();
    let mut p = profile(
        "Local",
        "Patient",
        json!([
            {"id":"Patient.identifier:mrn","slicing":{"discriminator":[{"type":"value","path":"use","extra":42}]}},
            {"id":"Patient.identifier:mrn/local.value","unknown":"Unsupported\n* photo 0..0"}
        ]),
    );
    p["baseDefinition"] = format!("{}|1.0", text(&pinned["url"])).into();
    p["text"] = json!({"status":"generated"});
    let other = profile(
        "Panel",
        "Observation",
        json!([{"id":"Observation.code","binding":{"strength":"invalid"}}]),
    );
    let dependencies = json!({(text(&pinned["url"])) : {"name":"sample.guide","version":"1.0"}});
    let profiles = [pinned, p.clone(), other];
    let result = generate(&profiles, &dependencies, None).unwrap();
    let fsh = text(&result["text"]);
    assert!(!fsh.contains("Profile: Pinned") && !fsh.contains("\n* photo"));
    assert!(fsh.contains("Parent: https://example.org/StructureDefinition/Pinned\n"));
    assert!(
        fsh.contains("* ^baseDefinition = \"https://example.org/StructureDefinition/Pinned|1.0\"")
    );
    assert_eq!(fsh.matches("// Unsupported").count(), 4);
    assert_eq!(
        result["issues"][1],
        json!({"id":"Patient.identifier:mrn","field":"slicing.discriminator[0].extra","value":42,"url":p["url"]})
    );
    let selected = generate(&profiles, &dependencies, p["url"].as_str()).unwrap();
    assert_eq!(list(&selected["issues"]), &list(&result["issues"])[..3]);
    assert!(generate(&profiles, &dependencies, Some("missing")).is_err());
}

#[test]
fn nested_metadata_contexts_choices_and_versioned_targets() {
    let mut extension = profile(
        "Alias",
        "Extension",
        json!([
            {"id":"Extension.url","fixedUri":"https://example.org/alias"},
            {"id":"Extension.value[x]","min":1,"type":[{"code":"string"}]}
        ]),
    );
    extension["context"] = json!([
        {"type":"element","expression":"Observation.value[x]"},
        {"type":"extension","expression":"https://example.org/outer"}
    ]);
    extension["contextInvariant"] = json!(["true"]);
    let mut p = profile(
        "Example",
        "Patient",
        json!([
            {"id":"Patient.extension:alias","type":[{"code":"Extension","profile":[extension["url"]]}],"min":0,"max":"1"}
        ]),
    );
    p["version"] = "1.2".into();
    p["contact"] = json!([{"telecom":[{"system":"email","value":"test@example.org"}]}]);
    let o = profile(
        "Panel",
        "Observation",
        json!([
            {"id":"Observation.subject","type":[{"code":"Reference","targetProfile":[
                "https://example.org/StructureDefinition/Example|1.2","http://hl7.org/fhir/StructureDefinition/Group"
            ],"aggregation":["contained"],"versioning":"specific"}]},
            {"id":"Observation.value[x]","type":[{"code":"Quantity","profile":["http://hl7.org/fhir/StructureDefinition/SimpleQuantity"]},{"code":"string"}]}
        ]),
    );
    let fsh = render(&[p, o, extension]);
    for rule in [
        "* ^contact[0].telecom[0].system = #email",
        "* extension contains Alias named alias 0..1",
        "* subject only Reference(Example or Group)",
        "* subject ^type[0].aggregation[0] = #contained",
        "* subject ^type[0].versioning = #specific",
        "* subject ^type[0].targetProfile[0] = \"https://example.org/StructureDefinition/Example|1.2\"",
        "* value[x] only SimpleQuantity or string",
        "Extension: Alias\nParent: Extension",
        "* ^context[1].type = #extension",
        "* ^contextInvariant[0] = \"true\"",
        "* value[x] only string",
    ] {
        assert!(fsh.contains(rule), "{rule} in {fsh}")
    }
}

#[test]
fn invariant_namespace_is_shared_but_conflicts_never_replace_the_first_declaration() {
    let invariant = json!({"key":"p-1","human":"Need a name","expression":"name.exists()","severity":"warning"});
    let a = profile(
        "A",
        "Patient",
        json!([{"id":"Patient","constraint":[invariant]}]),
    );
    let b = profile(
        "B",
        "Patient",
        json!([{"id":"Patient.name","constraint":[invariant]}]),
    );
    let mut c = profile(
        "C",
        "Patient",
        json!([{"id":"Patient","constraint":[invariant]}]),
    );
    c["differential"]["element"][0]["constraint"][0]["expression"] = "active.exists()".into();
    let result = generate(&[a, b, c], &Value::Null, None).unwrap();
    let fsh = text(&result["text"]);
    assert_eq!(fsh.matches("Invariant: p-1").count(), 1);
    assert_eq!(fsh.matches("obeys p-1").count(), 2);
    assert!(fsh.ends_with("Severity: #warning\nExpression: \"name.exists()\"\n"));
    assert_eq!(result["issues"][0]["field"], "constraint");
}

#[test]
fn r5_and_r6_additional_binding_and_mixed_release_rejection() {
    let legacy = profile("Legacy", "Patient", json!([]));
    assert!(!render(std::slice::from_ref(&legacy)).contains("fhirVersion"));
    for release in ["5.0.0", "6.0.0-ballot5"] {
        let mut p = profile(
            "Example",
            "Patient",
            json!([
                {"id":"Patient.gender","mustHaveValue":true,"binding":{"valueSet":"https://example.org/vs","strength":"required",
                    "additional":[{"purpose":"candidate","valueSet":"https://example.org/extra"}]}}
            ]),
        );
        p["fhirVersion"] = release.into();
        p["baseDefinition"] =
            format!("http://hl7.org/fhir/StructureDefinition/Patient|{release}").into();
        let result = generate(std::slice::from_ref(&p), &Value::Null, None).unwrap();
        let fsh = text(&result["text"]);
        assert!(fsh.contains("Parent: Patient\n"));
        assert!(fsh.contains(&format!("* ^fhirVersion = #{release}")));
        assert!(fsh.contains("* gender ^binding.additional[0].purpose = #candidate"));
        assert_eq!(result["issues"][0]["field"], "mustHaveValue");
        assert!(
            generate(&[legacy.clone(), p], &Value::Null, None)
                .unwrap_err()
                .contains("different FHIR releases")
        );
    }
}

#[test]
fn malformed_repeats_and_unknown_complex_values_stay_in_comments() {
    let p = profile(
        "Demo",
        "Patient",
        json!([{
            "id":"Patient.identifier","constraint":{"key":"invalid"},
            "slicing":{"discriminator":{"path":"system"},"ordered":"false"},
            "type":[{"code":"Identifier","profile":"https://example.org/bad"}],
            "fixedIdentifier":{"value":"ok","invalid-field":"oops"},
            "alias":["one\n* photo ..0"]
        }]),
    );
    let result = generate(&[p], &Value::Null, None).unwrap();
    let issues = list(&result["issues"]);
    assert_eq!(issues.len(), 6);
    assert_eq!(
        issues[..4]
            .iter()
            .map(|r| text(&r["field"]))
            .collect::<Vec<_>>(),
        [
            "slicing.discriminator",
            "slicing.ordered",
            "type.profile",
            "constraint"
        ]
    );
    let fsh = text(&result["text"]);
    assert!(!fsh.contains("^fixedIdentifier.value") && !fsh.contains("\n* photo"));
}

#[test]
fn bad_release_and_unexpandable_rules_cannot_generate_silent_success() {
    let mut p = profile(
        "Example",
        "Patient",
        json!([
            {"id":format!("Patient.identifier:mrn{}","/child".repeat(65)),"mustSupport":true},
            {"id":"Patient.name","min":1.0,"max":"1"},
            {"id":"Patient.name\n* photo ..0","mustSupport":true}
        ]),
    );
    let output = generate(std::slice::from_ref(&p), &Value::Null, None).unwrap();
    assert_eq!(list(&output["issues"]).len(), 2);
    assert!(text(&output["text"]).contains("* name 1..1\n"));
    assert!(!text(&output["text"]).contains("\n* photo"));
    p["fhirVersion"] = 42.into();
    assert!(
        generate(&[p], &Value::Null, None)
            .unwrap_err()
            .contains("Unsupported FHIR")
    );
}
