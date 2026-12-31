"""Test the optional Publisher adapter without Java, igpub, network or user caches."""

import argparse
import importlib.util
import io
import json
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/verify-publisher.py"
SPEC = importlib.util.spec_from_file_location("publisher", SCRIPT)
publisher = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(publisher)


def archive(path, items):
    with tarfile.open(path, "w:gz") as out:
        for name, item in items:
            entry = tarfile.TarInfo("package/" + name)
            if item is None:
                entry.type = tarfile.SYMTYPE
                entry.linkname = "../elsewhere"
                out.addfile(entry)
            else:
                content = json.dumps(item).encode()
                entry.size = len(content)
                out.addfile(entry, io.BytesIO(content))


class PublisherTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home = Path(folder.name)
        self.archive = self.home / "synthetic.tgz"
        self.guide = {
            "resourceType": "ImplementationGuide",
            "id": "test.local",
            "packageId": "test.local",
            "version": "1.0.0",
            "fhirVersion": ["4.0.1"],
            "definition": {"page": {"nameUrl": "index.html"}},
        }
        self.items = [
            (
                "package.json",
                {
                    "name": "test.local",
                    "version": "1.0.0",
                    "fhirVersions": ["4.0.1"],
                    "dependencies": {"hl7.fhir.r4.core": "4.0.1"},
                },
            ),
            ("ImplementationGuide-test.local.json", self.guide),
            ("example/Patient-one.json", {"resourceType": "Patient", "id": "one"}),
        ]

    def test_stage_only_json_and_keep_original(self):
        archive(self.archive, self.items)
        before = self.archive.read_bytes()
        guide, files, pins, omitted = publisher.stage(
            self.archive, self.home / "project"
        )
        self.assertTrue(omitted)
        self.assertEqual(pins, {publisher.CORE})
        self.assertEqual(files["Patient/one"], "package/example/Patient-one.json")
        self.assertNotIn("page", guide["definition"])
        self.assertEqual(before, self.archive.read_bytes())
        incoming = self.home / "project/input"
        self.assertEqual(
            (incoming / "ignoreWarnings.txt").read_bytes(),
            b"== Suppressed Messages ==\n",
        )
        self.assertTrue((incoming / "examples/Patient-one.json").exists())

    def test_fail_closed_on_unsafe_or_unsupported_inputs(self):
        for extra in [
            ("../example.json", {}),
            ("example/Patient-two.json", None),
            ("example/Patient-two.json", {"resourceType": "Patient", "id": "x/y"}),
            ("package.json", {}),
            ("script.sh", {}),
        ]:
            with self.subTest(extra=extra), tempfile.TemporaryDirectory() as root:
                archive(self.archive, [*self.items, extra])
                with self.assertRaises(ValueError):
                    publisher.stage(self.archive, Path(root))
        with (
            patch.object(publisher, "LIMIT", self.archive.stat().st_size),
            self.assertRaisesRegex(ValueError, "Decompressed"),
        ):
            list(publisher.resources(self.archive))

    def test_reject_manifest_only_dependency(self):
        self.items[0][1]["dependencies"]["org.example.missing"] = "1.0.0"
        archive(self.archive, self.items)
        with self.assertRaisesRegex(ValueError, "dependencies differ"):
            publisher.stage(self.archive, self.home / "project")

    def test_refuse_wrong_jar_before_start(self):
        archive(self.archive, self.items)
        with (
            self.assertRaisesRegex(ValueError, "3.0.12"),
            patch.object(publisher.subprocess, "run") as run,
        ):
            publisher.run(
                argparse.Namespace(archive=self.archive, jar=self.archive), self.home
            )
        run.assert_not_called()

    def test_publisher_errors_survive_successful_process(self):
        qa = {
            "package-id": "test.local",
            "ig-ver": "1.0.0",
            "version": "4.0.1",
            "tool": "java",
            "errs": 1,
            "warnings": 0,
            "hints": 0,
            "broken-links": 0,
        }
        (self.home / "qa.json").write_text(json.dumps(qa))
        (self.home / "qa.xml").write_text("""<Bundle xmlns="http://hl7.org/fhir">
            <entry><resource><OperationOutcome>
            <extension url="http://hl7.org/fhir/StructureDefinition/operationoutcome-file">
            <valueString value="input/examples/Patient-one.json"/></extension>
            <issue><severity value="error"/><details><text value="Patient.birthDate: minimum required = 1"/></details>
            <expression value="Patient/one: Patient"/></issue>
            </OperationOutcome></resource></entry></Bundle>""")
        archive(
            self.home / "package.tgz",
            [("other/validation-summary.json", {"Patient/one": {"errors": 1}})],
        )
        profile = "https://example.org/StructureDefinition/patient"
        self.guide["definition"]["resource"] = [
            {"reference": {"reference": "Patient/one"}, "exampleCanonical": profile}
        ]
        files = {"Patient/one": "package/example/Patient-one.json"}
        data = publisher.report(self.home, self.guide, files)
        self.assertFalse(data["ok"])
        self.assertEqual(data["issues"][0]["profile"], profile)
        self.assertEqual(data["issues"][0]["path"], "Patient.birthDate")
        self.assertEqual(data["issues"][0]["file"], files["Patient/one"])
        with self.assertRaisesRegex(ValueError, "skipped"):
            publisher.report(self.home, self.guide, {"Patient/two": "unused"})

    def test_octofhir_missing_field_and_java_slice(self):
        self.assertEqual(
            publisher.issue_path("Patient", "Required element 'birthDate' is missing"),
            "Patient.birthDate",
        )
        self.assertEqual(
            publisher.issue_path(
                "Patient",
                "Slice 'Patient.identifier:local': a matching slice is required",
            ),
            "Patient.identifier:local",
        )


if __name__ == "__main__":
    unittest.main()
