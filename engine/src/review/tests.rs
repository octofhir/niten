use super::*;
use std::slice::from_ref;

fn patient(name: &str) -> Value {
    json!({
        "resourceType":"StructureDefinition","id":name,"name":name,"type":"Patient",
        "status":"draft","kind":"resource","derivation":"constraint","fhirVersion":"4.0.1",
        "baseDefinition":"http://hl7.org/fhir/StructureDefinition/Patient",
        "url":format!("https://example.org/StructureDefinition/{name}"),"differential":{"element":[]}
    })
}

#[test]
fn check_compares_authored_metadata_and_rebuilds_both_inheritance_chains() {
    let mut parent = patient("Parent");
    parent["publisher"] = "Example".into();
    parent["differential"]["extension"] =
        json!([{"url":"https://example.org/extra","valueBoolean":true}]);
    parent["differential"]["element"] =
        json!([{"id":"Patient.name","path":"Patient.name","min":1,"mustSupport":true}]);
    parent["snapshot"] = json!({"element":[{"id":"Patient.name","min":0}]});
    let mut child = patient("Child");
    child["baseDefinition"] = parent["url"].clone();
    let mut compiled = patient("Parent");
    compiled["differential"]["element"] =
        json!([{"id":"Patient.name","path":"Patient.name","mustSupport":true}]);
    let result = fsh::check(
        &[child.clone(), parent],
        &[compiled, child.clone()],
        "4.0.1",
    );
    assert!(result.notes.is_empty(), "{:?}", result.notes);
    let fields = result
        .changes
        .iter()
        .map(|c| (text(&c["layer"]), text(&c["field"])))
        .collect::<Vec<_>>();
    assert_eq!(
        fields,
        [
            ("effective", "min"),
            ("definition", "publisher"),
            ("definition", "differential.extension"),
            ("definition", "min"),
            ("effective", "min")
        ]
    );
    assert_eq!(result.changes[0]["url"], child["url"]);
    assert_eq!(result.changes[0]["before"], 1);
    assert_eq!(result.changes[0]["after"], 0);
}

#[test]
fn compare_only_the_relative_order_of_shared_reslices() {
    let old = vec![
        json!({"id":"Patient.identifier:mrn","slicing":{"ordered":true}}),
        json!({"id":"Patient.identifier:mrn/local"}),
        json!({"id":"Patient.identifier:mrn/official"}),
    ];
    let mut new = old.clone();
    new.insert(1, json!({"id":"Patient.identifier:mrn/extra"}));
    let inserted = rule_changes(&old, &new);
    assert_eq!(inserted.len(), 1);
    assert_eq!(inserted[0]["field"], "element");
    assert!(inserted[0].get("before").is_none());
    new.swap(2, 3);
    let result = rule_changes(&old, &new);
    assert_eq!(result[0]["id"], "Patient.identifier:mrn");
    assert_eq!(result[0]["field"], "sliceOrder");
    assert_eq!(
        result[0]["after"],
        json!([
            "Patient.identifier:mrn/official",
            "Patient.identifier:mrn/local"
        ])
    );
}

#[test]
fn defaults_are_asymmetric_and_missing_ids_never_compare_cleanly() {
    let mut original = patient("Example");
    original["differential"]["element"] = json!([{"id":"Patient","path":"Patient","constraint":[{
        "key":"local-1","expression":"name.exists()","severity":"error","human":"Need a name"
    }]}]);
    let mut output = original.clone();
    output["abstract"] = false.into();
    output["differential"]["element"][0]["constraint"][0]["source"] = original["url"].clone();
    let result = fsh::check(from_ref(&original), from_ref(&output), "4.0.1");
    assert!(result.changes.is_empty(), "{:?}", result.changes);
    let lost = fsh::check(from_ref(&output), from_ref(&original), "4.0.1");
    assert!(
        lost.changes
            .iter()
            .any(|c| c["layer"] == "definition" && c["field"] == "constraint")
    );
    output["differential"]["element"] = json!([{"id":"Patient"},{"id":"Patient"}]);
    let invalid = fsh::check(from_ref(&original), from_ref(&output), "4.0.1");
    assert!(invalid.notes[0].contains("unique element IDs"));
}

#[test]
fn plain_edits_preserve_crlf_bom_comments_and_shared_files() {
    let mut profile = patient("Clinic");
    profile["differential"]["element"] =
        json!([{"id":"Patient.birthDate","path":"Patient.birthDate","min":1,"max":"1"}]);
    let source = "\u{feff}Profile: Clinic\r\nParent: Patient\r\n* insert Shared\r\n* birthDate 1..1 // on admission\r\n\r\n";
    let updated = source.replace("1..1 //", "1..1 MS //");
    let mut input = json!({
        "profiles":[profile],"canonical":"https://example.org/new","files":[{"name":"generated.fsh","text":"generated"}],
        "original":{"canonical":"https://example.org","files":[
            {"name":"shared.fsh","text":"RuleSet: Shared\r\n* name MS\r\n"},
            {"name":"patient.fsh","text":source}
        ]}
    });
    let compile = |req: &Value| {
        let mut p = profile.clone();
        assert_eq!(req["canonical"], "https://example.org");
        if req["files"][1]["text"] == updated {
            p["differential"]["element"][0]["mustSupport"] = true.into();
        }
        Ok(json!({"profiles":[p],"warnings":[]}))
    };
    let original = source::review_with(&input, compile).unwrap();
    assert_eq!(original["mode"], "original");
    assert_eq!(original["files"], input["original"]["files"]);
    input["profiles"][0]["differential"]["element"][0]["mustSupport"] = true.into();
    let result = source::review_with(&input, compile).unwrap();
    assert_eq!(result["mode"], "updated", "{result}");
    assert_eq!(result["files"][0], input["original"]["files"][0]);
    assert_eq!(result["files"][1]["text"], updated);
    assert_eq!(input["original"]["files"][1]["text"], source);

    // Recompiling the patch still yields old rules. Report a lossy draft
    // instead of presenting a candidate whose text only looks correct.
    let fallback = source::review_with(&input, |_| Ok(json!({"profiles":[profile]}))).unwrap();
    assert_eq!(fallback["mode"], "generated");
    assert_eq!(fallback["files"], input["files"]);
    assert!(
        list(&fallback["changes"])
            .iter()
            .any(|c| c["field"] == "mustSupport")
    );
    let failed = source::review_with(&input, |_| {
        Ok(json!({"diagnostics":[{"line":3,"message":"Unknown path"}]}))
    })
    .unwrap();
    assert_eq!(failed["diagnostics"][0]["line"], 3);
    assert!(failed.get("mode").is_none());
}

#[test]
fn edit_bounds_and_insert_new_rule_before_next_definition() {
    let mut p = patient("Local");
    p["differential"]["element"] = json!([
        {"id":"Patient.name","path":"Patient.name","min":1,"max":"2","mustSupport":true},
        {"id":"Patient.active","path":"Patient.active","mustSupport":true},
    ]);
    let changes = ["min", "max", "element"].map(|field| {
        json!({"url":p["url"],"layer":"definition",
        "field":field,"id":if field=="element" {"Patient.active"} else {"Patient.name"}})
    });
    let patch = |source: &str| source::patch(&[json!({"text":source})], &changes, from_ref(&p));
    let result =
        patch("Profile: Local\n* name 0..* // may repeat\n\nRuleSet: X\n* name MS").unwrap();
    assert_eq!(
        result[0]["text"],
        "Profile: Local\n* name 1..2 MS // may repeat\n* active MS\n\nRuleSet: X\n* name MS"
    );
    assert!(patch("Profile: Local\n* name 0..*\n* name MS").is_none());
    assert!(patch("Profile: Local\n/* text */\n* name 0..*").is_none());
}
