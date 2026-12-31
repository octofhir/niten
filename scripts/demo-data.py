"""Build the public review cases from fixed synthetic inputs with the Niten CLI."""

import argparse
import json
import os
import subprocess
from copy import deepcopy
from difflib import unified_diff
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BINARY = os.environ.get("NITEN_BINARY", ROOT / "engine/target/debug/niten")


def run(command, workspace, **options):
    request = {
        "workspace": workspace,
        "url": workspace["profiles"][0]["url"],
        **options,
    }
    proc = subprocess.run(
        [BINARY, command],
        input=json.dumps(request),
        capture_output=True,
        check=False,
        encoding="utf-8",
        timeout=60,
    )
    if proc.returncode:
        raise RuntimeError(
            f"niten {command} failed for {request['url']}: {proc.stderr or proc.stdout}"
        )
    return json.loads(proc.stdout)


def version(workspace):
    (profile,) = workspace["profiles"]
    exported = run("export", workspace, format="fsh")
    if exported["issues"]:
        raise ValueError(
            f"{profile['name']} cannot be represented in FSH: {exported['issues']}"
        )
    checked = run("validate", workspace)
    results = checked["results"]
    if checked["baseValidity"] != [True] * len(results) or any(
        r.get("incomplete") for r in results
    ):
        raise ValueError(
            f"{profile['name']} needs complete checks and base-valid examples"
        )
    for row in results:
        row.setdefault("warnings", [])
    return {"profile": profile, "fsh": exported["content"], "results": results}


def case(before, after, *, path, names, failures, new_failure, adjustment, **details):
    changes = run("diff", before, other=after)["changes"]
    if [change["id"] for change in changes] != [path]:
        raise ValueError(f"Expected one differential change at {path}")
    old, new = version(before), version(after)
    resources = after["samples"][new["profile"]["url"]]
    if (
        before["samples"] != after["samples"]
        or before["terminology"] != after["terminology"]
    ):
        raise ValueError(f"Examples and terminology must stay fixed for {path}")

    # Each example has a specific role in the walkthrough. Fail the build if
    # the engine no longer reports the expected impact for the named examples.
    for snapshot, expected in [(old, failures), (new, failures | {new_failure})]:
        rows = snapshot["results"]
        actual = {i for i, row in enumerate(rows) if not row["valid"]}
        if len(rows) != len(resources) or actual != expected:
            raise ValueError(f"Unexpected results for {path}: {rows}")

    # Try a single change to the example without changing the rule.
    resource = {**resources[new_failure], **adjustment}
    trial = {"index": new_failure, "resource": resource}
    for revision, source in [("before", before), ("after", after)]:
        workspace = {**source, "samples": {new["profile"]["url"]: [resource]}}
        checked = run("validate", workspace)
        (result,) = checked["results"]
        if (
            checked["baseValidity"] != [True]
            or not result["valid"]
            or result.get("incomplete")
            or result.get("warnings")
        ):
            raise ValueError(f"Unexpected trial result for {path}: {result}")
        result.setdefault("warnings", [])
        trial[revision] = result

    filename = f"input/fsh/{new['profile']['id']}.fsh"
    patch = unified_diff(
        old["fsh"].splitlines(keepends=True),
        new["fsh"].splitlines(keepends=True),
        fromfile="a/" + filename,
        tofile="b/" + filename,
    )
    return {
        **details,
        "path": path,
        "trial": trial,
        "examples": [
            {"name": n, "resource": r} for n, r in zip(names, resources, strict=True)
        ],
        "terminology": after["terminology"],
        "before": old,
        "after": new,
        "patch": "".join(patch),
    }


def patient():
    url = "https://example.org/niten/StructureDefinition/clinic-patient"
    path = "Patient.identifier.use"
    profile = {
        "resourceType": "StructureDefinition",
        "id": "clinic-patient",
        "name": "ClinicPatient",
        "url": url,
        "status": "draft",
        "fhirVersion": "4.0.1",
        "kind": "resource",
        "abstract": False,
        "type": "Patient",
        "baseDefinition": "http://hl7.org/fhir/StructureDefinition/Patient",
        "derivation": "constraint",
        "differential": {
            "element": [
                {
                    "id": "Patient.identifier",
                    "path": "Patient.identifier",
                    "min": 1,
                    "mustSupport": True,
                }
            ]
        },
    }
    system = "https://example.org/mrn"
    examples = [
        {
            "resourceType": "Patient",
            "id": "example-1",
            "identifier": [{"system": system, "value": "P001"}],
        },
        {
            "resourceType": "Patient",
            "id": "example-2",
            "identifier": [{"use": "official", "system": system, "value": "P002"}],
        },
        {"resourceType": "Patient", "id": "example-3", "active": True},
    ]
    before = {
        "niten": 1,
        "profiles": [profile],
        "samples": {url: examples},
        "terminology": [],
    }
    after = deepcopy(before)
    after["profiles"][0]["differential"]["element"].append(
        {"id": path, "path": path, "min": 1}
    )
    return case(
        before,
        after,
        id="patient",
        title="Patient identifiers",
        path=path,
        question="Should every patient identifier specify its use?",
        beforeLabel="Optional",
        afterLabel="Required",
        explanation="The clinic already requires an identifier. Compare the rules to see which patients would need an update.",
        names=["Identifier without use", "Official identifier", "Missing identifier"],
        failures={2},
        new_failure=0,
        adjustment={
            "identifier": [{"system": system, "value": "P001", "use": "official"}]
        },
    )


def reading():
    after = json.loads(
        (ROOT / "examples/device-reading.json").read_text(encoding="utf-8")
    )
    before = deepcopy(after)
    rules = before["profiles"][0]["differential"]["element"][0]["constraint"]
    rules[:] = [rule for rule in rules if rule["key"] != "reading-1"]
    return case(
        before,
        after,
        id="reading",
        title="Device readings",
        path="Observation",
        question="Should a final reading always include a value?",
        beforeLabel="Value optional",
        afterLabel="Required if final",
        explanation="The new FHIRPath rule requires a value when the status is final. A missing time still raises a warning.",
        names=["Power reading", "Legacy metric", "Final without value", "Missing time"],
        failures={1},
        new_failure=2,
        adjustment={"valueBoolean": True},
    )


def binding():
    after = json.loads(
        (ROOT / "examples/device-state.json").read_text(encoding="utf-8")
    )
    before = deepcopy(after)
    elements = before["profiles"][0]["differential"]["element"]
    coded = next(e for e in elements if e["id"] == "Observation.value[x]")
    coded["binding"]["strength"] = "preferred"
    return case(
        before,
        after,
        id="binding",
        title="Device states",
        path="Observation.value[x]",
        question="Should every device state include an approved code?",
        beforeLabel="Preferred",
        afterLabel="Required",
        explanation="With a required binding, at least one coding must be in MeasuredStates. The set includes idle and running but excludes retired.",
        names=["Idle device", "Retired state", "Missing state", "Missing time"],
        failures={2},
        new_failure=1,
        adjustment={
            "valueCodeableConcept": {
                "coding": [
                    {
                        "system": "https://example.org/niten/CodeSystem/device-state",
                        "code": "running",
                    }
                ]
            }
        },
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    output = parser.parse_args().output
    cases = [patient(), reading(), binding()]
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(
        json.dumps(cases, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
