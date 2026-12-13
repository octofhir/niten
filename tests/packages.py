"""Exercise offline package derivation with a synthetic cache or NITEN_US_CORE=1."""

import json
import os
import shutil
from pathlib import Path
from uuid import uuid4

from browser_server import BrowserServer
from playwright.sync_api import expect, sync_playwright

real = bool(os.getenv("NITEN_US_CORE"))
package = "hl7.fhir.us.core" if real else "example.ig"
parent = "USCorePatientProfile" if real else "ExamplePatient"
url = (
    "http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient"
    if real
    else "https://example.org/StructureDefinition/example-patient"
)
home = Path(".evidence").resolve() / str(uuid4())
if not real:
    cache = home / ".fhir/packages/example.ig#7.0.0/package"
    cache.mkdir(parents=True)
    (cache / "package.json").write_text(
        json.dumps(
            {
                "name": package,
                "version": "7.0.0",
                "fhirVersions": ["4.0.1"],
                "type": "fhir.ig",
                "dependencies": {"hl7.fhir.r4.core": "4.0.1"},
            }
        )
    )
    (cache / "StructureDefinition-example-patient.json").write_text(
        json.dumps(
            {
                "resourceType": "StructureDefinition",
                "name": parent,
                "url": url,
                "id": "example-patient",
                "version": "7.0.0",
                "status": "active",
                "kind": "resource",
                "type": "Patient",
                "derivation": "constraint",
                "baseDefinition": "http://hl7.org/fhir/StructureDefinition/Patient",
                "differential": {
                    "element": [
                        {"id": "Patient.name", "path": "Patient.name", "min": 1}
                    ]
                },
            }
        )
    )

with sync_playwright() as pw:
    browser = pw.chromium.launch()
    if not real:
        os.environ["HOME"] = str(home)
    server = BrowserServer()
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    page.set_default_timeout(8000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(server.url)

    def button(text):
        return page.get_by_role("button", name=text, exact=True).first

    def derive(name):
        page.locator('[title="Browse packages"]').click()
        page.locator("form select").select_option(package + "#7.0.0")
        page.locator("form input[type=search]").fill(parent)
        page.locator(".package-list button").first.click()
        page.get_by_placeholder("ClinicPatient").fill(name)
        button("Create child").click()
        expect(page.locator(".files")).to_contain_text(name)
        expect(page.locator(".files")).not_to_contain_text(parent)

    try:
        derive("RegionalPatient")
        page.get_by_text("View source", exact=False).first.click()
        expect(page.locator(".package-dialog")).to_contain_text("Patient.name")
        page.keyboard.press("Escape")
        page.locator('[title="Patient.name"]').click()
        expect(page.locator("[aria-label=min]")).to_have_value("1")
        page.locator(".trace summary").click()
        expect(page.locator(".trace")).to_contain_text(package + "#7.0.0")
        expect(page.locator(".trace")).to_contain_text('"min": 1')
        page.locator('[title="Patient.birthDate"]').click()
        page.locator("[aria-label=min]").fill("1")
        page.locator("[aria-label=min]").press("Tab")
        button("Saved in SQLite").wait_for()
        with page.expect_response(
            lambda r: (
                r.url.endswith("/api/check")
                and r.request.post_data_json["url"].endswith("regional-patient")
                and any(
                    e["id"] == "Patient.birthDate" and e.get("min") == 1
                    for p in r.request.post_data_json["profiles"]
                    if p["name"] == "RegionalPatient"
                    for e in p["differential"]["element"]
                )
            )
        ) as result:
            button("Validate").click()
        reply = result.value.json()
        assert not reply.get("error"), reply.get("error")
        assert "birthDate" in reply["schema"]["required"], str(reply["schema"])[:400]
        button("Saved in SQLite").wait_for()
        derive("SecondPatient")
        button("Saved in SQLite").wait_for()
        server.stop()
        if not real:
            shutil.rmtree(home)
        server.start()
        page.reload()
        expect(page.locator(".files")).to_contain_text("SecondPatient")
        button("Export").click()
        with page.expect_download() as dl:
            button("Workspace · JSON with examples").click()
        w = json.loads(dl.value.path().read_text())
        assert w["dependencies"][url] == {
            "name": package,
            "version": "7.0.0",
            "core": False,
        }
        assert sum(p["url"] == url for p in w["profiles"]) == 1
        child = next(p for p in w["profiles"] if p["name"] == "RegionalPatient")
        assert child["baseDefinition"] == url + "|7.0.0"
        assert child["differential"]["element"][0]["min"] == 1
        assert not errors, errors
        print(package, "inheritance, validation, reuse and offline recovery OK")
    except Exception:
        print(
            errors,
            page.locator(".package-dialog").all_inner_texts()[-1:][0][-500:]
            if page.locator(".package-dialog").count()
            else "",
        )
        raise
    finally:
        browser.close()
        if home.exists():
            shutil.rmtree(home)
