"""Replay a synthetic Niten R4 package in an isolated Publisher project (Python 3.12+)."""

import argparse
import gzip
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zlib
from pathlib import Path
from xml.etree import ElementTree

JAR_SHA256 = "3d33d72c150fef1b2f9c9b1fcd81673621d96bd0a2f156425237419f5aaef0a8"
CORE = "hl7.fhir.r4.core#4.0.1"
TEMPLATE = "fhir2.base.template#1.1.1"
JAVA_PACKAGES = {
    TEMPLATE,
    "hl7.fhir.pubpack#0.2.14",
    "hl7.fhir.r5.core#5.0.0",
    "hl7.fhir.uv.extensions.r4#5.4.1",
    "hl7.fhir.uv.tools.r4#1.3.1",
    "hl7.fhir.xver-extensions#0.1.0",
    "hl7.terminology.r4#7.6.0",
}
LIMIT = 72 * 1024 * 1024


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def resources(archive):
    # Bound decompression before the tar parser sees any extended headers. Never
    # extract paths, scripts, templates or permissions supplied by the archive.
    require(archive.stat().st_size <= LIMIT, "Package too large")
    with gzip.open(archive) as compressed:
        raw = compressed.read(LIMIT + 1)
    require(len(raw) <= LIMIT, "Decompressed package too large")
    seen = set()
    total = 0
    with tarfile.open(mode="r:", fileobj=io.BytesIO(raw)) as files:
        for member in files:
            name = member.name
            total += member.size
            require(
                member.type in (tarfile.REGTYPE, tarfile.AREGTYPE)
                and member.sparse is None
                and 0 <= member.size <= total <= LIMIT
                and len(seen) < 4096
                and name.lower() not in seen
                and re.fullmatch(
                    r"package/(?:package\.json|(?:example/)?(?:\.index|[A-Z][a-zA-Z0-9]*-[a-zA-Z0-9.-]{1,64})\.json)",
                    name,
                ),
                f"Unsupported or duplicate entry: {name[:150]}",
            )
            seen.add(name.lower())
            if name.endswith("/.index.json"):
                continue
            content = files.extractfile(member).read()
            yield name, content, json.loads(content)


def stage(archive, project):
    incoming = project / "input"
    for folder in ("resources", "examples"):
        (incoming / folder).mkdir(parents=True)
    # Required by the template. Only the format header, no suppressions.
    (incoming / "ignoreWarnings.txt").write_text(
        "== Suppressed Messages ==\n", encoding="utf-8"
    )
    manifest = guide = None
    files = {}
    for name, content, item in resources(archive):
        if name == "package/package.json":
            manifest = item
            continue
        key = item["resourceType"] + "/" + item["id"]
        require(
            re.fullmatch(r"[A-Z][A-Za-z0-9]*/[A-Za-z0-9.-]{1,64}", key),
            "Invalid FHIR identity",
        )
        filename = key.replace("/", "-") + ".json"
        example = name.startswith("package/example/")
        require(
            name == ("package/example/" if example else "package/") + filename
            and key not in files,
            "Resource identity mismatch",
        )
        files[key] = name
        if item["resourceType"] == "ImplementationGuide" and not example:
            require(guide is None, "Expected only one ImplementationGuide")
            guide, igfile = item, filename
        else:
            (
                incoming / ("examples" if example else "resources") / filename
            ).write_bytes(content)

    require(guide and manifest, "Expected a Niten guide and package manifest")
    require(
        manifest["fhirVersions"] == guide["fhirVersion"] == ["4.0.1"]
        and manifest["name"] == guide["packageId"] == guide["id"]
        and manifest["version"] == guide["version"],
        "Expected matching R4 package and guide",
    )
    dependencies = manifest["dependencies"]
    pins = {f"{name}#{version}" for name, version in dependencies.items()}
    require(CORE in pins, "Missing R4 dependency")
    require(
        all(
            re.fullmatch(
                r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}#\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?", p
            )
            for p in pins
        ),
        "Expected exact package versions",
    )
    declared = {
        dep["packageId"] + "#" + dep["version"] for dep in guide.get("dependsOn", [])
    }
    require(pins == declared | {CORE}, "Guide and manifest dependencies differ")
    # Page sources aren't part of the tgz. Only supply our own resource paths.
    definition = guide["definition"]
    skipped_pages = definition.pop("page", None) is not None
    require(not definition.get("parameter"), "Unexpected IG build parameters")
    definition["parameter"] = [
        {"code": "path-resource", "value": f"input/{folder}"}
        for folder in ("resources", "examples")
    ]
    (incoming / igfile).write_text(json.dumps(guide), encoding="utf-8")
    (project / "ig.ini").write_text(
        f"[IG]\nig = input/{igfile}\ntemplate = {TEMPLATE}\n", encoding="utf-8"
    )
    return guide, files, pins, skipped_pages


def seed(cache, home, packages):
    target = home / ".fhir/packages"
    for pin in sorted(packages):
        source = cache / pin
        manifest = json.loads((source / "package/package.json").read_bytes())
        require(
            f"{manifest['name']}#{manifest['version']}" == pin,
            f"Wrong cached package {pin}",
        )
        require(
            not source.is_symlink()
            and not any(p.is_symlink() for p in source.rglob("*")),
            f"Symlink in {pin}",
        )
        shutil.copytree(source, target / pin)
    return target


def issue_path(path, message):
    # A missing child is reported against its existing parent.
    field = re.match(r"Required element '([A-Za-z0-9\[\]]+)' is missing", message)
    if field:
        return path + "." + field[1]
    sliced = re.match(r"Slice '([A-Z][^']+:[^']+)':", message)
    if sliced:
        return sliced[1]
    missing = re.search(r"the element ([A-Za-z0-9.]+) is mandatory", message)
    if missing and missing[1].startswith(path + "."):
        return missing[1]
    if message.startswith(path + ".") and ":" in message:
        return message.split(":", 1)[0]
    return path


def report(output, guide, files):
    qa = json.loads((output / "qa.json").read_bytes())
    require(
        not qa.get("exception")
        and qa["package-id"] == guide["packageId"]
        and qa["ig-ver"] == guide["version"]
        and qa["version"] == "4.0.1",
        "Missing or mismatched QA",
    )
    with tarfile.open(output / "package.tgz", mode="r:gz") as package:
        counts = json.load(package.extractfile("package/other/validation-summary.json"))
    require(
        files.keys() <= counts.keys(),
        "Publisher skipped one or more exported resources",
    )
    issues = []
    if "issues" in qa:
        # igpub also reports package-level findings absent from the outcomes.
        for issue in qa["issues"]:
            key = Path(issue["file"]).stem.replace("-", "/", 1)
            issues.append(
                {
                    **issue,
                    "resource": key,
                    "file": files.get(key),
                    "path": issue_path(issue["path"], issue["message"]),
                }
            )
    else:
        # Java's package contains only resource-level outcomes. Its separate
        # QA bundle also identifies build failures and the original input files.
        tree = ElementTree.parse(output / "qa.xml")
        for outcome in tree.iter("{http://hl7.org/fhir}OperationOutcome"):
            source = outcome.find(
                "{*}extension[@url='http://hl7.org/fhir/StructureDefinition/operationoutcome-file']/{*}valueString"
            )
            key = (
                Path(source.attrib["value"]).stem.replace("-", "/", 1)
                if source is not None
                else None
            )
            for issue in outcome.findall("{*}issue"):
                location = issue.find("{*}expression")
                message = issue.find("{*}details/{*}text").attrib["value"]
                path = location.attrib["value"] if location is not None else ""
                issues.append(
                    {
                        "resource": key,
                        "file": files.get(key),
                        "severity": issue.find("{*}severity").attrib["value"],
                        "path": issue_path(path.removeprefix(f"{key}: "), message),
                        "message": message,
                    }
                )
    profiles = {
        entry["reference"]["reference"]: entry["exampleCanonical"]
        for entry in guide["definition"].get("resource", [])
        if entry.get("exampleCanonical")
    }
    for issue in issues:
        if issue["resource"] in profiles:
            issue["profile"] = profiles[issue["resource"]]
    return {
        "publisher": qa["tool"],
        "package": guide["packageId"] + "#" + guide["version"],
        "ok": not (
            qa["errs"]
            or qa["broken-links"]
            or any(c["errors"] for c in counts.values())
            or any(i["severity"] in ("error", "fatal") for i in issues)
        ),
        "qa": {k: qa[k] for k in ("errs", "warnings", "hints", "broken-links")},
        "resources": counts,
        "issues": issues,
    }


def run(args, home):
    project = home / "project"
    guide, files, pins, skipped_pages = stage(args.archive, project)
    if args.jar:
        with args.jar.open("rb") as jar:
            require(
                hashlib.file_digest(jar, "sha256").hexdigest() == JAR_SHA256,
                "Expected HL7 Publisher 3.0.12",
            )
        seed(args.cache, home, pins | JAVA_PACKAGES)
        cmd = [
            "java",
            "-Xmx2g",
            f"-Duser.home={home}",
            f"-Djava.io.tmpdir={home}",
            "-jar",
            str(args.jar.resolve()),
            "-ig",
            ".",
            "-generation-off",
            "-tx",
            "n/a",
            "-no-sushi",
            "-no-network",
        ]
        # The JAR bundles third-party template tasks. Enforce offline operation
        # outside the JVM as well as with Publisher's -no-network flag.
        if sys.platform == "darwin":
            cmd = [
                "/usr/bin/sandbox-exec",
                "-p",
                "(version 1)(allow default)(deny network*)",
                *cmd,
            ]
        elif sys.platform == "linux":
            cmd = ["unshare", "--user", "--map-root-user", "--net", "--", *cmd]
        else:
            raise ValueError(
                "Java verification needs macOS sandbox-exec or Linux network namespaces"
            )
    else:
        cache = seed(args.cache, home, pins)
        cmd = [
            str(args.igpub.resolve()),
            "build",
            ".",
            "--package-cache-folder",
            str(cache),
            "--json",
        ]
    result = subprocess.run(
        cmd,
        check=False,
        cwd=project,
        timeout=420,
        env={"PATH": os.environ["PATH"], "HOME": str(home), "TMPDIR": str(home)},
        stdout=sys.stderr,
        stderr=sys.stderr,
    )
    require(
        result.returncode in ((0,) if args.jar else (0, 1)), "Publisher build failed"
    )
    data = report(project / "output", guide, files)
    if args.jar:
        data["publisher"] = "HL7 IG Publisher 3.0.12"
    elif result.returncode:
        data["ok"] = False
    data["pagesOmitted"] = skipped_pages
    return data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--cache", type=Path, required=True)
    engine = parser.add_mutually_exclusive_group(required=True)
    engine.add_argument("--igpub", type=Path)
    engine.add_argument("--jar", type=Path)
    args = parser.parse_args()
    try:
        with tempfile.TemporaryDirectory(prefix="niten-publisher-") as temp:
            data = run(args, Path(temp))
        print(json.dumps(data, indent=2))
        return 0 if data["ok"] else 1
    except (
        ElementTree.ParseError,
        OSError,
        ValueError,
        KeyError,
        TypeError,
        AttributeError,
        IndexError,
        RecursionError,
        EOFError,
        tarfile.TarError,
        zlib.error,
        subprocess.TimeoutExpired,
    ) as exc:
        print(json.dumps({"ok": False, "error": str(exc)}))
        return 2


if __name__ == "__main__":
    sys.exit(main())
