"""Never open the wrong service when another application has the default port."""

import os
import re
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from standalone import HOST, wait_ready


def check(binary, env, root):
    with tempfile.TemporaryFile() as log:
        process = subprocess.Popen(
            [binary], cwd=root, env=env, stdout=log, stderr=subprocess.STDOUT
        )
        try:
            deadline = time.monotonic() + 40
            while True:
                log.seek(0)
                output = log.read().decode(errors="replace")
                ready = re.search(
                    r"^Niten ready at http://127\.0\.0\.1:(\d+)/\r?$",
                    output,
                    re.MULTILINE,
                )
                if ready:
                    break
                assert process.poll() is None and time.monotonic() < deadline, output
                time.sleep(0.1)
            port = int(ready[1])
            assert port != 4638
            wait_ready(process, port)
        finally:
            if process.poll() is None:
                process.terminate()
            process.wait(timeout=15)
    print(f"{binary.name} avoided occupied port 4638")


def main():
    binary, *apps = [Path(arg).resolve(strict=True) for arg in sys.argv[1:]]
    with tempfile.TemporaryDirectory() as root, socket.socket() as listener:
        env = dict(os.environ, HOME=root, USERPROFILE=root, NITEN_NO_OPEN="1", PATH="")
        for name in ("PORT", "NITEN_DB", "NITEN_PACKAGE_CACHE"):
            env.pop(name, None)
        try:
            listener.bind((HOST, 4638))
            listener.listen()
        except OSError:
            # A developer may already be using 4638. Never contact or stop it.
            listener.close()
        for path in [binary, *apps]:
            check(path, env, root)
        for args, settings in [(["--port", "4638"], env), ([], dict(env, PORT="4638"))]:
            run = subprocess.run(
                [binary, *args],
                cwd=root,
                env=settings,
                check=False,
                capture_output=True,
                timeout=15,
            )
            assert run.returncode == 1 and b"4638" in run.stderr, run
        if listener.fileno() != -1:
            listener.settimeout(0.2)
            try:
                conn, _ = listener.accept()
            except TimeoutError:
                return
            conn.close()
            raise AssertionError("Unexpected probe of another service")


if __name__ == "__main__":
    main()
