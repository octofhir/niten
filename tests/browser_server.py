"""Start a private server for each test. Never write to the developer's database."""

import atexit
import os
import socket
import subprocess
import time
from pathlib import Path
from urllib.request import urlopen
from uuid import uuid4


BINARY = os.environ.get("NITEN_BINARY", "engine/target/debug/niten" + (".exe" if os.name == "nt" else ""))


class BrowserServer:
    def __init__(self, project=None):
        self.project = project
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.port = sock.getsockname()[1]
        self.url = f"http://127.0.0.1:{self.port}/"
        self.db = Path(".evidence").resolve() / f"browser-{uuid4().hex}.sqlite"
        self.db.parent.mkdir(parents=True, exist_ok=True)
        atexit.register(self.close)
        self.start()

    def start(self):
        env = {**os.environ, "PORT": str(self.port), "NITEN_DB": str(self.db)}
        self.process = subprocess.Popen(
            [BINARY, "--no-open"] + (["--project", str(self.project)] if self.project else []),
            env=env, stdout=subprocess.DEVNULL
        )
        for _ in range(150):
            if self.process.poll() is not None:
                break
            try:
                with urlopen(self.url, timeout=1) as r:
                    if r.status == 200:
                        return
            except OSError:
                pass
            time.sleep(0.1)
        raise RuntimeError("Could not start test server")

    def stop(self):
        if self.process.poll() is None:
            self.process.terminate()
            self.process.wait(timeout=8)

    def close(self):
        self.stop()
        for suffix in (
            release + sidecar
            for release in ("", ".r5.sqlite", ".r6.sqlite")
            for sidecar in ("", "-shm", "-wal", "-journal")
        ):
            Path(str(self.db) + suffix).unlink(missing_ok=True)
        for file in self.db.parent.glob(self.db.name + "*.ig-*.sqlite*"):
            file.unlink(missing_ok=True)
