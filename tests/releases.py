"""Check isolated model selection, validation, export and version history."""

import json

from browser_server import BrowserServer
from playwright.sync_api import expect, sync_playwright

with sync_playwright() as pw:
    server = BrowserServer()
    browser = pw.chromium.launch()
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    page.set_default_timeout(10000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: d.accept())

    def button(text):
        return page.get_by_role("button", name=text, exact=True).first

    def switch(tag):
        page.locator("header .version").click()
        page.locator('[aria-label="FHIR release"] .lineitem').filter(
            has_text=tag
        ).click()
        expect(page.locator("header .version")).to_have_text(tag, timeout=10000)

    page.goto(server.url)
    workspaces = {}
    for tag, version, field in [
        ("R4", "4.0.1", "distinctIdentifier"),
        ("R5", "5.0.0", "displayName"),
        ("R6", "6.0.0-ballot5", "deviceVersion"),
    ]:
        if tag != "R4":
            switch(tag)
        expect(page.locator("footer")).to_contain_text(version)
        # Loading another release through a barrel import adds several MB per visit.
        catalogs = page.evaluate("""performance.getEntriesByType('resource')
            .map(entry => new URL(entry.name).pathname)
            .filter(name => name.startsWith('/assets/core-') && name.endsWith('.js'))""")
        assert len(catalogs) == 1, catalogs
        assert catalogs[0].startswith('/assets/core-' + (tag.lower() + '-' if tag != 'R4' else '')), catalogs
        page.locator('.panelhead [title="New profile"]').click()
        page.locator("form input").first.fill("Device" + tag)
        page.locator("form select").first.select_option(value="Device")
        button("Create").click()
        page.locator('[title="Device.' + field + '"]').click()
        page.locator("[aria-label=min]").fill("1")
        page.locator("[aria-label=min]").press("Tab")
        with page.expect_response(
            lambda r: (
                r.url.endswith("/api/check")
                and any(
                    e["id"] == "Device." + field and e.get("min") == 1
                    for p in r.request.post_data_json["profiles"]
                    if p["name"] == "Device" + tag
                    for e in p["differential"]["element"]
                )
            )
        ) as check:
            button("Validate").click()
        reply = check.value.json()
        assert not reply.get("error"), reply.get("error")
        assert field in reply["schema"]["required"], reply["schema"].get("required")
        button("Saved in SQLite").wait_for()
        button("Export").click()
        with page.expect_download() as dl:
            button("Workspace · JSON with examples").click()
        project = json.loads(dl.value.path().read_text())
        assert all(p["fhirVersion"] == version for p in project["profiles"])
        workspaces[tag] = project
        page.keyboard.press("Escape")
        print(tag, version, field, "OK")
    page.locator(".panelhead [title=Import]").click()
    page.locator("form textarea").fill(json.dumps(workspaces["R4"]))
    page.locator("form [type=submit]").click()
    expect(page.locator("form .errorline")).to_contain_text("different FHIR release")
    page.keyboard.press("Escape")
    for tag in ["R5", "R4", "R6"]:
        switch(tag)
        expect(page.locator(".files")).to_contain_text("Device" + tag)
        for other in workspaces:
            if other != tag:
                expect(page.locator(".files")).not_to_contain_text("Device" + other)
    assert not errors, errors
    print("Per-release persistence and mixed import guard OK")
    browser.close()
