"""Select a complete, verified preview from the native workflow at site build time."""

import json
import subprocess
from pathlib import Path

NAMES = {
    "Niten-macOS-Apple-Silicon.zip",
    "niten.exe",
    "Niten-Linux-amd64.deb",
    "niten-linux-x64.tar.gz",
}


def api(path):
    result = subprocess.check_output(
        ["gh", "api", f"repos/octofhir/niten/actions/{path}"], timeout=45
    )
    return json.loads(result)


def latest(fetch=api):
    query = "workflows/binary.yml/runs?event=workflow_dispatch&branch=main&status=success&per_page=5"
    for run in fetch(query)["workflow_runs"]:
        if (
            run["head_repository"]["full_name"] != "octofhir/niten"
            or run["head_branch"] != "main"
            or run["conclusion"] != "success"
            or run["event"] != "workflow_dispatch"
        ):
            continue
        build = int(run["id"])
        items = fetch(f"runs/{build}/artifacts")["artifacts"]
        files = {
            item["name"]: {
                "id": int(item["id"]),
                "size": int(item["size_in_bytes"]),
                "expires": item["expires_at"],
            }
            for item in items
            if not item["expired"] and item["name"] in NAMES
        }
        if files.keys() == NAMES:
            return {"run": build, "files": files}
    return None


if __name__ == "__main__":
    Path("demo/preview.json").write_text(json.dumps(latest()), encoding="utf-8")
