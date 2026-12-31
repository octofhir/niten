use super::*;
use std::io::{Cursor, Read};

const URL: &str = "https://example.org/fhir/StructureDefinition/local-patient";
const TERM: &str = "https://example.org/fhir/ValueSet/local";
fn request(fhir: &str) -> Value {
    json!({
        "workspace":{"niten":1,"profiles":[{
            "resourceType":"StructureDefinition","name":"LocalPatient","url":URL,
            "id":"local-patient","status":"draft","type":"Patient","fhirVersion":fhir,
            "kind":"resource","abstract":false,"derivation":"constraint",
            "baseDefinition":"http://hl7.org/fhir/StructureDefinition/Patient",
            "differential":{"element":[{"id":"Patient.name","path":"Patient.name","min":1}]}
        }],"samples":{(URL):[{"resourceType":"Patient","id":"private-patient"}]},
        "terminology":[{"resourceType":"ValueSet","url":TERM,"status":"draft"}]},
        "guide":{"packageId":"org.example.clinical","version":"0.1.0","title":"Clinical",
            "canonical":"https://example.org/fhir/","terminology":[TERM],
            "packages":{"example.external":"1.2.3"},
            "pages":[{"title":"Overview","slug":"index","depth":0,"body":format!("See [[page:details]] and [[resource:{URL}]]")},
                {"title":"Details <safe>","slug":"details","depth":1,"body":format!("# Terms\n- <script> & notes\n- [[resource:{TERM}]]")}
            ]}
    })
}

fn decoded(r: &Value) -> Vec<u8> {
    let bytes = STANDARD.decode(text(&r["contentBase64"])).unwrap();
    assert_eq!(hash(&bytes), r["sha256"]);
    bytes
}

#[test]
fn guide_archive_is_reproducible_and_release_specific() {
    for fhir in ["4.0.1", "5.0.0", "6.0.0-ballot5"] {
        let request = request(fhir);
        let output = export(&request).unwrap();
        assert_eq!(output["sha256"], export(&request).unwrap()["sha256"]);
        let bytes = decoded(&output);
        let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(bytes.as_slice()));
        let mut files = BTreeMap::new();
        for entry in archive.entries().unwrap() {
            let mut entry = entry.unwrap();
            let name = entry.path().unwrap().to_string_lossy().into_owned();
            let mut body = String::new();
            entry.read_to_string(&mut body).unwrap();
            assert!(!body.contains("private-patient"));
            files.insert(name, serde_json::from_str::<Value>(&body).unwrap());
        }
        assert_eq!(files.len(), 5);
        let manifest = &files["package/package.json"];
        assert_eq!(manifest["dependencies"]["example.external"], "1.2.3");
        assert_eq!(
            manifest["dependencies"][format!("hl7.fhir.r{}.core", &fhir[..1])],
            fhir
        );
        assert_eq!(list(&files["package/.index.json"]["files"]).len(), 3);
        let profile = &files["package/StructureDefinition-local-patient.json"];
        assert!(list(&profile["snapshot"]["element"]).len() > 10);
        let ig = &files["package/ImplementationGuide-org.example.clinical.json"];
        let page = &ig["definition"]["page"]["page"][0];
        assert_eq!(page["title"], "Details <safe>");
        let body = if fhir == "4.0.1" {
            assert_eq!(page["nameReference"]["reference"], "#page-details");
            String::from_utf8(STANDARD.decode(text(&ig["contained"][1]["data"])).unwrap()).unwrap()
        } else {
            assert_eq!(page["name"], "details.html");
            text(&page["sourceString"]).to_owned()
        };
        assert!(body.contains("&lt;script&gt; &amp; notes"));
        assert!(body.contains("href=\"ValueSet-local.html\""));
    }
}

#[test]
fn portable_html_and_site_have_only_local_links() {
    let mut req = request("4.0.1");
    req["format"] = json!("site");
    let site = export(&req).unwrap();
    assert_eq!(site["sha256"], export(&req).unwrap()["sha256"]);
    let mut archive = zip::ZipArchive::new(Cursor::new(decoded(&site))).unwrap();
    let files: HashSet<_> = archive
        .file_names()
        .map(|name| name.unwrap().into_owned())
        .collect();
    let href = regex::Regex::new(r#"href="([^"]+)""#).unwrap();
    assert!(files.contains("ValueSet-local.json"));
    for path in &files {
        let mut body = String::new();
        archive
            .by_name(path)
            .unwrap()
            .read_to_string(&mut body)
            .unwrap();
        assert!(!body.contains("private-patient"));
        if path.ends_with(".html") {
            assert!(!body.contains("<script>"));
            for cap in href.captures_iter(&body) {
                assert!(files.contains(&cap[1]), "missing {} on {path}", &cap[1]);
            }
        }
    }
    req["format"] = json!("html");
    let html = String::from_utf8(decoded(&export(&req).unwrap())).unwrap();
    assert!(html.contains("href=\"#page-details\">Details &lt;safe&gt;"));
    assert!(html.contains("href=\"#r0\">LocalPatient"));
    assert!(html.contains("Patient.name") && !html.contains("private-patient"));
    req["guide"]["terminology"] = json!([]);
    for format in ["html", "check", "tgz", "site"] {
        req["format"] = json!(format);
        assert!(
            export(&req)
                .unwrap_err()
                .contains("Unresolved link on page details")
        );
    }
}

#[test]
fn validates_guide_inputs_and_explicit_sample_selection() {
    let req = request("4.0.1");
    for patch in [
        json!({"canonical":"file:///tmp"}),
        json!({"canonical":"https://user:pw@example.org"}),
        json!({"packageId":"../../bad"}),
        json!({"version":"latest"}),
        json!({"packages":{"hl7.fhir.r4.core":"5.0.0"}}),
        json!({"pages":[{"slug":"../foo","title":"A","depth":0,"body":""}]}),
        json!({"pages":[{"slug":"index","title":"A","depth":1,"body":""}]}),
    ] {
        let mut g = req["guide"].clone();
        g.as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        assert!(validate::request(&req, &g).is_err(), "{patch}");
    }
    let mut invalid = req.clone();
    invalid["workspace"]["profiles"][0]["type"] = json!("HumanName");
    assert!(
        export(&invalid)
            .unwrap_err()
            .contains("resource or extension")
    );
    invalid["workspace"]["profiles"][0]["type"] = json!("Patient");
    invalid["workspace"]["profiles"][0]["url"] =
        json!("http://hl7.org/fhir/StructureDefinition/Observation");
    assert!(export(&invalid).unwrap_err().contains("Duplicate profile"));
    let mut dup = req.clone();
    dup["examples"] = json!([{"url":URL,"index":0},{"url":URL,"index":0}]);
    assert!(export(&dup).unwrap_err().contains("Duplicate example"));
    dup["examples"] = json!([{"url":URL,"index":1}]);
    assert!(export(&dup).unwrap_err().contains("existing example"));
}

#[test]
fn checks_report_local_terminology_gaps_without_sample_bodies() {
    let mut req = request("4.0.1");
    req["workspace"] =
        serde_json::from_str(include_str!("../../../examples/device-reading.json")).unwrap();
    req["format"] = json!("check");
    req["guide"]["pages"] = json!([]);
    req["guide"]["terminology"] = json!([]);
    let report = export(&req).unwrap();
    assert_eq!(report["ok"], true);
    assert_eq!(report["exampleCount"], 0);
    assert!(report.get("contentBase64").is_none() && !report.to_string().contains("example-1"));
    let cs = req["workspace"]["terminology"][0]["url"].clone();
    let vs = req["workspace"]["terminology"][1]["url"].clone();
    assert_eq!(report["terminologyWarnings"][0]["url"], vs);
    req["guide"]["terminology"] = json!([vs]);
    assert_eq!(export(&req).unwrap()["terminologyWarnings"][0]["url"], cs);
    req["guide"]["terminology"] = json!([cs, vs]);
    assert_eq!(export(&req).unwrap()["terminologyWarnings"], json!([]));
    req["workspace"]["terminology"][1]["compose"]["include"][0]["version"] = json!("2.1.0");
    assert_eq!(
        export(&req).unwrap()["terminologyWarnings"][0]["reason"],
        "version-mismatch"
    );
}
