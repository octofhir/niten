"""Large profiles keep the full preview and keyboard access to every change."""

import json
from pathlib import Path

from browser_server import BrowserServer
from large_profiles import seed
from playwright.sync_api import expect, sync_playwright


with sync_playwright() as pw:
    server = BrowserServer()
    browser = pw.chromium.launch()
    page = browser.new_page(viewport={"width": 1440, "height": 920})
    page.set_default_timeout(15000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda msg: errors.append(msg.text) if msg.type == "warning" else None)
    try:
        target, _, _ = seed(page, server, "Questionnaire")
        page.goto(server.url)
        listing = page.locator(".listing")
        expect(listing).to_contain_text("Profile: BenchQuestionnaire", timeout=20000)
        expect(listing).to_contain_text(target.split(":")[1].split(".")[0])

        page.get_by_role("button", name="SD JSON", exact=True).click()
        output = listing.locator(".large-output")
        expect(output).to_contain_text('"resourceType": "StructureDefinition"')
        text = output.text_content()
        items = json.loads(text)["differential"]["element"]
        assert target in {e["id"] for e in items}
        assert len(items) > 120
        assert listing.locator("*").count() < 10
        output.press("Control+a")
        assert page.evaluate("window.getSelection().toString()") == text
        with page.expect_download() as event:
            page.get_by_title("Download current format", exact=True).click()
        assert Path(event.value.path()).read_bytes() == text.encode()
        output.evaluate("(el) => el.scrollTop = el.scrollHeight")
        count = len(text.splitlines())
        expect(listing.locator(".large-gutter pre")).to_contain_text(str(count))
        expect(page.locator(".codefoot")).to_contain_text(str(count) + " lines")

        changes = page.locator(".change-list .diff")
        first = page.locator('.change-list [data-change="0"]')
        last = page.locator(f'.change-list [data-change="{len(items) - 1}"]')
        expect(first).to_be_visible()
        assert changes.count() < 120
        first.press("End")
        expect(last).to_be_focused()
        expect(last).to_be_in_viewport()
        expect(last.locator("code")).to_have_text(items[-1]["id"])
        last.press("Enter")
        selected = page.locator("#selected-element .treeitem")
        expect(selected).to_have_attribute("title", items[-1]["id"])
        expect(last).to_have_attribute("aria-current", "true")
        last.press("Home")
        expect(first).to_be_focused()
        expect(first).to_be_in_viewport()
        first.press("Enter")
        expect(selected).to_have_attribute("title", items[0]["id"])
        assert not errors, errors
        print("Large preview selection, line numbers, download and virtual change navigation passed")
    finally:
        browser.close()
        server.close()
