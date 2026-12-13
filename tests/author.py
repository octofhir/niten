"""Run with python3 tests/author.py."""

import json
import subprocess

from browser_server import BrowserServer
from playwright.sync_api import sync_playwright


def check(page):
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on(
        "console",
        lambda e: errors.append(e.text) if e.type in ("error", "warning") else None,
    )
    # This suite isolates the editor from validation and never contacts a terminology server.
    page.route(
        "**/api/check", lambda route: route.fulfill(json={"errors": [], "examples": []})
    )
    page.goto(BrowserServer().url)
    page.set_default_timeout(3500)
    page.on("dialog", lambda dialog: dialog.accept())
    form = page.locator("form")

    def button(label):
        (form if form.count() else page).get_by_role(
            "button", name=label, exact=True
        ).first.click()

    def field(name):
        return form.locator('[name="' + name + '"]')

    def saved():
        cached = json.loads(page.evaluate('localStorage.getItem("niten.workspace.v1")'))
        cached.pop("sqliteRevision", None)
        return cached

    def rule(path):
        return next(
            e
            for e in saved()["profiles"][0]["differential"]["element"]
            if e["id"] == path
        )

    def library():
        button("Clinical Core")
        button("Terminology")

    def load(data):
        button("Import JSON")
        field("json").fill(json.dumps(data))
        form.get_by_role("button", name="Import", exact=True).click()

    system = "https://example.org/fhir/CodeSystem/visit"
    cs = {
        "resourceType": "CodeSystem",
        "name": "VisitCodes",
        "status": "active",
        "url": system,
        "content": "complete",
        "concept": [
            {"code": "root", "concept": [{"code": "return", "display": "Follow up"}]}
        ],
    }
    vs = {
        "resourceType": "ValueSet",
        "name": "VisitTypes",
        "status": "active",
        "url": "https://example.org/fhir/ValueSet/visits",
        "expansion": {
            "timestamp": "2026-01-01T00:00:00Z",
            "contains": [
                {"abstract": True, "contains": [{"system": system, "code": "return"}]}
            ],
        },
    }
    library()
    button("Terminology server")
    assert field("mode").input_value() == "local"
    field("mode").select_option("custom")
    for uri in [
        "http://example.org/fhir",
        "https://x:y@example.org/fhir",
        "https://example.org/fhir?key=1",
        "https://example.org/fhir#fragment",
    ]:
        field("server").fill(uri)
        button("Apply")
        assert form.get_by_role("alert").is_visible(), uri
    field("server").fill("http://[::1]:9000/fhir/")
    button("Apply")
    assert "http://[::1]:9000/fhir" in form.inner_text()
    button("Terminology server")
    assert field("mode").input_value() == "custom"
    field("mode").select_option("local")
    button("Apply")
    assert "Local only" in form.inner_text()
    button("Terminology server")
    field("mode").select_option("preset")
    assert "synthetic examples only" in form.inner_text()
    button("Back")
    assert "Local only" in form.inner_text()
    button("Terminology server")
    field("mode").select_option("preset")
    button("Apply")
    assert "https://tx.fhir.org/r4" in form.inner_text()
    load(
        {
            "resourceType": "Bundle",
            "type": "collection",
            "entry": [{"resource": r} for r in [cs, vs]],
        }
    )
    form.get_by_text("VisitCodes", exact=True).click()
    assert "return · Follow up" in form.inner_text()
    assert saved()["terminology"] == [cs, vs]
    load(vs)
    assert "Duplicate" in form.get_by_role("alert").inner_text()
    button("Back")
    load(
        {
            **vs,
            "url": vs["url"] + "2",
            "expansion": None,
            "compose": {"include": [{"system": system, "filter": [{"op": "="}]}]},
        }
    )
    assert "filter" in form.get_by_role("alert").inner_text()
    assert saved()["terminology"] == [cs, vs]
    button("Back")
    button("Done")
    page.locator('[title="Patient.gender"]').click()
    button("Binding")
    button("Edit binding")
    field("description").fill("Local codes")
    field("local").select_option(vs["url"])
    assert field("vs").input_value() == vs["url"]
    button("Manage terminology")
    button("New value set")
    field("name").fill("VisitMode")
    field("system").fill(system)
    field("codes").fill("office | Office\noffice | Duplicate")
    button("Create")
    assert "Duplicate code" in form.get_by_role("alert").inner_text()
    field("codes").fill("office | Office\nhome | Home")
    button("Create")
    assert field("description").input_value() == "Local codes"
    assert field("vs").input_value().endswith("/visit-mode")
    button("Apply")
    assert (
        rule("Patient.gender")["binding"]["valueSet"]
        == saved()["terminology"][2]["url"]
    )
    assert saved()["terminology"][2]["compose"]["include"][0]["concept"][1] == {
        "code": "home",
        "display": "Home",
    }
    print("Terminology, hierarchy, duplicate handling and binding OK")
    page.locator('[title="Patient.birthDate"]').click()
    button("Invariants")
    button("Add invariant")
    field("key").fill("pat-10")
    field("human").fill("Birth date cannot be in the future")
    field("expression").fill("$this <= today()")
    field("severity").select_option("warning")
    button("Apply")
    assert rule("Patient.birthDate")["constraint"][0]["severity"] == "warning"
    button("Add invariant")
    field("key").fill("pat-10")
    field("human").fill("Another rule")
    field("expression").fill("true")
    button("Apply")
    assert "already in use" in form.get_by_role("alert").inner_text()
    button("Cancel")
    button("Edit")
    assert field("key").input_value() == "pat-10"
    assert field("severity").input_value() == "warning"
    field("key").fill("pat-11")
    field("expression").fill("$this <= today() and $this.exists()")
    field("severity").select_option("error")
    button("Apply")
    button("Edit")
    field("human").fill("Updated message")
    button("Apply")
    assert rule("Patient.birthDate")["constraint"] == [
        {
            "key": "pat-11",
            "severity": "error",
            "human": "Updated message",
            "expression": "$this <= today() and $this.exists()",
        }
    ]
    assert "tx.fhir.org" not in json.dumps(saved())
    print("Constraint creation, editing and duplicate detection OK")
    page.reload()
    library()
    assert "VisitMode" in form.inner_text()
    assert "Local only" in form.inner_text()
    print("Server selection, URL validation and session reset OK")
    button("Remove VisitCodes")
    assert saved()["terminology"][0] == vs
    button("Done")
    project = {"niten": 1, **saved()}
    url = project["profiles"][0]["url"]
    project["samples"] = {url: [{"resourceType": "Patient", "id": "synthetic-example"}]}
    library()
    button("Remove VisitTypes")
    button("Done")
    button("Clinical Core")
    form.get_by_role("button", name="Import", exact=True).click()
    form.locator("textarea").fill(json.dumps(project))
    form.get_by_role("button", name="Import", exact=True).click()
    assert saved()["terminology"] == project["terminology"]
    print("Reload, removal and project restore OK")
    before = saved()
    assert before["samples"] == project["samples"]
    button("Export")
    with page.expect_download() as exported:
        button("Agent input · no examples")
    assert exported.value.suggested_filename == "niten-input.json"
    text = exported.value.path().read_text()
    assert json.loads(text) == {"workspace": {**project, "samples": {}}, "url": url}
    assert saved() == before
    subprocess.run(
        ["node", "cli/niten.mjs", "inspect"],
        input=text,
        text=True,
        capture_output=True,
        check=True,
    )
    page.keyboard.press("Escape")
    print("Agent export and local inspect CLI OK")
    page.locator('[title="Patient.gender"]').click()
    button("Rules")
    button("Fixed / pattern")
    field("mode").select_option("pattern")
    field("value").fill("female")
    button("Apply")
    button("Fixed / pattern")
    assert field("mode").input_value() == "pattern"
    assert field("value").input_value() == "female"
    button("Cancel")
    page.locator(".file").filter(has_text="VitalSigns").first.click()
    page.locator('[title="Observation.subject"]').click()
    button("Rules")
    button("Restrict types")
    initial = field("target").input_value()
    assert initial == saved()["profiles"][0]["url"]
    other = "http://hl7.org/fhir/StructureDefinition/Group"
    field("target").fill(other)
    field("workspace-target").select_option(initial)
    button("Apply")
    button("Restrict types")
    assert field("target").input_value().splitlines() == [other, initial]
    button("Apply")
    subject = next(
        e
        for e in saved()["profiles"][1]["differential"]["element"]
        if e["id"] == "Observation.subject"
    )
    assert subject["type"][0]["targetProfile"] == [other, initial]
    print("Pattern value and multiple reference targets OK")
    button("Clinical Core")
    button("New extension")
    form.locator("input").nth(0).fill("VisitCategory")
    form.locator("input").nth(1).fill("Patient, Observation")
    button("Create")
    assert saved()["profiles"][-1]["context"] == [
        {"type": "element", "expression": "Patient"},
        {"type": "element", "expression": "Observation"},
    ]
    print("Multiple extension contexts OK")
    library()
    complex_set = {
        "resourceType": "ValueSet",
        "name": "RefVisits",
        "status": "active",
        "url": "https://example.org/fhir/ValueSet/reference-visits",
        "compose": {
            "include": [{"valueSet": [vs["url"]]}],
            "exclude": [
                {
                    "system": system,
                    "filter": [{"property": "concept", "op": "is-a", "value": "root"}],
                }
            ],
        },
    }
    load(complex_set)
    form.get_by_text("RefVisits", exact=True).click()
    assert "complete code systems" in form.inner_text()
    assert saved()["terminology"][-1] == complex_set
    print("Compose references, filters and exclusions OK")
    assert not errors, errors[:2]


if __name__ == "__main__":
    with sync_playwright() as p:
        browser = p.chromium.launch()
        try:
            check(browser.new_page(viewport={"width": 1440, "height": 920}))
        finally:
            browser.close()
