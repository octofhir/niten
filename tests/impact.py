"""Compare the same synthetic examples before and after a single local rule edit."""

from playwright.sync_api import expect, sync_playwright

from browser_server import BrowserServer


with sync_playwright() as pw:
    browser = pw.chromium.launch()
    page = browser.new_page(viewport={"width": 1440, "height": 920})
    page.goto(BrowserServer().url)
    page.get_by_role("button", name="Validate", exact=True).click()
    rows = page.locator(".dock .test")
    expect(rows.first).to_contain_text("Passed")
    expect(rows.nth(1)).to_contain_text("passes base, fails profile")
    finder = page.get_by_label("Find element", exact=True)
    finder.fill("identifier.use")
    finder.press("Enter")
    minimum = page.get_by_label("min", exact=True)
    minimum.fill("1")
    minimum.press("Tab")
    expect(rows.first).to_contain_text("New failure")
    expect(rows.nth(1)).to_contain_text("Already failing")
    page.get_by_title("Collapse children").click()
    rows.first.get_by_role("button", name="Patient.identifier[0].use").click()
    expect(page.locator("#selected-element .treeitem")).to_have_attribute("title", "Patient.identifier.use")
    page.get_by_role("button", name="Validate", exact=True).click()
    expect(rows.first).to_contain_text("New failure")
    minimum.fill("0")
    minimum.press("Tab")
    expect(rows.first).to_contain_text("Now passes")
    expect(rows.nth(1)).to_contain_text("Already failing")
    page.get_by_title("Undo (⌘ Z)", exact=True).click()
    expect(rows.first).to_contain_text("Failed")
    expect(page.locator(".dock")).not_to_contain_text("Already failing")
    browser.close()
