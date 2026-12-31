"""Navigate a long tree, follow findings and inspect inherited rules."""

from playwright.sync_api import expect, sync_playwright

from browser_server import BrowserServer
from large_profiles import profile, seed


def navigate(page, server):
    target, broad, first = seed(page, server, "Questionnaire")
    last = target.rsplit(".", 1)[0]
    page.goto(server.url)
    search = page.get_by_label("Find element", exact=True)
    selected = page.locator("#selected-element .treeitem")
    count = page.locator(".result-count")
    button = lambda name: page.get_by_role("button", name=name, exact=True)
    search.fill(broad)
    expect(page.locator(f'.treeitem[title="{first}"]')).to_be_visible()
    assert page.locator(".treeitem").count() < 100
    search.press("ArrowDown")
    expect(page.locator(f'.treeitem[title="{first}"]')).to_be_focused()
    page.keyboard.press("End")
    focus = page.locator(".treeitem:focus")
    expect(focus).to_be_in_viewport()
    end = focus.get_attribute("title")
    assert end.startswith(last), end
    page.keyboard.press("PageUp")
    expect(focus).not_to_have_attribute("title", end)
    page.keyboard.press("Home")
    expect(focus).to_have_attribute("title", "Questionnaire")
    button("Filter by Slices").click()
    expect(count).to_have_text("96 matches")
    button("Previous match").click()
    expect(count).to_have_text("96 of 96 matches")
    expect(selected).to_have_attribute("title", last)
    expect(selected).to_be_in_viewport()
    button("Next match").click()
    expect(selected).to_have_attribute("title", first)
    expect(search).to_have_value(broad)
    button("Clear all").click()
    search.fill("item[line096].text")
    expect(count).to_have_text("1 match")
    assert page.locator(".tree .context-row").count() == 3
    search.press("Enter")
    expect(selected).to_have_attribute("title", target)
    expect(selected).to_be_focused()
    page.get_by_title("View element · " + last, exact=True).click()
    expect(selected).to_have_attribute("title", last)
    button("Previous element").click()
    expect(selected).to_have_attribute("title", target)
    button("Copy element ID").click()
    expect(page.get_by_text("Element ID copied", exact=True)).to_be_visible()
    assert page.evaluate("navigator.clipboard.readText()") == target
    button("Next element").click()
    expect(selected).to_have_attribute("title", last)
    button("Filter by Must Support").click()
    button("Filter by Overrides").click()
    expect(count).to_have_text("96 matches")
    search.fill("line096")
    expect(count).to_have_text("1 match")
    button("Next match").click()
    expect(selected).to_have_attribute("title", last + ".type")
    expect(button("Next element")).to_be_disabled()
    button("Filter by Slices").click()
    expect(count).to_have_text("0 matches")
    button("Show all elements").click()
    expect(selected).to_be_in_viewport()
    expect(search).to_have_value("")

    page.set_viewport_size({"width": 390, "height": 780})
    button("Explorer").click()
    button("Element filters").click()
    button("Slices").click()
    button("Done").click()
    expect(count).to_have_text("96 matches")
    button("Previous match").click()
    expect(page.locator(".element-trail [aria-current]")).to_have_text("[line096]")
    expect(button("Copy element ID")).to_be_in_viewport()
    button("Explorer").click()
    expect(selected).to_be_in_viewport()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")


def inherited(page, server):
    parent = profile("Patient")
    parent["differential"]["element"].append(
        {"id": "Patient.name", "path": "Patient.name", "min": 1, "mustSupport": True}
    )
    child = dict(profile("Patient"), id="regional", name="RegionalPatient",
                 url="https://example.org/StructureDefinition/regional", baseDefinition=parent["url"])
    workspace = {
        "niten": 1, "profiles": [child, parent], "terminology": [],
        "samples": {child["url"]: [{"resourceType": "Patient", "id": "unnamed"}]},
    }
    response = page.request.post(server.url + "api/workspace/save", headers={"Origin": server.url[:-1]},
                                 data={"fhirVersion": "4.0.1", "baseRevision": 0, "workspace": workspace})
    assert response.ok, response.text()[:400]
    page.goto(server.url)
    button = lambda name: page.get_by_role("button", name=name, exact=True)
    button("Element filters").click()
    for name in ["Inherited", "Required", "Must Support", "Issues"]:
        button(name).click()
    button("Done").click()
    expect(page.locator(".result-count")).to_have_text("1 match", timeout=20000)
    button("Show checks for Patient.name").click()
    issue = page.locator('.dock [data-issue="Patient.name"]')
    expect(issue).to_be_in_viewport()
    issue.click()
    expect(page.locator(".result-count")).to_have_count(0)
    expect(page.locator("#selected-element .treeitem")).to_have_attribute("title", "Patient.name")


with sync_playwright() as pw:
    browser = pw.chromium.launch()
    errors = []
    for scenario in (navigate, inherited):
        server = BrowserServer()
        page = browser.new_page(viewport={"width": 1440, "height": 920},
                                permissions=["clipboard-read", "clipboard-write"])
        page.set_default_timeout(10000)
        page.on("pageerror", lambda error: errors.append(str(error)))
        try:
            scenario(page, server)
            assert not errors, errors
        finally:
            page.close()
            server.close()
    browser.close()
    print("Large tree keyboard, slices, breadcrumbs, mobile, filters and example links passed")
