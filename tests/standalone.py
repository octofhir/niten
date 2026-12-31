"""Smoke-test a single copied executable. Run python tests/standalone.py /path/to/niten."""

import argparse
from contextlib import contextmanager
import errno
from http.client import HTTPConnection
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import subprocess
import tempfile
import time

from playwright.sync_api import expect, sync_playwright


HOST = "127.0.0.1"
R4 = Path(".fhir/packages/hl7.fhir.r4.core#4.0.1/package")
EDIT = "Synthetic name for the standalone restart test"


def wait_ready(process, port):
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f"Niten exited during startup with code {process.returncode}")
        connection = HTTPConnection(HOST, port, timeout=1)
        try:
            connection.request("GET", "/")
            response = connection.getresponse()
            if response.status == 200 and response.read():
                return
        except OSError:
            pass
        finally:
            connection.close()
        time.sleep(0.1)
    raise TimeoutError("Niten did not serve the editor within 60 seconds")


def verify_port_released(port):
    # A successful listen also rules out a child process left serving the app.
    deadline = time.monotonic() + 2
    while True:
        try:
            with socket.socket() as probe:
                if os.name != "nt":
                    probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                probe.bind((HOST, port))
                probe.listen()
                return
        except OSError as error:
            if error.errno != errno.EADDRINUSE or time.monotonic() >= deadline:
                raise
            time.sleep(0.05)


@contextmanager
def running(binary, env, port, *, restart=False):
    args = [str(binary)]
    if restart:
        env = {**env, "NITEN_NO_OPEN": "1", "PORT": str(port)}
    else:
        args.extend(["--no-open", "--port", str(port)])

    with tempfile.TemporaryFile() as log:
        process = subprocess.Popen(
            args,
            cwd=binary.parent,
            env=env,
            stdout=log,
            stderr=subprocess.STDOUT,
            start_new_session=os.name != "nt",
        )
        try:
            wait_ready(process, port)
            yield f"http://{HOST}:{port}/"
            assert process.poll() is None, "Niten exited before the shutdown request"
            if os.name == "nt" or restart:
                process.terminate()
            else:
                os.killpg(process.pid, signal.SIGINT)
            status = process.wait(timeout=15)
            if os.name != "nt":
                sig = signal.SIGTERM if restart else signal.SIGINT
                assert status in (0, -sig, 128 + sig), f"Unexpected exit code {status}"
            verify_port_released(port)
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


def check_compilers(page, url, has_core):
    response = page.request.post(
        url + "api/fsh",
        headers={"Origin": url.rstrip("/")},
        data={
            "files": [
                {
                    "name": "portable.fsh",
                    "text": "Profile: PortablePatient\nParent: Patient\nId: portable-patient\n* name MS\n",
                }
            ],
            "canonical": "https://example.org/portable",
            "fhirVersion": "4.0.1",
        },
        timeout=60000,
    )
    assert response.ok, response.text()
    result = response.json()
    if not has_core:
        assert result.get("needsCore") is True, result
        print("No local R4 package. Verified the setup prompt and skipped compilation.")
        return

    assert not result.get("diagnostics") and len(result.get("profiles", [])) == 1, result
    profile = result["profiles"][0]
    assert profile["url"] == "https://example.org/portable/StructureDefinition/portable-patient"
    assert any(
        e["id"] == "Patient.name" and e.get("mustSupport") is True
        for e in profile["differential"]["element"]
    ), profile
    assert "compatibility" not in result
    print("Embedded Maki compiled Patient.name without any tools on PATH")


def exercise(binary, root):
    home = root / "isolated home"
    home.mkdir()
    has_core = (Path.home() / R4 / "package.json").is_file()
    if has_core:
        shutil.copytree(Path.home() / R4, home / R4)

    database = home / "test workspace.sqlite"
    # Chromium and Playwright run in the test runner's usual environment.
    # Only Niten and its children receive this restricted environment.
    env = {
        key: value
        for key, value in os.environ.items()
        if key in ("SYSTEMROOT", "SystemRoot", "WINDIR", "COMSPEC", "LANG", "LC_ALL")
    }
    env.update(
        PATH="",
        HOME=str(home),
        USERPROFILE=str(home),
        TMPDIR=str(root),
        TMP=str(root),
        TEMP=str(root),
        XDG_CACHE_HOME=str(home / ".cache"),
        NITEN_DB=str(database),
        NITEN_PACKAGE_CACHE=str(home / "package cache"),
    )
    for flag, pattern in [("--version", r"\d+\.\d+\.\d+"), ("--help", r"--port\b")]:
        output = subprocess.check_output(
            [str(binary), flag], cwd=binary.parent, env=env, stderr=subprocess.STDOUT, text=True, timeout=30
        )
        assert re.search(pattern, output), output

    with socket.socket() as sock:
        sock.bind((HOST, 0))
        port = sock.getsockname()[1]

    errors = []
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for restart in (False, True):
            with running(binary, env, port, restart=restart) as url:
                # A fresh context prevents localStorage from masking a lost SQLite save.
                context = browser.new_context(viewport={"width": 1440, "height": 920})
                page = context.new_page()
                page.on("pageerror", lambda error: errors.append(str(error)))
                page.goto(url)
                expect(page.locator("header .brand")).to_contain_text("Niten", timeout=15000)
                page.locator('.treeitem[title="Patient.name"]').click()
                short = page.get_by_label("Short description", exact=True)
                if restart:
                    expect(short).to_have_value(EDIT)
                else:
                    page.get_by_role("button", name="Validate", exact=True).click()
                    expect(page.locator(".dock .test").first).to_contain_text("Passed", timeout=15000)
                    check_compilers(page, url, has_core)
                    short.fill(EDIT)
                    with page.expect_response("**/api/workspace/save") as saved:
                        short.press("Tab")
                    assert saved.value.ok, saved.value.text()
                    assert database.is_file()
                expect(page.locator("header .save")).to_have_text("Saved in SQLite")
                context.close()
                assert not errors, errors
        browser.close()
    print("Standalone editor, validation, SQLite restart and port release passed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    source = parser.parse_args().binary.resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="niten standalone ") as directory:
        root = Path(directory)
        install = root / "empty install"
        install.mkdir()
        executable = install / source.name
        shutil.copy2(source, executable)
        exercise(executable, root)
