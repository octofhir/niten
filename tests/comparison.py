"""Read two actual SQLite revisions, inspect a report, then verify no revision changed."""

import json
from copy import deepcopy
from pathlib import Path

from browser_server import BrowserServer
from playwright.sync_api import expect, sync_playwright


def profile(name, parent="http://hl7.org/fhir/StructureDefinition/Patient"):
    return {
        "resourceType": "StructureDefinition",
        "name": name,
        "id": name,
        "kind": "resource",
        "type": "Patient",
        "status": "draft",
        "derivation": "constraint",
        "baseDefinition": parent,
        "url": "https://example.org/StructureDefinition/" + name,
        "differential": {"element": []},
    }


with sync_playwright() as pw:
    browser = pw.chromium.launch()
    page = browser.new_page(viewport={"width": 1440, "height": 920})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(BrowserServer().url)

    def api(operation, data=None):
        return page.evaluate(
            """async ([operation,data])=>{
              const r=await fetch('/api/workspace/'+operation,{
                method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)})
              return r.json()
            }""", [operation, data or {}]
        )

    parent = profile("RegionalPatient")
    child = profile("ClinicPatient", parent["url"])
    url = child["url"]
    samples = [{"resourceType": "Patient", "id": "private-1"}, {"resourceType": "Patient", "name": [{"family": "Test"}]}]
    start = {"niten": 1, "profiles": [parent, child], "samples": {url: samples}, "terminology": []}
    change = deepcopy(start)
    change["profiles"][0]["differential"]["element"] = [{"id": "Patient.name", "path": "Patient.name", "min": 1}]
    last = deepcopy(change)
    last["profiles"][0]["title"] = "New title"
    last["profiles"].append(profile("AddedPatient"))
    for i, w in enumerate([start, change, last]):
        assert api("save", {"workspace": w, "baseRevision": i})["revision"] == i + 1
    history = api("history")
    assert api("compare", {"from": 0, "to": 1})["code"] == "invalid"
    assert api("compare", {"from": 1, "to": 1})["code"] == "invalid"
    assert api("compare", {"from": 1, "to": 9})["code"] == "not_found"
    assert api("compare", {"from": 1, "to": 2, "fhirVersion": "5.0.0"})["code"] == "not_found"
    page.reload()
    btn = lambda name: page.get_by_role("button", name=name, exact=True)
    btn("Saved in SQLite").click()
    btn("Compare revision 1 with latest").click()
    dialog = page.get_by_role("dialog", name="Compare revisions")
    combo = lambda name: dialog.get_by_role("combobox", name=name, exact=True)
    expect(dialog.locator(".cmp-body")).to_be_visible(timeout=12000)
    expect(combo("Before")).to_have_value("1")
    expect(combo("After")).to_have_value("3")
    combo("Profile").select_option(url)
    expect(dialog.locator(".cmp-meta")).to_contain_text(url)
    expect(dialog.locator(".cmp-impact")).to_contain_text("New failure")
    expect(dialog.locator(".cmp-impact")).to_contain_text("Parent failed")
    expect(dialog.locator(".cmp-rules")).to_contain_text("Parent edits in RegionalPatient")
    expect(dialog.locator(".cmp-delta.added")).to_have_count(1)
    btn("Hide unchanged").click()
    expect(dialog.locator(".cmp-example")).to_have_count(1)
    combo("Severity").select_option("info")
    expect(dialog.locator(".cmp-rules")).to_contain_text("No matching changes")
    combo("Severity").select_option("breaking")
    expect(dialog.locator(".cmp-rule")).to_have_count(1)
    with page.expect_download() as event:
        btn("JSON").click()
    report = json.loads(Path(event.value.path()).read_text())
    assert report["url"] == url and (report["from"], report["to"]) == (1, 3)
    assert report["impact"]["counts"]["regression"] == 1
    assert "private-1" not in json.dumps(report)
    btn("Swap revisions").click()
    expect(dialog.locator(".cmp-example").first).to_contain_text("Fixed")
    expect(combo("Profile")).to_have_value(url)
    expect(combo("Before")).to_have_value("3")
    expect(combo("After")).to_have_value("1")
    expect(dialog.locator(".cmp-jump")).to_have_count(0)
    dialog.get_by_role("button", name="Definitions", exact=False).click()
    expect(dialog.locator(".cmp-rules")).to_contain_text("New title")
    combo("Before").select_option("2")
    expect(dialog.locator(".cmp-example").first).to_contain_text("Fixed")
    expect(combo("Profile")).to_have_value(url)
    expect(dialog.locator(".cmp-rules")).not_to_contain_text("New title")
    page.set_viewport_size({"width": 375, "height": 740})
    btn("Examples").click()
    expect(dialog.locator(".cmp-example").first).to_be_visible()
    assert dialog.evaluate("d => d.scrollWidth <= d.clientWidth")
    dialog.get_by_role("button", name="Rules", exact=True).click()
    dialog.get_by_role("button", name="Context", exact=False).click()
    expect(dialog.locator(".cmp-context")).to_contain_text("RegionalPatient")
    page.set_viewport_size({"width": 1440, "height": 920})
    btn("Back to version history").click()
    btn("Compare revisions").click()
    expect(dialog.locator(".cmp-body")).to_be_visible()
    expect(combo("Before")).to_have_value("2")
    combo("Profile").select_option(last["profiles"][-1]["url"])
    expect(dialog.locator(".cmp-notes")).to_contain_text("Profile added")
    expect(dialog.locator(".cmp-impact")).to_contain_text("One side only")
    combo("Before").select_option("1")
    expect(dialog.locator(".cmp-notes")).to_contain_text("Profile added")
    combo("Profile").select_option(url)
    expect(dialog.locator(".cmp-meta")).to_contain_text(url)
    dialog.locator(".cmp-jump").first.click()
    expect(dialog).not_to_be_visible()
    expect(page.locator("#selected-element .treeitem")).to_have_attribute("title", "Patient.name")
    expect(page.locator(".inspector")).to_contain_text("ClinicPatient")
    assert api("history") == history
    assert api("read")["workspace"] == last
    assert not errors, errors
    browser.close()
