"""Install archives in an isolated home. Set NITEN_REGISTRY=1 for a live HL7 check."""

import io
import json
import os
import shutil
import tarfile
from pathlib import Path
from uuid import uuid4

from browser_server import BrowserServer
from playwright.sync_api import expect, sync_playwright

home = Path(".evidence").resolve() / str(uuid4())
home.mkdir(parents=True)
live = bool(os.getenv("NITEN_REGISTRY"))
name = "hl7.fhir.us.core" if live else "example.guide"
profile = "USCorePatientProfile" if live else "ExamplePatient"
folder = home / ".niten/packages" / (name + "#7.0.0") / "package"


def archive(release, version="7.0.0", minimum=1):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tgz:
        for path, obj in {
            "package/package.json": {
                "name": name,
                "version": version,
                "type": "fhir.ig",
                "fhirVersions": [release],
            },
            "package/StructureDefinition-example.json": {
                "resourceType": "StructureDefinition",
                "name": profile,
                "id": "example",
                "status": "active",
                "url": "https://example.org/StructureDefinition/example",
                "type": "Patient",
                "kind": "resource",
                "derivation": "constraint",
                "baseDefinition": "http://hl7.org/fhir/StructureDefinition/Patient",
                "differential": {
                    "element": [
                        {"id": "Patient.name", "path": "Patient.name", "min": minimum}
                    ]
                },
            },
            "package/../stray.json": {},
            "outside.json": {},
            "package/test.js": {},
        }.items():
            raw = json.dumps(obj).encode()
            entry = tarfile.TarInfo(path)
            entry.size = len(raw)
            tgz.addfile(entry, io.BytesIO(raw))
    return {
        "name": "example.tgz",
        "mimeType": "application/gzip",
        "buffer": buf.getvalue(),
    }


with sync_playwright() as pw:
    browser = pw.chromium.launch()
    os.environ["HOME"] = str(home)
    os.environ["NITEN_PACKAGE_CACHE"] = str(home / ".niten/packages")
    server = BrowserServer()
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    page.set_default_timeout(55000 if live else 12000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    try:
        page.goto(server.url)
        page.locator('[title="Browse packages"]').click()
        expand = page.get_by_role("button", name="Install package", exact=True)
        expand.click()
        file = page.locator(".installer input[type=file]")
        if live:
            page.get_by_placeholder("hl7.fhir.us.core").fill(name)
            page.get_by_text("Find versions", exact=True).click()
            page.get_by_label("Compatible versions", exact=True).select_option("7.0.0")
            page.get_by_role("button", name="Install", exact=True).click()
        else:
            file.set_input_files(archive("5.0.0"))
            expect(page.get_by_role("alert")).to_contain_text("incompatible")
            assert not folder.exists()
            file.set_input_files(archive("4.0.1"))
        expect(page.locator(".package-list")).to_contain_text(
            profile, timeout=55000 if live else 10000
        )
        expect(page.locator(".package-dialog select").first).to_have_value(
            name + "#7.0.0"
        )
        assert (folder / "package.json").exists()
        assert not list(home.rglob("stray.json")) and not list(
            home.rglob("outside.json")
        )
        assert not (folder / "test.js").exists()
        if live:
            page.locator(".missing-packages summary").click()
            dep = "hl7.fhir.uv.smart-app-launch#2.0.0"
            page.get_by_role("button", name="Install " + dep, exact=True).click()
            expect(page.get_by_text("Installed " + dep, exact=True)).to_be_visible(
                timeout=55000
            )
            expect(page.locator(".package-dialog select").first).to_have_value(
                name + "#7.0.0"
            )
            expect(page.locator(".missing-packages")).not_to_contain_text(dep)
        else:
            expand.click()
            file.set_input_files(archive("4.0.1"))
            expect(page.get_by_role("alert")).to_contain_text("already installed")
            assert not list(home.rglob(".install-*"))
            expand.click()
        page.locator("form input[type=search]").fill(profile)
        page.locator(".package-list button").first.click()
        page.get_by_placeholder("ClinicPatient").fill("LocalPatient")
        page.get_by_role("button", name="Create child").click()
        expect(page.locator(".files")).to_contain_text("LocalPatient")
        if not live:
            page.locator('[title="Patient.name"]').click()
            page.locator("[aria-label=max]").fill("1")
            page.locator("[aria-label=max]").press("Tab")
            page.get_by_role("button", name="Saved in SQLite").wait_for()
            page.locator('[title="Browse packages"]').click()
            expand.click()
            file.set_input_files(archive("4.0.1", "8.0.0", 2))
            page.locator(".package-list button").first.click()
            expect(page.locator(".impact-child")).to_contain_text(
                "LocalPatient · 1 new authoring issue"
            )
            page.locator(".impact summary").click()
            expect(page.locator(".impact")).to_contain_text("Patient.name · min")
            expect(page.get_by_role("button", name="Create child")).to_be_disabled()
            page.keyboard.press("Escape")
            expect(page.locator("[aria-label=min]")).to_have_value("1")
            # Move to a compatible version and roll the whole project back.
            page.locator('[title="Browse packages"]').click()
            expand.click()
            file.set_input_files(archive("4.0.1", "9.0.0", 0))
            page.locator(".package-list button").first.click()
            page.on("dialog", lambda d: d.accept())
            page.get_by_role("button", name="Check and migrate").click()
            expect(page.locator("[aria-label=min]")).to_have_value("0", timeout=12000)
            page.reload()
            page.get_by_role("button", name="Saved in SQLite").click()
            row = page.locator(".revision-row").filter(
                has_text="Before example.guide 7.0.0"
            )
            row.get_by_text("Restore", exact=True).click()
            page.locator(".files button").filter(has_text="LocalPatient").click()
            page.locator('[title="Patient.name"]').click()
            expect(page.locator("[aria-label=min]")).to_have_value("1")
            expect(page.locator("[aria-label=max]")).to_have_value("1")
        assert not errors, errors
        print(name, "installed, selected and derived successfully")
    except Exception:
        print(
            errors,
            page.locator(".package-dialog").inner_text()[-500:]
            if page.locator(".package-dialog").count()
            else "",
        )
        raise
    finally:
        browser.close()
        server.close()
        shutil.rmtree(home, ignore_errors=True)
