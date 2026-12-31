"""Exercise the terminology editors in isolated workspaces."""

import json
from playwright.sync_api import sync_playwright, expect
from browser_server import BrowserServer
from pathlib import Path

with sync_playwright() as pw:
    server = BrowserServer()
    browser = pw.chromium.launch()
    p = browser.new_page(viewport={"width": 1360, "height": 980})
    errors = []
    p.on("pageerror", lambda e: errors.append(str(e)))
    p.on(
        "console",
        lambda e: errors.append(e.text) if e.type in ("error", "warning") else None,
    )
    p.set_default_timeout(6500)
    p.goto(server.url, timeout=30000)

    def btn(name):
        (p.locator("form") if p.locator("form").count() else p).get_by_role(
            "button", name=name, exact=True
        ).first.click()

    def field(name):
        return p.locator("form").get_by_label(name, exact=True).last

    system = "https://example.org/fhir/CodeSystem/visit-codes"
    try:
        for tag in ["R4", "R5", "R6"]:
            if tag != "R4":
                p.locator("header .version").click()
                p.locator('[aria-label="FHIR release"] .lineitem').filter(
                    has_text=tag
                ).click()
                expect(p.locator("header .version")).to_have_text(tag)
            btn("Terminology")
            btn("New code system")
            field("Name").fill("VisitCodes")
            field("Version").fill("1.0.0")
            btn("Concepts")
            field("Code").fill("visit")
            field("Display").fill("Visit")
            btn("Add child code")
            field("Code").fill("visit")
            btn("Save CodeSystem")
            expect(p.get_by_role("alert")).to_contain_text("Duplicate code")
            field("Code").fill("home")
            field("Display").fill("Home visit")
            field("Definition").fill("A visit at home.")
            for lang, label in [
                ("es", "Visita domiciliaria"),
                ("fr", "Visite à domicile"),
            ]:
                p.get_by_role("button", name="Add designation", exact=True).last.click()
                field("Language tag").fill(lang)
                field("Designation").fill(label)
            p.locator(".tx-editor").screenshot(path=".evidence/codes-" + tag + ".png")
            btn("FHIR JSON")
            draft = json.loads(p.locator(".tx-json").inner_text())
            assert (
                draft["count"] == 2
                and draft["concept"][0]["concept"][0]["code"] == "home"
            )
            btn("Save CodeSystem")
            btn("Compose value set")
            field("Name").fill("VisitModes")
            btn("Composition")
            btn("Include system")
            field("System URI").fill(system)
            field("System version").fill("1.0.0")
            btn("Exclude codes")
            field("System URI").fill(system)
            field("Code").fill("missing")
            btn("Save ValueSet")
            expect(p.get_by_role("alert")).to_contain_text("Unknown code")
            field("Code").fill("visit")
            p.locator(".tx-editor").screenshot(path=".evidence/set-" + tag + ".png")
            with p.expect_request(
                lambda req: (
                    req.url.endswith("/api/check") and req.post_data_json.get("expand")
                )
            ) as check:
                btn("Expansion")
            assert (
                check.value.post_data_json["examples"] == []
                and "txServer" not in check.value.post_data_json
            )
            expect(p.locator(".tx-editor")).to_contain_text("Local expansion · 1 code")
            expect(p.locator(".tx-rule")).to_contain_text("Home visit")
            field("Display language").select_option("es")
            expect(p.locator(".tx-rule")).to_contain_text("Visita domiciliaria")
            btn("Save ValueSet")
            btn("Edit VisitCodes")
            expect(field("Canonical URL")).to_be_disabled()
            btn("Concepts")
            field("Display").fill("Home appointment")
            btn("Save CodeSystem")
            btn("Edit VisitModes")
            btn("Composition")
            btn("Include filter")
            p.locator(".tx-rule").nth(1).get_by_label("System URI").fill(system)
            field("Value").fill("visit")
            btn("FHIR JSON")
            assert (
                json.loads(p.locator(".tx-json").inner_text())["compose"]["include"][1][
                    "filter"
                ][0]["op"]
                == "is-a"
            )
            p.once("dialog", lambda d: d.accept())
            p.keyboard.press("Escape")
            btn("New concept map")
            field("Name").fill("VisitMapping")
            field("Version").fill("1.0.0")
            btn("Mappings")
            field("Source system").fill("https://example.org/fhir/CodeSystem/legacy")
            field("Target system").fill(system if tag == "R4" else system + "|1.0.0")
            if tag == "R4":
                field("Target version").fill("1.0.0")
            field("Source code").fill("H")
            field("Source display").fill("House call")
            field("Target code").fill("unknown")
            btn("Save ConceptMap")
            expect(p.get_by_role("alert")).to_contain_text("Unknown target code")
            field("Target code").fill("home")
            field("Target display").fill("Home appointment")
            p.locator(".tx-editor").screenshot(path=".evidence/map-" + tag + ".png")
            btn("Add source")
            field("Source code").fill("X")
            p.get_by_role("button", name="Mark unmapped").last.click()
            btn("Lookup")
            field("Display language").select_option("fr")
            expect(p.locator(".tx-rule")).to_contain_text("Visite à domicile")
            p.locator(".tx-editor").screenshot(path=".evidence/lookup-" + tag + ".png")
            field("Look up source code").fill("X")
            expect(p.locator(".tx-rule")).to_contain_text("Explicitly unmapped")
            btn("Save ConceptMap")
            btn("Done")
            expect(p.locator("header .save")).to_have_text("Saved in SQLite")
            p.reload()
            expect(p.locator("header .version")).to_have_text(tag)
            btn("Export")
            with p.expect_download() as event:
                btn("Workspace · JSON with examples")
            w = json.loads(event.value.path().read_text())
            p.keyboard.press("Escape")
            cs, vs, mapping = w["terminology"]
            assert mapping["resourceType"] == "ConceptMap"
            group = mapping["group"][0]
            assert (
                group["element"][0]["target"][0][
                    "equivalence" if tag == "R4" else "relationship"
                ]
                == "equivalent"
            )
            assert group["element"][1] == (
                {"code": "X", "target": [{"equivalence": "unmatched"}]}
                if tag == "R4"
                else {"code": "X", "noMap": True}
            )
            assert cs["concept"][0]["concept"][0]["designation"][1]["language"] == "fr"
            assert cs["concept"][0]["concept"][0]["display"] == "Home appointment"
            assert vs["compose"] == {
                "include": [{"system": system, "version": "1.0.0"}],
                "exclude": [{"system": system, "concept": [{"code": "visit"}]}],
            }
            Path(".evidence/maps-" + tag + ".json").write_text(json.dumps(w, indent=2))
            print(tag, "OK")
        assert not errors, errors[:2]
    except Exception:
        print(errors[:2], p.locator("body").inner_text()[-450:])
        raise
    finally:
        browser.close()
        server.close()
