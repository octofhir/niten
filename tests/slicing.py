"""Author ordered, compound and nested slicing using the editor."""

import json
from browser_server import BrowserServer
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as pw:
    browser = pw.chromium.launch()
    page = browser.new_page(viewport={"width": 1440, "height": 940})
    page.set_default_timeout(12000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(BrowserServer().url)

    def btn(s):
        return page.get_by_role("button", name=s, exact=True).first

    def field(s):
        return page.locator('form [name="' + s + '"]')

    try:
        page.locator('[title="Patient.telecom"]').click()
        btn("Slicing").click()
        btn("Add slice").click()
        field("slice").fill("workPhone")
        field("fixed").fill("phone")
        btn("Add discriminator").click()
        field("path0").fill("use")
        field("fixed0").fill("work")
        field("ordered").check()
        page.get_by_label("Maximum", exact=True).last.fill("*")
        btn("Apply").click()
        expect(page.locator("form")).to_have_count(0)
        btn("Slicing").click()
        btn("Add reslice").click()
        field("slice").fill("support")
        page.locator("form .two").first.locator("input").fill("value")
        field("fixed").fill("123")
        btn("Apply").click()
        expect(page.locator("form")).to_have_count(0)
        btn("Saved in SQLite").wait_for()
        btn("Export").click()
        with page.expect_download() as dl:
            page.locator("form").get_by_text("SD JSON", exact=True).click()
        sd = json.loads(dl.value.path().read_text())
        rules = {e["id"]: e for e in sd["differential"]["element"]}
        group = rules["Patient.telecom"]["slicing"]
        assert group["ordered"] and [d["path"] for d in group["discriminator"]] == [
            "system",
            "use",
        ]
        assert rules["Patient.telecom:workPhone.use"]["fixedCode"] == "work"
        assert (
            rules["Patient.telecom:workPhone/support"]["sliceName"]
            == "workPhone/support"
        )
        assert rules["Patient.telecom:workPhone/support.value"]["fixedString"] == "123"
        with page.expect_download() as dl:
            btn("StructureDefinition with snapshot").click()
        full = json.loads(dl.value.path().read_text())
        snapshot = {e["id"]: e for e in full["snapshot"]["element"]}
        assert (
            snapshot["Patient.telecom:workPhone/support.value"]["fixedString"] == "123"
        )
        assert snapshot["Patient.telecom:workPhone/support.use"]["fixedCode"] == "work"
        assert (
            snapshot["Patient.telecom:workPhone/support.value"]["base"]["path"]
            == "ContactPoint.value"
        )
        assert snapshot["Patient"]["constraint"]
        assert not errors, errors
        print("Compound discriminator, order and reslice OK")
    except Exception:
        if page.locator("form").count():
            print(page.locator("form").inner_text()[-360:])
        print(errors)
        raise
    finally:
        browser.close()
