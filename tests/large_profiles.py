"""Repeatable R4 editor measurements. Compare medians on the same machine.

Run with NITEN_BINARY pointing to a standalone build. Set NITEN_US_CORE=1
to include the installed hl7.fhir.us.core#7.0.0 Patient profile. No downloads.

Times are in milliseconds. Open is one load through validation and FSH display.
The other metrics are medians after one warm-up. Search, select, edit and broad
include one frame after the UI reaches its target state. Checked includes edit,
debounce and both requests. HTTP durations come from Resource Timing. Rows
counts mounted tree items after the broad query, including ancestor context.
"""

import json
import os
from statistics import median

from browser_server import BrowserServer
from playwright.sync_api import sync_playwright

SLICES = 96
ROUNDS = 5
PATIENT = "http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient"


def profile(kind):
    return {
        "resourceType": "StructureDefinition",
        "id": "bench-" + kind.lower(),
        "name": "Bench" + kind,
        "url": "https://example.org/StructureDefinition/bench-" + kind.lower(),
        "type": kind,
        "fhirVersion": "4.0.1",
        "status": "draft",
        "kind": "resource",
        "abstract": False,
        "derivation": "constraint",
        "baseDefinition": "http://hl7.org/fhir/StructureDefinition/" + kind,
        "differential": {"element": []},
    }


def sliced(p):
    group = p["type"] + ".item"
    question = p["type"] == "Questionnaire"
    key = "linkId" if question else "sequence"
    target = "text" if question else "quantity"
    sibling = "type" if question else "productOrService"
    elements = p["differential"]["element"]
    elements.append(
        {
            "id": group,
            "path": group,
            "slicing": {
                "discriminator": [{"type": "value", "path": key}],
                "rules": "open",
            },
        }
    )
    for i in range(1, SLICES + 1):
        name = f"line{i:03}"
        row = group + ":" + name
        fixed = {"fixedString": name} if question else {"fixedPositiveInt": i}
        elements.extend(
            [
                {"id": row, "path": group, "sliceName": name, "min": 0, "max": "1"},
                {"id": row + "." + key, "path": group + "." + key, **fixed},
                {
                    "id": row + "." + sibling,
                    "path": group + "." + sibling,
                    "mustSupport": True,
                },
                {
                    "id": row + "." + target,
                    "path": group + "." + target,
                    "short": "Line " + str(i),
                },
            ]
        )
    return f"{group}:line{SLICES:03}.{target}", "item:line", group + ":line001"


def seed(page, server, kind):
    def post(route, **data):
        response = page.request.post(
            server.url + "api/" + route,
            headers={"Origin": server.url[:-1]},
            data={"fhirVersion": "4.0.1", **data},
        )
        assert response.ok, response.text()[:400]
        return response.json()

    p = profile(kind)
    w = {"niten": 1, "profiles": [p], "samples": {p["url"]: []}, "terminology": []}
    if kind == "Patient":
        pin = {"name": "hl7.fhir.us.core", "version": "7.0.0"}
        p["baseDefinition"] = PATIENT + "|" + pin["version"]
        package = post("packages", action="resolve", **pin, url=p["baseDefinition"])
        w["profiles"].extend(package["profiles"])
        w["dependencies"] = package["dependencies"]
        w["terminology"] = package["terminology"]
        assert w["dependencies"][PATIENT] == {**pin, "core": False}
        query = "Patient.address.period", "name", "Patient.name"
    else:
        query = sliced(p)
    assert post("workspace/save", baseRevision=0, workspace=w)["revision"] == 1
    return query


# Measure inside Chromium, excluding Python round trips. Instrument native calls
# only during the edit so synchronous draft costs can be examined separately.
PROBES = """
window.costs = null
for (const [obj, key] of [[window, 'structuredClone'], [Storage.prototype, 'setItem'], [JSON, 'stringify']]) {
    const original = obj[key]
    obj[key] = function (...args) {
        if (!window.costs) return original.apply(this, args)
        const start = performance.now()
        try { return original.apply(this, args) }
        finally { window.costs[key] += performance.now() - start }
    }
}
window.frame = () => new Promise(resolve => requestAnimationFrame(resolve))
window.until = async (what, test) => {
    const start = performance.now()
    do {
        await frame()
        if (test()) {
            // Allow a paint after the first frame with the requested result.
            await frame()
            return performance.now()
        }
    } while (performance.now() - start < 30000)
    throw Error('No visible result for ' + what + ' (' + document.querySelector('footer button')?.textContent + ')')
}
window.requestTime = (route, since) =>
    performance.getEntriesByName(location.origin + '/api/' + route)
        .find(r => r.startTime >= since && r.responseEnd)
window.ready = since => until('validation and FSH', () =>
    requestTime('check', since) && requestTime('fsh/preview', since) &&
    document.querySelector('.listing')?.textContent.includes('Profile:') &&
    document.querySelector('footer button')?.textContent.includes('Schema ready'))
"""

TRIAL = """
async ([target, broad, first]) => {
    const input = document.querySelector('#search')
    const row = id => document.querySelector('.treeitem[title="' + id + '"]')
    const selected = () => document.querySelector('#selected-element .treeitem')?.title === target
    const search = value => {
        input.focus()
        input.value = value
        input.dispatchEvent(new InputEvent('input', {bubbles:true}))
    }
    const press = key => input.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles:true}))
    const result = {}
    document.querySelector('[title="Collapse children"]').click()
    await until('collapse', () => !row(target))
    let start = performance.now()
    search(target)
    result.search = await until(target, () => row(target) && !row(first)) - start
    start = performance.now()
    press('Enter')
    result.select = await until('select', () => selected() && document.querySelector('.flags input')) - start
    const box = document.querySelector('.flags input')
    if (box.disabled) throw Error('Cannot edit ' + target)
    const expected = !box.checked
    window.costs = {structuredClone:0, stringify:0, setItem:0}
    start = performance.now()
    box.click()
    result.edit = await until('Must Support', () => selected() &&
        !!row(target).querySelector('[title="Must Support"]') === expected) - start
    Object.assign(result, window.costs)
    window.costs = null
    result.checked = await ready(start) - start
    result.previewHTTP = requestTime('fsh/preview', start).duration
    result.validationHTTP = requestTime('check', start).duration
    await until('save', () => requestTime('workspace/save', start))
    start = performance.now()
    search(broad)
    result.broad = await until('broad search', () =>
        row(first) && !row(target.split('.')[0] + '.id')) - start
    result.rows = document.querySelectorAll('.treeitem').length
    press('Escape')
    await until('clear', () => !input.value && selected())
    return result
}
"""


def benchmark(browser, kind):
    server = BrowserServer()
    page = browser.new_page(viewport={"width": 1440, "height": 920})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("response", lambda r: errors.append(r.url) if not r.ok else None)
    try:
        query = seed(page, server, kind)
        page.add_init_script(PROBES)
        page.goto(server.url)
        opened = page.evaluate("() => ready(0)")
        page.evaluate(TRIAL, query)  # Warm once before timing repeated interactions.
        runs = [page.evaluate(TRIAL, query) for _ in range(ROUNDS)]
        assert not errors, errors
        metrics = {key: round(median(row[key] for row in runs), 1) for key in runs[0]}
        print(
            json.dumps({"profile": kind, "open": round(opened, 1), **metrics}),
            flush=True,
        )
    finally:
        page.close()
        server.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        try:
            benchmark(browser, "Questionnaire")
            benchmark(browser, "ExplanationOfBenefit")
            if os.getenv("NITEN_US_CORE") == "1":
                benchmark(browser, "Patient")
        finally:
            browser.close()
