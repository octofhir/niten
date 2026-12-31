"""Only complete, successful native builds should become download links."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from preview import NAMES, latest

RUN = {
    "id": 123,
    "event": "workflow_dispatch",
    "head_branch": "main",
    "head_repository": {"full_name": "octofhir/niten"},
    "conclusion": "success",
}
FILES = [
    {
        "id": i,
        "name": name,
        "size_in_bytes": i * 1024,
        "expires_at": "2030-01-31T01:00:00Z",
        "expired": False,
    }
    for i, name in enumerate(sorted(NAMES), 1)
]


class TestPreview(unittest.TestCase):
    def select(self, run, files):
        def fetch(path):
            if path.startswith("workflows/binary.yml/runs?"):
                return {"workflow_runs": [run]}
            self.assertEqual(path, "runs/123/artifacts")
            return {"artifacts": files}

        return latest(fetch)

    def test_allowlist(self):
        build = self.select(RUN, [*FILES, {**FILES[0], "name": "unrelated.txt"}])
        self.assertEqual(build["run"], 123)
        self.assertEqual(set(build["files"]), NAMES)
        self.assertEqual(build["files"][FILES[0]["name"]]["size"], 1024)

    def test_unavailable(self):
        self.assertIsNone(latest(lambda _path: {"workflow_runs": []}))
        self.assertIsNone(self.select(RUN, FILES[:-1]))
        self.assertIsNone(self.select(RUN, [{**FILES[0], "expired": True}, *FILES[1:]]))

    def test_unverified(self):
        for change in (
            {"head_branch": "other"},
            {"head_repository": {"full_name": "other/niten"}},
            {"event": "pull_request"},
            {"conclusion": "failure"},
        ):
            self.assertIsNone(self.select({**RUN, **change}, FILES))


if __name__ == "__main__":
    unittest.main()
