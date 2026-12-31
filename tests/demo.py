"""Exercise the production demo under the Pages subpath, without a Niten server."""

import json
import re
import shutil
import subprocess
import tempfile
from datetime import UTC, datetime
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

DEMO = Path(__file__).resolve().parents[1] / "demo"
DIST = DEMO / "dist"


class Static(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def review(page, base, cases, tmp):
    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    def download(label):
        with page.expect_download() as info:
            button("Download " + label).click()
        return info.value.path().read_text(encoding="utf-8")

    source = page.locator("#source-text")
    page.goto(base)
    expect(page.locator("h1")).to_have_text(cases[0]["question"])
    expect(page.locator("input, textarea, form, [contenteditable]")).to_have_count(0)
    assert page.locator(".brand img").evaluate("img => img.naturalWidth > 0")
    page.get_by_role("link", name="Run locally").click()
    expect(page.locator("h1")).to_have_text("Run Niten on your computer")
    preview_path = DEMO / "preview.json"
    preview = json.loads(preview_path.read_text()) if preview_path.exists() else None

    def available(name):
        return preview and datetime.fromisoformat(
            preview["files"][name]["expires"]
        ) > datetime.now(UTC)

    for system, name, width in [
        ("Windows", "niten.exe", 1280),
        ("Linux", "Niten-Linux-amd64.deb", 375),
        ("macOS", "Niten-macOS-Apple-Silicon.zip", 320),
    ]:
        page.set_viewport_size({"width": width, "height": 770})
        button(system).click()
        page.reload()
        expect(button(system)).to_have_attribute("aria-pressed", "true")
        expect(page.locator(".package")).to_contain_text(name)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        if available(name):
            path = f"https://github.com/octofhir/niten/actions/runs/{preview['run']}/artifacts/"
            expect(
                page.get_by_role("link", name=f"Download for {system}")
            ).to_have_attribute("href", path + str(preview["files"][name]["id"]))
            if system == "Linux" and available("niten-linux-x64.tar.gz"):
                page.get_by_text("Prefer a portable file?").click()
                expect(
                    page.get_by_role("link", name="Download .tar.gz")
                ).to_have_attribute(
                    "href", path + str(preview["files"]["niten-linux-x64.tar.gz"]["id"])
                )
        else:
            expect(page.get_by_role("link", name="Find a test build")).to_be_visible()
    page.set_viewport_size({"width": 1280, "height": 800})
    page.get_by_role("link", name="Back to demo").click()
    button("How it works").click()
    expect(page.get_by_role("dialog")).to_be_visible()
    page.keyboard.press("Escape")
    expect(button("How it works")).to_be_focused()
    folder = tmp / "input/fsh"
    folder.mkdir(parents=True)
    for c in cases:
        button(c["title"]).click()
        expect(page.locator("h1")).to_have_text(c["question"])
        expect(page.locator(".finding")).to_have_text("New failure")
        expect(source.locator(".added").first).to_be_visible()
        expect(source).to_have_text(c["after"]["fsh"])
        trial = c["trial"]
        rows = page.locator(".example")
        expect(rows).to_have_count(len(c["examples"]))
        for index, item in enumerate(c["examples"]):
            row = rows.nth(index)
            expect(row.locator(".verdict")).to_have_text(
                [
                    "Failed"
                    if not r["valid"]
                    else "Warning"
                    if r["warnings"]
                    else "Passed"
                    for r in (
                        c["before"]["results"][index],
                        c["after"]["results"][index],
                    )
                ]
            )
            row.click()
            assert json.loads(source.text_content()) == item["resource"]
            if not c["before"]["results"][index]["valid"]:
                expect(page.locator(".finding")).to_have_text("Already failing")
            if c["after"]["results"][index]["warnings"]:
                expect(page.locator(".finding")).to_have_text("Passed with a warning")
        rows.nth(trial["index"]).click()
        page.locator(".trial").click()
        expect(page.locator(".finding")).to_have_text("Passes both versions")
        assert json.loads(download("Example JSON")) == trial["resource"]
        button("Copy link").click()
        url = page.evaluate("navigator.clipboard.readText()")
        assert url == f"{base}#{c['id']}/after/{trial['index'] + 1}/example/trial"
        page.reload()
        expect(button("Undo example change")).to_be_visible()
        assert json.loads(source.text_content()) == trial["resource"]
        profile = c["after"]["profile"]
        samples = json.loads(download("proposed workspace"))["samples"][profile["url"]]
        assert samples[trial["index"]] == trial["resource"]
        button("Undo example change").click()
        expect(page.locator(".finding")).to_have_text("New failure")
        button("Original " + c["beforeLabel"]).click()
        expect(page.locator(".finding")).to_have_text("Passes the original rule")
        button("FSH").click()
        old = download("FSH")
        assert old == c["before"]["fsh"]
        button("Proposed " + c["afterLabel"]).click()
        new = download("FSH")
        assert new == c["after"]["fsh"] and old != new
        button("Profile JSON").click()
        assert json.loads(download("Profile JSON")) == profile
        assert json.loads(download("proposed workspace")) == {
            "niten": 1,
            "profiles": [profile],
            "terminology": c["terminology"],
            "samples": {profile["url"]: [item["resource"] for item in c["examples"]]},
        }
        button("Patch").click()
        patch = download("Patch")
        button("Copy source").click()
        assert page.evaluate("navigator.clipboard.readText()") == patch == c["patch"]
        file = folder / (profile["id"] + ".fsh")
        file.write_text(old, encoding="utf-8")
        subprocess.run(
            ["git", "apply", "-"], cwd=tmp, input=patch, text=True, check=True
        )
        assert file.read_text(encoding="utf-8") == new
    shared = page.url
    page.get_by_role("link", name="Run locally").click()
    page.get_by_role("link", name="Back to demo").click()
    expect(page).to_have_url(shared)
    expect(button("Patch")).to_have_attribute("aria-pressed", "true")
    button("Next scenario").click()
    expect(page.locator("h1")).to_have_text(cases[0]["question"])
    page.go_back()
    expect(button("Patch")).to_have_attribute("aria-pressed", "true")
    page.goto(base + "#unknown/bad/999/file")
    expect(page.locator(".finding")).to_have_text("New failure")
    for width in [320, 375, 768, 860, 1280]:
        page.set_viewport_size({"width": width, "height": 790})
        for c in cases:
            button(c["title"]).click()
            button("View example JSON").click()
            expect(source).to_be_focused()
            assert page.evaluate(
                "document.documentElement.scrollWidth <= innerWidth"
            ), (width, c["id"])
            assert source.evaluate("s => s.scrollWidth <= s.clientWidth"), (
                width,
                c["id"],
            )
    assert page.evaluate("localStorage.length + sessionStorage.length") == 0


def main():
    assets = []
    for f in DIST.rglob("*"):
        assert not f.is_symlink()
        if f.is_file():
            path = f.relative_to(DIST).as_posix()
            assert re.fullmatch(
                r"index\.html|assets/(index-[\w-]+\.(js|css)|favicon-[\w-]+\.svg)", path
            ), path
            assets.append(path)
    assert len(assets) == 4
    cases = json.loads((DEMO / "cases.json").read_text(encoding="utf-8"))
    assert [c["id"] for c in cases] == ["patient", "reading", "binding"]
    with tempfile.TemporaryDirectory() as d, sync_playwright() as playwright:
        root = Path(d) / "public"
        shutil.copytree(DIST, root / "niten")
        with ThreadingHTTPServer(
            ("127.0.0.1", 0), partial(Static, directory=root)
        ) as server:
            Thread(target=server.serve_forever, daemon=True).start()
            base = f"http://127.0.0.1:{server.server_port}/niten/"
            browser = playwright.chromium.launch()
            page = browser.new_page(permissions=["clipboard-read", "clipboard-write"])
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on(
                "console",
                lambda m: errors.append(m.text) if m.type == "error" else None,
            )
            page.on("requestfailed", lambda r: errors.append(r.url))
            page.on(
                "response", lambda r: errors.append(r.url) if r.status >= 400 else None
            )

            def restrict(route):
                req = route.request
                if req.url.startswith("blob:"):
                    return route.continue_()
                url = urlsplit(req.url)._replace(fragment="").geturl()
                if req.method != "GET" or url not in {
                    base,
                    *(base + f for f in assets),
                }:
                    errors.append(req.url)
                    return route.abort()
                route.continue_()

            page.route("**/*", restrict)
            try:
                review(page, base, cases, Path(d))
                assert not errors, errors
            finally:
                browser.close()
                server.shutdown()
    print(
        "Demo passed: review, trial, undo, links, workspaces, FSH patches, responsive layout and network isolation"
    )


if __name__ == "__main__":
    main()
