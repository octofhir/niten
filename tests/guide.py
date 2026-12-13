"""Author, download, inspect and reinstall a guide in a private cache."""

import json
import re
import os
import shutil
import tarfile
import zipfile
from pathlib import Path
from uuid import uuid4
from browser_server import BrowserServer
from playwright.sync_api import expect, sync_playwright

home = Path(".evidence").resolve() / str(uuid4())
home.mkdir(parents=True)
with sync_playwright() as pw:
    browser = pw.chromium.launch()
    os.environ["HOME"] = str(home)
    os.environ["NITEN_PACKAGE_CACHE"] = str(home / ".niten/packages")
    server = BrowserServer()
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    page.set_default_timeout(8000)
    page.on("pageerror", lambda e: print(str(e)[:300]))

    def click(label):
        page.get_by_role("button", name=label, exact=True).click()

    try:
        page.goto(server.url)
        click("Clinical Core")
        click("New extension")
        page.locator("form input").first.fill("EmergencyContact")
        page.get_by_label("Complex extension").check()
        page.locator('[name="partPath"]').fill("name")
        page.locator('[name="partMin"]').fill("1")
        click("Add component")
        page.locator('[name="partPath"]').last.fill("address.city")
        page.locator('[name="partCode"]').last.select_option("code")
        click("Create")
        expect(page.locator("form")).to_have_count(0)
        click("Extensions")
        click("Add components")
        page.locator('[name="partPath"]').fill("address.zip")
        click("Apply")
        expect(page.locator("form")).to_have_count(0)
        click("Export")
        click("Build IG package")
        page.get_by_label("Package ID").fill("org.example.clinical")
        page.get_by_label("Guide title").fill("Study Guide")
        page.get_by_label("Description", exact=True).fill("Nested contact rules")
        page.get_by_label("Additional dependencies").fill("org.example.terms#1.2.3")
        click("Pages · 0")
        click("Create home page")
        click("Add child")
        page.get_by_label("Page title").fill("Using contacts")
        page.get_by_label("Page slug").fill("contacts")
        content = page.get_by_label("Page content")
        content.fill("Rules")
        click("H1")
        expect(content).to_have_value("# Rules")
        content.fill("# Rules\n- Contact <name> & city")
        click("Add sibling")
        click("Indent")
        click("Outdent")
        click("Move up")
        click("Overview")
        content.fill("Read ")
        links = page.get_by_label("Insert guide link")
        links.select_option("page:contacts")
        expect(content).to_have_value("Read [[page:contacts]]")
        links.select_option(label="StructureDefinition · EmergencyContact")
        expect(content).to_have_value(
            re.compile(r"Read \[\[page:contacts\]\]\[\[resource:.*")
        )
        click("Preview page")
        page.locator(".ig-preview button").last.click()
        expect(page.locator(".ig-inspect")).to_contain_text("EmergencyContact")
        click("Close details")
        page.locator(".ig-preview button").first.click()
        expect(page.locator(".ig-preview h2")).to_have_text("Using contacts")
        click("Edit page")
        click("Preview page")
        expect(page.locator(".ig-preview")).to_contain_text("Contact <name> & city")
        page.once("dialog", lambda dialog: dialog.dismiss())
        page.keyboard.press("Escape")
        expect(page.locator(".ig-preview")).to_be_visible()
        page.locator(".guide-modal").screenshot(path=".evidence/pages.png")
        click("Save settings")
        expect(page.locator("header .save")).to_have_text("Saved in SQLite")
        page.reload()
        click("Study Guide")
        click("Edit guide pages")
        expect(page.locator(".ig-tree button")).to_have_text(
            ["Overview", "Page 2", "Using contacts"]
        )
        click("Package settings")
        expect(page.get_by_label("Package ID")).to_have_value("org.example.clinical")
        expect(page.get_by_label("Additional dependencies")).to_have_value(
            "org.example.terms#1.2.3"
        )
        with page.expect_download() as site:
            click("Download site")
        assert site.value.suggested_filename.endswith(".site.zip")
        with zipfile.ZipFile(site.value.path()) as archive:
            archive.extractall(home / "site")
        view = browser.new_page()
        view.goto((home / "site" / "index.html").as_uri())
        view.locator("article a").first.click()
        expect(view.locator("h1")).to_have_text("Using contacts")
        view.go_back()
        view.locator("article a").last.click()
        expect(view.locator("h1")).to_have_text("EmergencyContact")
        expect(view.locator("table")).to_contain_text("address.extension:city")
        view.close()
        click("Export")
        click("Build IG package")
        with page.expect_download() as doc:
            click("Download HTML")
        file = home / doc.value.suggested_filename
        doc.value.save_as(file)
        viewer = browser.new_page()
        viewer.goto(file.as_uri())
        expect(viewer.locator("h1")).to_have_text("Study Guide")
        expect(viewer.locator("body")).to_contain_text(
            "Extension.extension:address.extension:city"
        )
        expect(viewer.locator("body")).to_contain_text("org.example.terms#1.2.3")
        viewer.locator("#page-index").get_by_role("link", name="Using contacts").click()
        expect(viewer.locator("#page-contacts li")).to_have_text(
            "Contact <name> & city"
        )
        viewer.close()
        click("Export")
        click("Build IG package")
        with page.expect_download() as event:
            click("Download .tgz")
        archive = home / event.value.suggested_filename
        event.value.save_as(archive)
        with tarfile.open(archive, "r:gz") as tgz:
            resources = [json.load(tgz.extractfile(m)) for m in tgz.getmembers()]
            manifest = json.load(tgz.extractfile("package/package.json"))
            assert manifest["dependencies"]["org.example.terms"] == "1.2.3"
            assert manifest["description"] == "Nested contact rules"
            ext = next(r for r in resources if r.get("name") == "EmergencyContact")
            elements = {e["id"]: e for e in ext["snapshot"]["element"]}
            assert "Extension.extension:address.extension:zip.url" in elements
            assert elements["Extension.extension:name"]["min"] == 1
            assert (
                elements["Extension.extension:address.extension:city.value[x]"]["type"][
                    0
                ]["code"]
                == "code"
            )
        page.locator('[title="Browse packages"]').click()
        click("Install package")
        page.locator(".installer input[type=file]").set_input_files(archive)
        expect(page.locator(".package-list")).to_contain_text("EmergencyContact")
        print("Nested extension, snapshots, archive, local package installation OK")
        page.reload()
        page.on("dialog", lambda dialog: dialog.accept())
        page.locator(".panelhead [title=Import]").click()
        page.locator("form textarea").fill(
            Path("examples/device-reading.json").read_text()
        )
        page.locator("form [type=submit]").click()
        expect(page.locator("header .workspace")).to_contain_text("Clinical Core")
        click("Export")
        click("Build IG package")
        page.get_by_label("Guide title").fill("Readings")
        page.get_by_label("Package ID").fill("org.example.readings")
        bad = page.get_by_label("DeviceReading · Example 2")
        bad.check()
        click("Check package")
        expect(page.locator(".guide-report")).to_contain_text("Export blocked")
        expect(page.locator(".guide-report")).to_contain_text("Example 2 · failed")
        click("Download .tgz")
        expect(page.get_by_role("alert")).to_contain_text("example 2 failed validation")
        expect(page.get_by_label("Guide title")).to_have_value("Readings")
        expect(page.get_by_label("Package ID")).to_have_value("org.example.readings")
        bad.uncheck()
        expect(page.locator(".guide-report")).to_have_count(0)
        page.get_by_label("DeviceReading · Example 1").check()
        click("Check package")
        expect(page.locator(".guide-report")).to_contain_text("Ready with warnings")
        expect(page.locator(".guide-warning")).to_contain_text(
            "ValueSet/active-metrics"
        )
        page.get_by_label("ValueSet ·").check()
        click("Check package")
        expect(page.locator(".guide-warning")).to_contain_text(
            "CodeSystem/device-metrics"
        )
        page.get_by_label("CodeSystem ·").check()
        click("Check package")
        expect(page.locator(".guide-report")).to_contain_text("Checks passed")
        with (
            page.expect_request("**/api/guide") as req,
            page.expect_download() as example,
        ):
            click("Download .tgz")
        assert (
            "example-2" not in req.value.post_data
            and "example-4" not in req.value.post_data
        )
        with tarfile.open(example.value.path(), "r:gz") as package:
            names = [n for n in package.getnames() if n.startswith("package/example/")]
            assert sorted(names) == [
                "package/example/.index.json",
                "package/example/Observation-example-1.json",
            ]
            ig = json.load(
                package.extractfile(
                    "package/ImplementationGuide-org.example.readings.json"
                )
            )
            entry = ig["definition"]["resource"][-1]
            assert entry["exampleCanonical"].endswith("/device-reading")
            assert entry["reference"]["reference"] == "Observation/example-1"
        click("Export")
        click("Build IG package")
        expect(page.get_by_label("DeviceReading · Example 1")).not_to_be_checked()
        print("Explicit examples, rejection, request privacy and reset OK")
    except Exception:
        print(page.locator("body").inner_text()[-600:])
        raise
    finally:
        browser.close()
        server.close()
        shutil.rmtree(home, ignore_errors=True)
