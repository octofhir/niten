"""End-to-end editor + CLI + Rust checks against synthetic local data."""

import json
import subprocess

from browser_server import BrowserServer
from playwright.sync_api import sync_playwright

url = "https://example.org/fhir/StructureDefinition/demo-patient"
vs = "https://example.org/fhir/ValueSet/demo"
system = "https://example.org/fhir/CodeSystem/demo"
profile = {
    "resourceType": "StructureDefinition",
    "derivation": "constraint",
    "name": "DemoPatient",
    "url": url,
    "id": "demo-patient",
    "status": "draft",
    "kind": "resource",
    "type": "Patient",
    "baseDefinition": "http://hl7.org/fhir/StructureDefinition/Patient",
    "differential": {
        "element": [
            {
                "id": "Patient",
                "path": "Patient",
                "constraint": [
                    {
                        "key": "demo-1",
                        "human": "Expected a local code",
                        "severity": "warning",
                        "expression": f"gender.memberOf('{vs}')",
                    }
                ],
            },
            {
                "id": "Patient.gender",
                "path": "Patient.gender",
                "binding": {"strength": "required", "valueSet": vs},
            },
        ]
    },
}
workspace = {
    "niten": 1,
    "profiles": [profile],
    "samples": {
        url: [{"resourceType": "Patient", "gender": g} for g in ["male", "female"]]
    },
    "terminology": [
        {
            "resourceType": "ValueSet",
            "url": vs,
            "status": "draft",
            "compose": {"include": [{"system": system}]},
        },
        {
            "resourceType": "CodeSystem",
            "url": system,
            "status": "draft",
            "caseSensitive": True,
            "content": "complete",
            "concept": [{"code": "male"}],
        },
    ],
}


def cli(project):
    return json.loads(
        subprocess.check_output(
            ["node", "cli/niten.mjs", "validate"],
            text=True,
            input=json.dumps({"workspace": project, "url": url}),
        )
    )


with sync_playwright() as pw:
    browser = pw.chromium.launch()
    page = browser.new_page(viewport={"width": 1440, "height": 940})
    page.set_default_timeout(6000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    for expected in ["Example failed", "Incomplete checks"]:
        page.goto(BrowserServer().url)
        page.evaluate(
            "(w) => localStorage.setItem('niten.workspace.v1', JSON.stringify(w))",
            workspace,
        )
        page.reload()
        with page.expect_response("**/api/check") as response:
            page.get_by_role("button", name="Validate", exact=True).click()
        data = response.value.json()
        assert data["results"] == cli(workspace)["results"], data
        page.locator("footer button").filter(has_text=expected).wait_for()
        tests = page.locator(".test")
        tests.nth(1).wait_for()
        if workspace["terminology"]:
            assert "Passed" in tests.first.inner_text()
            assert "Expected a local code" in tests.nth(1).inner_text()
            assert "required ValueSet" in tests.nth(1).inner_text()
            assert "passes base, fails profile" in tests.nth(1).inner_text()
            tests.nth(1).locator('[title="Go to Patient.gender"]').click()
            page.get_by_text("Terminology binding", exact=True).wait_for()
            tests.nth(1).locator('[title="Go to Patient"]').click()
            page.get_by_text("FHIRPath invariants", exact=True).wait_for()
        else:
            assert "Incomplete" in tests.first.inner_text()
            assert "Membership not checked" in tests.nth(1).inner_text()
        workspace["terminology"] = []
    assert not errors, errors
    browser.close()
    print(
        "Browser and offline CLI agree on membership, warning severity, missing terminology and parent checks"
    )
