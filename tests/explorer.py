"""Exercise the tree against a synthetic starter workspace in an isolated database."""

from playwright.sync_api import expect, sync_playwright

from browser_server import BrowserServer


with sync_playwright() as playwright:
    browser = playwright.chromium.launch()
    page = browser.new_page(viewport={"width": 1440, "height": 920})
    page.goto(BrowserServer().url)
    selected = page.locator("#selected-element .treeitem")
    heading = page.locator(".inspector h1")
    finder = page.get_by_label("Find element", exact=True)
    expect(selected).to_have_attribute("title", "Patient.name")
    page.locator('[title="Patient.name.family"]').click()
    page.locator('.row:has([title="Patient.name"]) .caret').click()
    expect(selected).to_have_attribute("title", "Patient.name")
    expect(heading).to_have_text("name")
    expect(page.locator(".fields .type").first).to_contain_text("HumanName")

    page.keyboard.press("/")
    expect(finder).to_be_focused()
    finder.fill("identifier.system")
    expect(page.locator('[title="Patient.identifier.system"]')).to_be_visible()
    finder.press("Enter")
    expect(finder).to_have_value("")
    expect(selected).to_have_attribute("title", "Patient.identifier.system")
    expect(selected).to_be_focused()
    expect(heading).to_have_text("system")
    page.keyboard.press("ArrowLeft")
    identifier = page.locator('.treeitem[title="Patient.identifier"]')
    expect(identifier).to_be_focused()
    page.keyboard.press("ArrowLeft")
    expect(selected).to_have_attribute("title", "Patient.identifier")
    expect(identifier).to_have_attribute("aria-expanded", "false")
    page.keyboard.press("ArrowRight")
    expect(identifier).to_have_attribute("aria-expanded", "true")
    page.locator('[title="Patient.identifier.value"]').click()
    page.get_by_title("Collapse children").click()
    expect(selected).to_have_attribute("title", "Patient.identifier")
    expect(heading).to_have_text("identifier")
    browser.close()
