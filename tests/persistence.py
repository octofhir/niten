"""Exercise the real browser, SQLite and server restarts without touching user data."""

import json
from pathlib import Path

from browser_server import BrowserServer
from playwright.sync_api import expect, sync_playwright

server = BrowserServer()
errors = []
key = "niten.workspace.v1"


def open_page(browser):
    page = browser.new_page(viewport={"width": 1440, "height": 920})
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.on("dialog", lambda d: d.accept())
    page.set_default_timeout(7500)
    page.goto(server.url)
    page.locator("header .save").wait_for()
    return page


def api(page, op="read"):
    return page.evaluate(
        """async (op) => (await fetch('/api/workspace/'+op,{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).json()""",
        op,
    )


def edit(page, title):
    box = page.locator("textarea").first
    box.fill(title)
    box.press("Tab")


def button(page, title):
    return page.get_by_role("button", name=title, exact=True).first


def saved(page):
    expect(page.locator("header .save")).to_have_text("Saved in SQLite")


with sync_playwright() as pw:
    browser = pw.chromium.launch()
    page = open_page(browser)
    assert api(page)["revision"] == 0
    edit(page, "First edit")
    saved(page)
    assert api(page)["revision"] == 1
    other = open_page(browser)
    expect(other.locator("textarea").first).to_have_value("First edit")
    with page.expect_response("**/api/workspace/save") as resp:
        edit(page, "Newer edit")
    assert resp.value.ok
    saved(page)
    edit(other, "Stale edit")
    for _ in range(2):
        button(other, "Resolve conflict").wait_for()
        other.reload()
    button(other, "Resolve conflict").click()
    assert api(other)["revision"] == 2
    with other.expect_download() as download:
        button(other, "Export this tab as JSON").click()
    assert "Stale edit" in download.value.path().read_text()
    button(other, "Open latest saved version").click()
    expect(other.locator("textarea").first).to_have_value("Newer edit")
    assert api(other)["revision"] == 2
    print("Conflict preserves both edits")
    other.close()
    page.close()
    server.stop()
    server.start()
    page = open_page(browser)
    expect(page.locator("textarea").first).to_have_value("Newer edit")
    button(page, "Saved in SQLite").click()
    button(page, "Restore").click()
    expect(page.locator("textarea").first).to_have_value("First edit")
    assert [x["revision"] for x in api(page, "history")] == [3, 2, 1]
    print("Restart, clean browser and non-destructive restore OK")
    page.route("**/api/workspace/save", lambda route: route.abort())
    edit(page, "Offline edit")
    button(page, "Browser only").wait_for()
    assert api(page)["revision"] == 3
    page.unroute("**/api/workspace/save")
    page.reload()
    saved(page)
    assert "Offline edit" in json.dumps(api(page)["workspace"])
    print("Offline draft recovered on reload")
    other = open_page(browser)
    edit(page, "New primary")
    saved(page)
    edit(other, "Explicit replacement")
    button(other, "Resolve conflict").click()
    button(other, "Save this tab as a new version").wait_for()
    edit(page, "Updated during review")
    saved(page)
    button(other, "Save this tab as a new version").click()
    other.get_by_text("Revision 6", exact=True).wait_for()
    assert "Updated during review" in json.dumps(api(other)["workspace"])
    button(other, "Save this tab as a new version").click()
    saved(other)
    assert "Explicit replacement" in json.dumps(api(other)["workspace"])
    assert api(other)["revision"] == 7
    other.close()
    print("Explicit conflict resolution checks the reviewed revision")
    page.close()
    server.close()
    server = BrowserServer()
    page = open_page(browser)
    old = json.loads(Path("examples/device-reading.json").read_text())
    old.pop("niten")
    page.evaluate(
        "([key,data])=>localStorage.setItem(key,JSON.stringify(data))", [key, old]
    )
    page.reload()
    saved(page)
    assert api(page)["workspace"] == {"niten": 1, **old}
    assert page.request.get(server.url + "api/workspace/read").status == 400
    assert (
        page.request.post(
            server.url + "api/workspace/read",
            headers={"Origin": "https://other.example"},
            data={},
        ).status
        == 400
    )
    print("Legacy browser migration and cross-origin rejection OK")
    assert not errors, errors
    browser.close()
