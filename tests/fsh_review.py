"""Real Maki, optional SUSHI comparison, untouched originals and safe draft export."""

import json
from pathlib import Path
from zipfile import ZipFile

from browser_server import BrowserServer
from playwright.sync_api import expect, sync_playwright


with sync_playwright() as pw:
    server = BrowserServer()
    browser = pw.chromium.launch()
    page = browser.new_page(viewport={"width": 1380, "height": 920})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("console", lambda msg: errors.append(msg.text) if msg.type == "warning" else None)
    page.goto(server.url)
    button = lambda name: page.get_by_role("button", name=name, exact=True)
    dialog = page.get_by_role("dialog")
    content = page.get_by_label("File contents")
    reference = page.get_by_label("SUSHI output JSON")

    def original():
        with page.expect_download() as event:
            dialog.get_by_role("button", name="Original ·", exact=False).click()
        return event.value.path()

    def open_import():
        page.locator(".panelhead button[title=Import]").click()

    def workspace():
        return page.evaluate("JSON.parse(localStorage.getItem('niten.workspace.v1'))")

    def assert_fit():
        assert dialog.evaluate("el => el.scrollWidth <= el.clientWidth")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")

    # Simulate a fresh machine and an interrupted download without contacting HL7.
    # A local retry uses the real package in the isolated test home.
    downloads = []

    def prepare(route):
        downloads.append(route.request.post_data_json)
        if len(downloads) == 1:
            route.fulfill(json={"error": "The download was interrupted."})
        else:
            route.fulfill(json={"ready": True})

    page.route("**/api/fsh/prepare", prepare)
    page.route("**/api/fsh", lambda route: route.fulfill(json={"needsCore": True}), times=1)
    page.set_viewport_size({"width": 375, "height": 650})
    page.get_by_role("button", name="Explorer", exact=True).click()
    open_import()
    source = "Profile: Broken\nParent: Patient\n* burthDate 1..1"
    content.fill(source)
    button("Review import").click()
    setup = dialog.get_by_role("group", name="FHIR R4 definitions needed to check FSH")
    expect(setup).to_be_focused()
    expect(button("Download and check")).to_be_in_viewport()
    expect(button("Review import")).to_be_disabled()
    assert_fit()
    assert not downloads
    button("Download and check").click()
    expect(setup.get_by_role("alert")).to_contain_text("interrupted")
    expect(content).to_have_value(source)
    setup.get_by_text("Working offline?").click()
    expect(setup).to_contain_text("hl7.fhir.r4.core#4.0.1")
    button("Check again locally").click()
    expect(dialog).to_contain_text("Nothing imported", timeout=20000)
    assert downloads == [{"fhirVersion": "4.0.1"}]
    page.set_viewport_size({"width": 1380, "height": 920})
    button("profiles.fsh · Line 3").click()
    expect(content).to_be_focused()
    assert content.evaluate("el => el.value.slice(el.selectionStart,el.selectionEnd)") == "* burthDate 1..1"
    assert workspace() is None or not workspace().get("fshSources")

    # Keep the actual bytes including UTF-8 BOM, CRLF and final whitespace.
    files = {
        "shared.fsh": "\ufeff// Shared registration rules\r\nRuleSet: Registered\r\n* name 1..* MS\r\n",
        "clinic.fsh": "Profile: ClinicPatient\r\nParent: Patient\r\nId: clinic-patient\r\n* insert Registered\r\n* birthDate 1..1 // required on admission\r\n\r\n",
    }
    dialog.locator('input[accept=".json,.fsh"]').set_input_files(
        [{"name": k, "mimeType": "text/plain", "buffer": v.encode()} for k, v in files.items()]
    )
    button("clinic.fsh").click()
    expect(content).to_have_value(files["clinic.fsh"].replace("\r\n", "\n"))
    page.get_by_label("Base URL for new definitions").fill("https://example.org/guide")
    button("Review import").click()
    expect(button("Add to project")).to_be_visible(timeout=20000)
    expect(dialog).to_contain_text("https://example.org/guide/StructureDefinition/clinic-patient")
    assert workspace() is None or not workspace().get("fshSources")
    button("Add to project").click()
    expect(button("Saved in SQLite")).to_be_visible()
    assert len(workspace()["fshSources"]) == 1
    page.reload()
    button("ClinicPatient Patient").click()
    page.route("**/api/fsh/export", lambda route: route.fulfill(json={
        "mode": "generated", "needsCore": True, "files": [{"name": "clinic.fsh", "text": files["clinic.fsh"]}],
    }), times=1)
    button("Check FSH").click()
    expect(setup).to_be_visible()
    expect(page.get_by_label("Use this draft without checking the FSH")).not_to_be_checked()
    expect(button("Download FSH")).to_be_disabled()
    button("Download and check").click()
    expect(button("Download ZIP")).to_be_enabled(timeout=20000)
    assert downloads == [{"fhirVersion": "4.0.1"}] * 2
    with page.expect_download() as event:
        button("Download ZIP").click()
    with ZipFile(event.value.path()) as result:
        assert {k: result.read(k) for k in result.namelist()} == {k: v.encode() for k, v in files.items()}

    button("birthDate 1..1").click()
    page.get_by_role("checkbox", name="S Must Support").check()
    expect(button("Saved in SQLite")).to_be_visible()
    button("Check FSH").click()
    expect(dialog).to_contain_text("Your changes fit the original", timeout=20000)
    with ZipFile(original()) as raw:
        assert raw.read("clinic.fsh") == files["clinic.fsh"].encode()
    with page.expect_download() as backup:
        button("Save workspace backup").click()
    saved = json.loads(Path(backup.value.path()).read_text())
    assert saved["fshSources"][0]["files"][0]["text"] == files["shared.fsh"]
    assert any(e["id"] == "Patient.name" and e["mustSupport"] for e in saved["profiles"][-1]["differential"]["element"])
    with page.expect_download() as update:
        button("Download ZIP").click()
    with ZipFile(update.value.path()) as result:
        assert result.read("shared.fsh") == files["shared.fsh"].encode()
        assert result.read("clinic.fsh") == files["clinic.fsh"].replace("1..1 //", "1..1 MS //").encode()

    open_import()
    content.fill("Profile: ClinicPatient\nParent: Patient\n* active MS")
    button("Review import").click()
    expect(dialog).to_contain_text("already exists", timeout=15000)
    button("Cancel").click()
    assert len(workspace()["fshSources"]) == 1

    # A field carried by the SD but unavailable in the writer cannot pass as a verified export.
    imported = saved["profiles"][-1]
    imported.update({"name":"LocalExample", "id":"local-example","url":"https://example.org/StructureDefinition/local-example"})
    imported["differential"]["element"][0]["fixedHumanName"] = {"family":"Synthetic"}
    open_import()
    content.fill(json.dumps(imported))
    dialog.get_by_role("button", name="Import",exact=True).click()
    expect(button("Saved in SQLite")).to_be_visible()
    button("Check FSH").click()
    expect(dialog).to_contain_text("fixedHumanName", timeout=10000)
    expect(button("Download FSH")).to_be_disabled()
    page.set_viewport_size({"width":375,"height":760})
    assert_fit()
    page.get_by_label("Use this draft despite the issues").check()
    expect(button("Download FSH")).to_be_enabled(timeout=15000)
    reference.set_input_files({"name":"bad.json","mimeType":"application/json","buffer":b"{}"})
    expect(dialog).to_contain_text("Choose StructureDefinition JSON")
    candidate = json.loads(json.dumps(imported))
    del candidate["differential"]["element"][0]["fixedHumanName"]
    reference.set_input_files({"name":"example.json","mimeType":"application/json","buffer":json.dumps(candidate).encode()})
    expect(dialog.get_by_text("Checking your rules", exact=False)).to_be_visible()
    expect(button("Download FSH")).to_be_disabled()
    expect(dialog).to_contain_text("Differences from SUSHI output", timeout=30000)
    expect(page.get_by_label("Use this draft despite the issues")).not_to_be_checked()
    dialog.get_by_role("button", name="LocalExample · Patient.name",exact=False).first.click()
    expect(dialog).not_to_be_visible()
    expect(page.locator("#selected-element .treeitem")).to_have_attribute("title","Patient.name")
    page.set_viewport_size({"width":1380,"height":920})
    open_import()
    page.on("dialog",lambda d:d.accept())
    content.fill(Path(backup.value.path()).read_text())
    dialog.get_by_role("button", name="Import",exact=True).click()
    expect(dialog).not_to_be_visible()
    expect(button("Saved in SQLite")).to_be_visible()
    assert workspace()["profiles"][-1]["name"] == "ClinicPatient"
    assert workspace()["fshSources"] == saved["fshSources"]
    assert not errors, errors
    browser.close()
