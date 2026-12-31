"""A late SUSHI response must not apply after editing or reopening Import."""

from playwright.sync_api import expect, sync_playwright

from browser_server import BrowserServer


with sync_playwright() as pw:
    browser = pw.chromium.launch()
    page = browser.new_page(viewport={"width": 1440, "height": 920})
    page.goto(BrowserServer().url)
    stale = {
        "resourceType": "StructureDefinition",
        "name": "StalePatient",
        "id": "stale",
        "url": "https://example.org/stale",
        "type": "Patient",
        "kind": "resource",
        "derivation": "constraint",
        "status": "draft",
        "baseDefinition": "http://hl7.org/fhir/StructureDefinition/Patient",
        "differential": {"element": []},
    }
    held = []
    page.route("**/api/fsh", lambda route: held.append(route))
    source = "Profile: StalePatient\nParent: Patient"
    launch = page.locator(".panelhead button[title=Import]")
    editor = page.locator("form textarea")
    submit = page.locator("form [type=submit]")
    cancel = page.get_by_role("button", name="Cancel", exact=True)
    for action in ["edit", "cancel", "accept"]:
        launch.click()
        editor.fill(source)
        with page.expect_request("**/api/fsh"):
            submit.click()
        expect(submit).to_be_disabled()
        if action == "cancel":
            cancel.click()
            launch.click()
        expected = source.replace("StalePatient", "NewPatient") if action == "edit" else source
        if action != "accept":
            editor.fill(expected)
        with page.expect_response("**/api/fsh") as response:
            held.pop().fulfill(json={"profiles": [stale]})
        response.value.finished()
        if action == "accept":
            page.get_by_role("button", name="Add to project", exact=True).click()
            expect(editor).not_to_be_visible()
            expect(page.locator(".files")).to_contain_text("StalePatient")
        else:
            expect(submit).to_be_enabled()
            expect(editor).to_have_value(expected)
            cancel.click()
            expect(page.locator(".files")).not_to_contain_text("StalePatient")
    browser.close()
