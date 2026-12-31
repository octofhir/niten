"""Verify pinned FHIR compiler fixtures and install them in a fresh CI home (Python 3.12+)."""

import base64
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory


# dist.integrity (SHA-512) from https://packages2.fhir.org/packages/<id>.
# Cache only the original archives. Verify them again on every cache hit.
PACKAGES = json.loads(Path(__file__).with_name("fhir-core.json").read_bytes())


def install(cache: Path, home: Path) -> None:
    cache.mkdir(parents=True, exist_ok=True)
    root = home / ".fhir"
    root.mkdir(parents=True, exist_ok=True)
    if (root / "packages").exists():
        raise SystemExit("Use a fresh HOME for FHIR compiler fixtures.")
    with TemporaryDirectory(dir=root) as stage:
        for version, spec in PACKAGES.items():
            name = spec["name"]
            digest = base64.b64decode(spec["sha512"], validate=True)
            archive = cache / f"{name}-{version}.tgz"
            if not archive.exists():
                subprocess.run(
                    [
                        "curl", "--fail", "--silent", "--show-error", "--retry", "3",
                        "--max-time", "90", "--max-filesize", "67108864",
                        "--output", str(archive), f"https://packages-cdn.fhir.org/web/{archive.name}",
                    ],
                    check=True,
                )
            with archive.open("rb") as stream:
                if hashlib.file_digest(stream, "sha512").digest() != digest:
                    raise SystemExit(f"SHA-512 mismatch for {archive.name}")
                stream.seek(0)
                dest = Path(stage) / f"{name}#{version}"
                with tarfile.open(fileobj=stream, mode="r:gz") as package:
                    package.extractall(dest, filter="data")
            manifest = json.loads((dest / "package" / "package.json").read_bytes())
            if (manifest["name"], manifest["version"], manifest.get("fhirVersions", manifest.get("fhir-version-list"))) != (name, version, [version]):
                raise SystemExit(f"Unexpected manifest for {archive.name}")
            print(f"Verified {name}#{version}")
        Path(stage).rename(root / "packages")


if __name__ == "__main__":
    install(Path(sys.argv[1]), Path.home())
