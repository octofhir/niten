"""Round-trip a disposable IG through the embedded browser UI and real Maki."""

from pathlib import Path
from tempfile import TemporaryDirectory

from browser_server import BrowserServer
from playwright.sync_api import expect, sync_playwright


with TemporaryDirectory(prefix="niten-guide-") as path, sync_playwright() as pw:
    root = Path(path)
    source = root / "input/fsh/clinical/Patient.fsh"
    shared = root / "input/fsh/common.fsh"
    config = root / "sushi-config.yaml"
    original = (
        "\ufeffProfile: ClinicPatient\r\nParent: Patient\r\nId: clinic-patient\r\n"
        "* insert Registered\r\n* birthDate 1..1 // required on admission"
    ).encode()
    edited = original.replace(b"1..1 //", b"1..1 MS //")
    fixture = {
        config: b"id: org.example.clinic\ncanonical: https://example.org/clinic\nname: Clinic\n"
                b"title: Outpatient care\nversion: 0.1.0\nfhirVersion: 4.0.1\n"
                b"dependencies:\n  hl7.fhir.us.core: 6.1.0\n",
        shared: b"// registration\r\nRuleSet: Registered\r\n* name 1..* MS\r\n",
        source: original,
        root / "input/examples/example.json": b'{"resourceType":"Patient","id":"synthetic","text":{"div":"hidden marker"}}',
        root / "input/pagecontent/index.md": b"# Introduction\n",
        root / "fsh-generated/resources/ignored.json": b"{}",
    }
    for file, content in fixture.items():
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(content)

    def verify(changes=None):
        expected = {**fixture, **(changes or {})}
        assert {f: f.read_bytes() for f in root.rglob("*") if f.is_file()} == expected

    server = BrowserServer(root)
    browser = pw.chromium.launch()
    page = browser.new_page(viewport={"width": 1380, "height": 900})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "warning" else None)
    page.set_default_timeout(12000)
    button = lambda name: page.get_by_role("button", name=name, exact=True)
    dialog = page.get_by_role("dialog")
    support = page.get_by_role("checkbox", name="S Must Support")
    url = server.url + "?open=ig"

    def post(route, **data):
        return page.request.post(server.url + "api/" + route, data=data, headers={"Origin": server.url[:-1]}).json()

    def saved():
        expect(button("Draft saved")).to_be_visible()

    def review():
        button("Review changes").click()
        expect(dialog).to_contain_text("Maki checked", timeout=20000)
        expect(dialog).to_contain_text("Line 5")
        expect(dialog).to_contain_text("1..1 MS // required on admission")
        expect(button("Save to FSH file")).to_be_enabled()

    assert "error" in post("folder/read", project=str(root), path=str(root))
    assert "error" in post("workspace/read", project="a" * 64)
    page.goto(url)
    expect(dialog).to_contain_text("Outpatient care")
    expect(dialog).to_contain_text("input/fsh/clinical/Patient.fsh")
    report = post("folder/start", path="/")
    assert "hidden marker" not in str(report)
    project = report["project"]
    assert post("workspace/read", project=project)["revision"] == 0
    assert "error" in post("folder/apply", project=project, file=str(source), text="unreviewed")
    button("RuleSet Registered Line 2").click()
    expect(dialog.locator("mark")).to_contain_text("RuleSet: Registered")
    button("Resources 1").click()
    expect(dialog).to_contain_text("Example · Patient/synthetic")
    button("Pages 1").click()
    expect(dialog).to_contain_text("Introduction")
    button("Dependencies 1").click()
    expect(dialog).to_contain_text("hl7.fhir.us.core")
    verify()
    button("Open profiles").click()
    saved()
    assert post("workspace/read")["revision"] == 0
    assert post("workspace/read", project=project)["workspace"]["folderFingerprint"] == report["fingerprint"]

    # Changing a shared rule must not silently append a local override.
    button("Shared RuleSet · input/fsh/common.fsh · Line 3").click()
    expect(dialog.locator("mark")).to_contain_text("* name 1..* MS")
    button("Close").click()
    support.uncheck()
    saved()
    button("Review changes").click()
    expect(dialog.get_by_role("alert")).to_contain_text("RuleSet")
    expect(button("Save to FSH file")).to_have_count(0)
    button("Cancel").click()
    button("Undo (⌘ Z)").click()
    saved()
    button("birthDate 1..1").click()
    expect(button("input/fsh/clinical/Patient.fsh · Line 5")).to_be_visible()
    support.check()
    review()
    verify()
    # Simulate a teammate changing another input, after the preview.
    external = fixture[config] + b"# external edit\n"
    config.write_bytes(external)
    button("Save to FSH file").click()
    expect(dialog.get_by_role("alert")).to_contain_text("folder changed")
    verify({config: external})
    button("View folder").click()
    expect(dialog).to_contain_text("differs from this draft")
    button("Reload from folder").click()
    expect(dialog).to_contain_text("previous saved draft")
    button("Replace draft").click()
    saved()
    fixture[config] = external
    button("birthDate 1..1").click()
    support.check()
    saved()
    # The browser cannot reuse a ticket or override a reviewed file path.
    snap = post("workspace/read", project=project)
    args = dict(project=project, fingerprint=snap["workspace"]["folderFingerprint"],
                revision=snap["revision"], url=snap["workspace"]["profiles"][0]["url"])
    assert "error" in post("folder/preview", **{**args, "revision": 0})
    plan = post("folder/preview", **args)
    assert "text" not in plan and "compiled" not in plan and plan["file"] == "input/fsh/clinical/Patient.fsh"
    assert "error" in post("folder/apply", project=project, ticket="bogus")
    verify()
    review()
    button("Save to FSH file").click()
    expect(button("Undo file save")).to_be_visible(timeout=20000)
    saved()
    verify({source: edited})
    assert "error" in post("folder/apply", project=project, ticket=plan["ticket"])
    page.reload()
    saved()
    expect(button("birthDate S 1..1")).to_be_visible()
    button("Undo file save").click()
    button("Restore original file").click()
    expect(dialog).to_have_count(0)
    saved()
    verify()
    expect(button("birthDate S 1..1")).to_be_visible()
    # A newer saved draft in another tab invalidates an outstanding review.
    review()
    snap = post("workspace/read", project=project)
    workspace = snap["workspace"]
    workspace["samples"] = {args["url"]: [{"resourceType": "Patient", "id": "second-tab"}]}
    assert post("workspace/save", project=project, workspace=workspace, baseRevision=snap["revision"])["revision"] > snap["revision"]
    button("Save to FSH file").click()
    expect(dialog.get_by_role("alert")).to_contain_text("draft changed")
    verify()
    button("Cancel").click()
    button("Close folder").click()
    expect(button("CorePatient Patient")).to_be_visible()
    assert post("workspace/read")["revision"] == 0
    server.stop()
    server.start()
    assert "error" in post("folder/read", project=project)
    page.goto(url)
    button("Open profiles").click()
    saved()
    expect(button("birthDate S 1..1")).to_be_visible()
    verify()
    source.write_bytes(original + b"\r\n* invalidPath 1..1\r\n")
    page.goto(url)
    expect(dialog).to_contain_text("invalidPath")
    expect(button("Open profiles")).to_have_count(0)
    expect(dialog).to_contain_text("reading only")
    # Start in the release from the configuration, independent of the main tab.
    source.write_bytes(original)
    for version, tag in [("5.0.0", "R5"), ("6.0.0-ballot5", "R6")]:
        config.write_bytes(fixture[config].replace(b"4.0.1", version.encode()))
        page.goto(url)
        expect(dialog).to_contain_text("FHIR " + tag)
        button("Open profiles").click()
        saved()
        assert "release=" + tag in page.url
        expect(button("birthDate 1..1")).to_be_visible()
        assert post("workspace/read", project=project, fhirVersion=version)["revision"] == 1
        button("birthDate 1..1").click()
        support.check()
        review()
        button("Cancel").click()
        assert source.read_bytes() == original
    assert not errors, errors
    browser.close()
    server.close()
    print("Folder review, draft isolation, stale input, macro ownership, save, undo and reconnect passed")
