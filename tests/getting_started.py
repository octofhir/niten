"""First run, isolated practice, clean authoring and recovery with a real local server."""

import json
import os
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from browser_server import BrowserServer


def snapshot(page, server):
    response = page.request.post(server.url + "api/workspace/read", data={"fhirVersion": "4.0.1"},
                                 headers={"Origin": server.url[:-1]})
    assert response.ok, response.text()[:300]
    return response.json()


def exercise(page, clean):
    dialog = page.get_by_role("dialog")
    button = lambda label: dialog.get_by_role("button", name=label, exact=True)
    expect(dialog).to_contain_text("Nothing is saved")
    expect(dialog.locator("summary").first).to_contain_text("Passed", timeout=20000)
    button("Patient.identifier.system").click()
    expect(dialog).to_contain_text("Select use to continue")
    button("Patient.identifier.use").click()
    expect(dialog.get_by_role("combobox", name="Minimum")).to_have_value("0")
    dialog.get_by_role("combobox", name="Minimum").select_option("1")
    expect(dialog.locator("summary").first).to_contain_text("New failure", timeout=20000)
    expect(dialog.locator("summary").last).to_contain_text("Already failing")
    expect(dialog).to_contain_text("* identifier.use 1..")
    assert dialog.evaluate("d => d.scrollWidth <= d.clientWidth")
    dialog.locator("summary").first.click()
    expect(dialog.locator("details").first).to_contain_text("Required element 'use' is missing")
    assert json.loads(dialog.locator("pre").first.text_content())["identifier"][0]["value"] == "P001"
    button("Undo rule change").click()
    expect(dialog).to_contain_text("Example 1 passes again", timeout=20000)
    expect(dialog.locator("summary").first).to_contain_text("Passed")
    expect(dialog).not_to_contain_text("* identifier.use")
    button("Open field in editor" if clean else "Back to editor").click()
    expect(dialog).to_have_count(0)


def check(browser):
    server = BrowserServer()
    errors, requests = [], []
    page = browser.new_page(viewport={"width": 1440, "height": 910})
    page.set_default_timeout(12000)
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda request: requests.append(request))
    hit = lambda label: page.get_by_role("button", name=label, exact=True).click()
    welcome = page.get_by_role("region", name="Welcome to Niten")
    dialog = page.get_by_role("dialog")
    try:
        page.goto(server.url)
        expect(welcome).to_contain_text("incomplete on purpose")
        expect(page.locator("footer")).to_contain_text("1 of 2 examples passed", timeout=20000)
        hit("Open a guide")
        expect(dialog).to_have_attribute("aria-label", "Open IG folder")
        hit("Close")
        hit("Import files")
        expect(page.get_by_label("File contents")).to_be_visible()
        page.keyboard.press("Escape")
        hit("Try a rule")
        exercise(page, True)
        expect(welcome).to_have_count(0)
        expect(page.locator("#selected-element .treeitem")).to_have_attribute("title", "Patient.identifier.use")
        expect(page.get_by_label("min", exact=True)).to_have_value("0")
        expect(page.locator(".dock .test").first).to_contain_text("Passed")
        assert snapshot(page, server)["revision"] == 0
        assert not page.evaluate("localStorage.getItem('niten.workspace.v1')")
        assert not [r.url for r in requests if not r.url.startswith(server.url) or
                    r.url.endswith(("/workspace/save", "/fsh/prepare"))]

        page.reload()
        hit("Getting started")
        expect(welcome).to_have_count(0)
        hit("Create a profile")
        expect(dialog).to_have_attribute("aria-label", "Start a profile")
        expect(dialog.locator("select")).to_have_value("Patient")
        expect(dialog.locator('option', has_text="CorePatient")).to_have_count(0)
        dialog.get_by_label("Name", exact=True).fill("Clinic Observation")
        expect(dialog.locator(".profile-name-preview")).to_contain_text("ClinicObservation")
        dialog.get_by_role("combobox", name="Base resource").select_option("Observation")
        dialog.get_by_label("Canonical URL").fill("https://example.org/StructureDefinition/clinic-observation")
        hit("Create")
        expect(page.locator("header .save")).to_have_text("Saved in SQLite")
        saved = snapshot(page, server)
        profile, = saved["workspace"]["profiles"]
        assert profile["name"] == "ClinicObservation" and profile["type"] == "Observation"
        assert saved["workspace"]["samples"] == {profile["url"]: []}
        assert saved["revision"] == 1
        assert profile["title"] == "Clinic Observation"
        hit("Validate")
        hit("Add examples")
        expect(dialog.locator("textarea")).to_have_value("[]")
        page.keyboard.press("Escape")

        # Replay cannot touch a saved user's profile, selected element or history.
        page.reload()
        page.locator('.treeitem[title="Observation.status"]').click()
        expect(welcome).to_have_count(0)
        page.set_viewport_size({"width": 375, "height": 680})
        hit("Getting started")
        dialog.get_by_role("button", name="Try a rule").click()
        exercise(page, False)
        expect(page.locator(".inspector h1")).to_have_text("status")
        assert snapshot(page, server) == saved
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        hit("Getting started")
        hit("Create a profile")
        expect(dialog).to_have_attribute("aria-label", "New profile")
        expect(dialog.locator("select")).to_contain_text("ClinicObservation")
        page.keyboard.press("Escape")

        for tag in ("R5", "R6"):
            page.goto(server.url + "?release=" + tag)
            hit("Getting started")
            hit("Try a rule")
            expect(dialog).to_contain_text("FHIR " + tag)
            exercise(page, True)

        page.goto(server.url + "?release=R4")
        expect(page.locator("header .save")).to_have_text("Saved in SQLite")
        assert snapshot(page, server) == saved
        page.set_viewport_size({"width": 1360, "height": 860})
        hit("Check FSH")
        expect(dialog.get_by_role("group", name="FHIR R4 definitions needed to check FSH")).to_be_visible(timeout=20000)
        assert not [r for r in requests if r.url.endswith("/fsh/prepare")]
        assert not errors, errors
    finally:
        page.close()
        server.close()


def recovery(browser):
    server = BrowserServer()
    page = browser.new_page(viewport={"width": 375, "height": 680})
    page.set_default_timeout(12000)
    hit = lambda label: page.get_by_role("button", name=label, exact=True).click()
    try:
        page.goto(server.url)
        hit("Dismiss welcome")
        page.reload()
        expect(page.locator("header .version")).to_be_visible()
        expect(page.locator(".welcome")).to_have_count(0)
        expect(page.locator("footer")).to_contain_text("1 of 2 examples passed", timeout=20000)
        page.route("**/api/check", lambda route: route.fulfill(json={"error": "Temporarily unavailable"}), times=1)
        hit("Getting started")
        hit("Try a rule")
        expect(page.get_by_role("alert")).to_contain_text("Practice paused")
        hit("Retry check")
        expect(page.locator("dialog summary").first).to_contain_text("Passed", timeout=20000)
        page.keyboard.press("Escape")
        expect(page.get_by_role("dialog")).to_have_count(0)
        assert snapshot(page, server)["revision"] == 0

        page.route("**/api/workspace/read", lambda route: route.abort(), times=1)
        page.reload()
        hit("Review saving")
        expect(page.get_by_role("alert")).to_contain_text("unavailable")
        hit("Retry save")
        expect(page.locator(".save-notice")).to_have_count(0)
        assert snapshot(page, server)["revision"] == 0
        page.goto(server.url + "?release=unknown")
        expect(page.get_by_role("alert")).to_contain_text("Choose a FHIR release")
        page.get_by_role("link", name="R4 · 4.0.1").click()
        expect(page.locator("header .version")).to_be_visible()
        page.goto(server.url + "?ig=expired")
        expect(page.get_by_role("alert")).to_contain_text("Reopen your guide")
        page.get_by_role("link", name="Choose an IG folder").click()
        expect(page.get_by_role("dialog")).to_have_attribute("aria-label", "Open IG folder")
        expect(page.get_by_role("button", name="Choose folder")).to_be_visible()
        expect(page.get_by_role("alert")).to_have_count(0)
    finally:
        page.close()
        server.close()


with tempfile.TemporaryDirectory() as root, sync_playwright() as pw:
    # Only the server gets an empty package cache. No registry or compiler setup.
    browser = pw.chromium.launch()
    os.environ.update(HOME=root, USERPROFILE=root, NITEN_PACKAGE_CACHE=str(Path(root) / "cache"))
    try:
        check(browser)
        recovery(browser)
    finally:
        browser.close()
    print("Offline onboarding, real checks, clean profile, replay and startup recovery passed")
