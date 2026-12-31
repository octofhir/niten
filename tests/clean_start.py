"""Launch an unpacked niten, niten.exe or Niten.app/Contents/MacOS/Niten twice."""

import argparse
import os
import signal
import socket
import subprocess
import tempfile
from contextlib import contextmanager
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from standalone import HOST, wait_ready

EDIT = "Synthetic patient name for the portable editor"


@contextmanager
def launch(binary, root, home):
    # Restrict only Niten, leaving Playwright and its browser on the test host.
    # No registry cache, database override, project checkout or tools on PATH.
    env = {
        k: v
        for k, v in os.environ.items()
        if k.upper() in {"SYSTEMROOT", "WINDIR", "COMSPEC", "LANG", "LC_ALL"}
    }
    with socket.socket() as sock:
        sock.bind((HOST, 0))
        port = sock.getsockname()[1]
    env.update(
        PATH="",
        HOME=str(home),
        USERPROFILE=str(home),
        TMPDIR=str(root),
        TMP=str(root),
        TEMP=str(root),
        PORT=str(port),
        NITEN_NO_OPEN="1",
    )
    url = f"http://{HOST}:{port}/"
    with tempfile.TemporaryFile() as log:
        process = subprocess.Popen(
            [str(binary)],
            cwd=root,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=subprocess.STDOUT,
            start_new_session=os.name != "nt",
        )
        try:
            wait_ready(process, port)
            yield url
            assert process.poll() is None, "Niten exited before the shutdown request"
            process.terminate()
            status = process.wait(timeout=20)
            if os.name != "nt":
                assert status == 0, status
            log.seek(0)
            assert (
                f"Niten ready at {url}"
                in log.read().decode(errors="replace").splitlines()
            )
            # Check for a surviving listener (including a macOS helper) without
            # rebinding a Windows socket that could still be in TIME_WAIT.
            with socket.socket() as probe:
                probe.settimeout(2)
                assert probe.connect_ex((HOST, port)) != 0, "Niten is still running"
        except BaseException:
            if os.name != "nt":
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            elif process.poll() is None:
                process.kill()
            process.wait(timeout=10)
            log.seek(0)
            print(log.read().decode(errors="replace")[-4000:])
            raise


def check_editor(browser, url, restart):
    # New browser storage and a new port on restart rule out a cached draft.
    errors = []
    context = browser.new_context(
        viewport={"width": 1366, "height": 900}, service_workers="block"
    )

    def local_only(route):
        if route.request.url.startswith(url):
            return route.continue_()
        errors.append("External request: " + route.request.url)
        route.abort()

    context.route("**/*", local_only)
    page = context.new_page()
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        page.goto(url)
        welcome = page.get_by_role("region", name="Welcome to Niten")
        if restart:
            expect(page.locator("footer")).to_contain_text(
                "Example failed", timeout=30000
            )
            expect(welcome).to_have_count(0)
        else:
            expect(welcome).to_be_visible()
            expect(page.locator("footer")).to_contain_text(
                "1 of 2 examples passed", timeout=30000
            )
            welcome.get_by_role("button", name="Try a rule").click()
            practice = page.get_by_role("dialog")
            expect(practice.locator("summary").first).to_contain_text(
                "Passed", timeout=30000
            )
            practice.get_by_role("button", name="Patient.identifier.use").click()
            practice.get_by_role("combobox", name="Minimum").select_option("1")
            expect(practice.locator("summary").first).to_contain_text(
                "New failure", timeout=30000
            )
            practice.get_by_role("button", name="Undo rule change").click()
            expect(practice).to_contain_text("Example 1 passes again", timeout=30000)
            practice.get_by_role("button", name="Open field in editor").click()
            expect(practice).to_have_count(0)
        page.locator('.treeitem[title="Patient.name"]').click()
        short = page.get_by_label("Short description", exact=True)
        if restart:
            expect(short).to_have_value(EDIT)
        else:
            short.fill(EDIT)
            with page.expect_response("**/api/workspace/save") as saved:
                short.press("Tab")
            assert saved.value.ok, saved.value.text()
        expect(page.locator("header .save")).to_have_text("Saved in SQLite")
        assert not errors, errors
    finally:
        context.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    binary = parser.parse_args().binary.resolve(strict=True)
    with (
        tempfile.TemporaryDirectory(prefix="Niten portable ") as directory,
        sync_playwright() as pw,
    ):
        root = Path(directory)
        home = root / "FHIR Équipe"
        home.mkdir()
        database = home / ".niten/workspace.sqlite"
        browser = pw.chromium.launch()
        try:
            for restart in (False, True):
                with launch(binary, root, home) as url:
                    check_editor(browser, url, restart)
                with database.open("rb") as db:
                    assert db.read(16) == b"SQLite format 3\0"
                assert not (home / ".fhir/packages").exists()
        finally:
            browser.close()
    print(
        f"{binary.name} passed offline practice, default SQLite save, restart and shutdown"
    )


if __name__ == "__main__":
    main()
