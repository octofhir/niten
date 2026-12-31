"""Exercise the packaged Windows dialog and quit button without opening a browser."""

import ctypes
import os
import socket
import subprocess
import sys
import tempfile
import time
from contextlib import closing
from ctypes import wintypes as win
from http.client import HTTPConnection
from pathlib import Path


def launcher_test(executable, root):
    user = ctypes.windll.user32
    callback = ctypes.WINFUNCTYPE(win.BOOL, win.HWND, win.LPARAM)
    user.EnumWindows.argtypes = [callback, win.LPARAM]
    user.GetWindowThreadProcessId.argtypes = [win.HWND, ctypes.POINTER(win.DWORD)]
    user.GetDlgItem.argtypes = [win.HWND, ctypes.c_int]
    user.GetDlgItem.restype = win.HWND
    user.IsWindowVisible.argtypes = [win.HWND]
    user.PostMessageW.argtypes = [win.HWND, win.UINT, win.WPARAM, win.LPARAM]
    user.SendMessageW.argtypes = [win.HWND, win.UINT, win.WPARAM, win.LPWSTR]
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]

    # Force the same dialog as an Explorer double-click even on a headless runner.
    env = {
        **os.environ,
        "USERPROFILE": str(root),
        "HOME": str(root),
        "PATH": "",
        "NITEN_NO_OPEN": "1",
        "PORT": str(port),
        "NITEN_DB": str(root / "workspace.sqlite"),
        "NITEN_PACKAGE_CACHE": str(root / "packages"),
    }
    proc = subprocess.Popen(
        [str(executable), "--desktop"],
        env=env,
        cwd=root,
        creationflags=subprocess.CREATE_NEW_CONSOLE,
    )
    found = []

    @callback
    def visit(window, _):
        pid = win.DWORD()
        user.GetWindowThreadProcessId(window, ctypes.byref(pid))
        # Open Niten, address field, Copy address and Quit Niten.
        if (
            pid.value == proc.pid
            and user.IsWindowVisible(window)
            and all(user.GetDlgItem(window, control) for control in (1, 101, 102, 103))
        ):
            found.append(window)
            return False
        return True

    try:
        deadline = time.monotonic() + 40
        while not found:
            assert proc.poll() is None, proc.returncode
            assert time.monotonic() < deadline, "Native launcher did not appear"
            user.EnumWindows(visit, 0)
            time.sleep(0.1)
        address = ctypes.create_unicode_buffer(128)
        user.SendMessageW(
            user.GetDlgItem(found[0], 101), 0x000D, len(address), address
        )  # WM_GETTEXT
        assert address.value == f"http://127.0.0.1:{port}/", address.value
        with closing(HTTPConnection("127.0.0.1", port, timeout=10)) as conn:
            conn.request("GET", "/")
            response = conn.getresponse()
            assert response.status == 200 and b"Niten" in response.read()
        quit_button = user.GetDlgItem(found[0], 103)
        # Send the Quit button's command directly even on a non-interactive desktop.
        assert user.PostMessageW(found[0], 0x0111, 103, quit_button)  # WM_COMMAND
        assert proc.wait(timeout=15) == 0, proc.returncode
        print("Windows launcher, local editor and Quit Niten passed")
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=10)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="Niten Windows ") as directory:
        launcher_test(Path(sys.argv[1]).resolve(strict=True), Path(directory))
