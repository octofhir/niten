"""Check the real CLI edit round trip with a sample kept in the browser."""

import json
import subprocess

from browser_server import BrowserServer
from playwright.sync_api import sync_playwright


def edit(request):
    return json.loads(
        subprocess.check_output(
            ["node", "cli/niten.mjs", "edit"], input=json.dumps(request), text=True
        )
    )


with sync_playwright() as pw:
    b = pw.chromium.launch()
    page = b.new_page(viewport={"width": 1400, "height": 900})
    page.set_default_timeout(4500)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(BrowserServer().url)

    def click(text):
        page.get_by_role("button", name=text, exact=True).first.click()

    def state():
        return json.loads(page.evaluate('localStorage.getItem("niten.workspace.v1")'))

    click("Export")
    with page.expect_download() as download:
        click("Agent input · no examples")
    request = json.loads(download.value.path().read_text())
    project = request["workspace"]
    example = {"resourceType": "Patient", "id": "browser-only"}
    page.evaluate(
        "(w)=>localStorage.setItem('niten.workspace.v1',JSON.stringify(w))",
        {**project, "samples": {request["url"]: [example]}},
    )
    page.reload()
    request.update({"id": "Patient.birthDate", "changes": {"min": 1}})
    preview = edit(request)
    result = edit({**request, "apply": True, "expectedRevision": preview["revision"]})
    assert "browser-only" not in json.dumps(result)

    def submit(response):
        page.locator(".panelhead button[title=Import]").first.click()
        page.locator("form textarea").fill(json.dumps(response))
        page.locator("form [type=submit]").click()

    submit(
        {**result, "workspace": {**result["workspace"], "samples": {"unexpected": []}}}
    )
    page.get_by_text("does not match", exact=False).wait_for()
    click("Cancel")
    submit(result)
    page.get_by_text("Review agent edit").wait_for()
    assert state()["profiles"] == project["profiles"]
    click("Apply edit")
    page.locator("form").wait_for(state="detached")
    assert state()["samples"][request["url"]] == [example]
    assert state()["profiles"] == result["workspace"]["profiles"]
    submit(result)
    page.get_by_text("This workspace changed", exact=False).wait_for()
    click("Cancel")
    page.locator("header [title^=Undo]").click()
    page.wait_for_timeout(150)
    assert state()["profiles"] == project["profiles"]
    assert not errors, errors
    b.close()
    print(
        "Agent edit review, extra changes, stale revision, sample preservation and undo OK"
    )
