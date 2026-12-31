<p align="center">
  <img src="public/apple-touch-icon.png" width="76" alt="">
</p>
<h1 align="center">Niten</h1>
<p align="center"><strong>A local FHIR profile editor for people and agents</strong></p>
<p align="center">
  <a href="https://octofhir.github.io/niten/#start">Run locally</a> ·
  <a href="https://octofhir.github.io/niten/">Open live demo</a> ·
  <a href="docs/authoring.md">Authoring</a> ·
  <a href="docs/agents.md">CLI &amp; MCP</a> ·
  <a href="docs/development.md">Development</a> ·
  <a href="#license">License</a>
</p>

Edit a rule, see its FHIR Shorthand and check which examples it changes. Niten compares each example with the profile and its immediate parent. After a local rule edit, it can also distinguish a new failure from one that was already there.

**[Try Niten in your browser](https://octofhir.github.io/niten/)** with synthetic R4 examples. No setup, account or upload.

[![Niten showing the DeviceReading profile, FHIRPath invariants, live FSH output and example checks](docs/editor.png)](examples/device-reading.json)

## Quick start

**[Choose your computer and get Niten](https://octofhir.github.io/niten/#start)**. [Download the first release](https://github.com/octofhir/niten/releases/tag/v0.0.1) without a GitHub account. You can try the starter exercise offline with no developer tools, Node.js, Java or FHIR package download.

| Computer | Open | Reopen or quit |
| --- | --- | --- |
| [Mac with Apple silicon](https://octofhir.github.io/niten/#start/mac) | Unzip, drag **Niten** to Applications and double-click it. | Use the Niten menu bar icon. |
| [Windows x64](https://octofhir.github.io/niten/#start/windows) | Save **niten.exe** and double-click it. | Minimize the Niten window while working. Choose **Open Niten** or **Quit Niten** there. |
| [Ubuntu 24.04 x64](https://octofhir.github.io/niten/#start/linux) | Open the **.deb** in the software installer, then choose **Niten** from Applications. | Keep the Niten window open until you choose **Quit Niten**. A portable archive is also available. |

Your browser opens a local address, usually [127.0.0.1:4638](http://127.0.0.1:4638/). If that address is busy, use the one shown by Niten. Closing the browser tab leaves the editor running. The Mac app lacks notarization and the Windows executable lacks a publisher signature. If your system blocks these builds, follow [startup help](docs/start.md#opening-niten) or [try the browser demo](https://octofhir.github.io/niten/).

**[Tell us how it went](https://github.com/octofhir/niten/issues/new)**. Share your operating system, FHIR version and what you expected. Please use synthetic examples and leave out sensitive information.

**First time here?** Choose **Try a rule** to change a synthetic Patient, inspect the FSH and see which example fails. Nothing in practice is saved. Choose **Create a profile** on the welcome strip to start without sample definitions, or **Open a guide** to review an existing IG. The book icon opens [Getting started](docs/start.md#your-first-session) at any time.

[Build from source](docs/start.md#build-from-a-checkout) · [Terminal options](docs/start.md#settings) · [Build Niten.app](docs/start.md#build-a-local-app)

**Use synthetic data.** Niten saves committed edits to a local SQLite database at `~/.niten/workspace.sqlite`. The first launch after an upgrade can import your existing browser workspace. Click **Saved in SQLite** or **Clinical Core → Version history** to restore a revision. [Saving, conflicts and recovery](docs/storage.md)

### Try a rule in the starter project

The steps below edit the starter workspace. For a temporary copy, use **Getting started → Try a rule** instead.

1. Open **CorePatient → Validate**. Wait for example 1 to pass and example 2 to fail.
2. Press **/**, type `identifier.use` and press **Enter**. Set **Minimum** to `1` and leave the field.
3. In **Checks**, compare **New failure** with **Already failing**. Click `Patient.identifier[0].use` to inspect the rule. **Undo** restores the original differential.

This comparison uses the previous completed local check. After two saves, open **Saved in SQLite → Compare revisions** to [review effective rules, parent edits and example results](docs/comparison.md) with FHIR Diff. [Scope and navigation shortcuts](docs/authoring.md#review-a-rule-change)

### Find a rule in a large profile

Press **/** and paste an element ID, an FSH path such as `identifier[mrn].system` or an example path such as `Patient.identifier[0].use`. In **Filters**, combine **Inherited** with **Must Support** to review what the parent requires you to support. Use the arrows beside the match count to move through results. **Clear all** reveals the selected element in the full tree. [Search, filters and navigation](docs/authoring.md#find-an-element)

## Open an existing guide

Choose **Open IG folder** in the workspace menu or the folder icon in Explorer. Select the folder containing `sushi-config.yaml`. You can also start with `./niten --project "/path/to/guide"`.

Check the guide name, release and source files, then choose **Open profiles**. Select an element and click the file and line above the editor to see its original FSH. **Draft saved** means the edits are local to Niten. Choose **Review changes** to see which lines would change. Only **Save to FSH file** writes those edits to disk. [Supported edits and recovery](docs/roundtrip.md#open-an-ig-folder)

## Start from a published profile

Choose **R4**, **R5** or **R6** in the header. Each release has its own project, revision history and offline terminology. R6 targets the preliminary **6.0.0-ballot5** package. Switching releases leaves existing projects in place.

Open **Explorer → Browse packages → Install package**. Find an exact release by package ID on the FHIR registry or load a private `.tgz` locally. Choose an installed guide and search by name, resource type or canonical URL. Inspect inherited rules, then create a child with its own canonical URL. The workspace keeps the source differentials and package versions so you can reopen it offline. [Package workflow and limits](docs/authoring.md#installed-packages)

## Try the demo

Open a scenario and compare **Original** with **Proposed**. The selected example is the one that starts failing. Try the suggested change, then choose **Undo example change** to see the failure again.

- [Patient identifiers](https://octofhir.github.io/niten/#patient) makes the use of each identifier mandatory.
- [Device readings](https://octofhir.github.io/niten/#reading) requires a value for final readings.
- [Device states](https://octofhir.github.io/niten/#binding) changes a preferred ValueSet binding to required.

**Copy link** shares the selected view. **Patch** shows the difference between the two FSH exports. **Download workspace** includes the selected profile version, examples as shown and any local terminology. Niten checks the built-in variants at build time. The page accepts no uploads and stores no project data. For your own edits, use the local editor.

### Continue locally

Select R4. Save a copy with **Export → Workspace** first. Tabs in the same workspace and FHIR release share one database. Choose **Clinical Core → Import** and open the downloaded workspace or [device-reading.json](examples/device-reading.json). A workspace import replaces the current project. For the DeviceReading exercise below, use the linked file. Choose **Validate**, then click a diagnostic path to open the corresponding rule.

| Example | Expected result | What to try |
| --- | --- | --- |
| 1 | Pass | Compare the profile with its base Observation. |
| 2 | Required binding fails | Replace `legacy` with `power` in **Examples → Edit JSON examples**. |
| 3 | Invariant `reading-1` fails | Add `"valueBoolean": true` to the final reading. |
| 4 | Warning from `reading-2` | Add `"effectiveDateTime": "2026-01-01T12:00:00Z"`. |

The project includes its own CodeSystem and ValueSet. All four checks run offline.

## Author profiles

| Task | Where to start |
| --- | --- |
| Derive a profile and inspect inherited rules | [Create a child profile](docs/authoring.md#first-profile) |
| Narrow types, attach extensions or slice repeating elements | [Authoring guide](docs/authoring.md) |
| Design typed components and nested groups | [Complex extensions](docs/authoring.md#complex-extensions) |
| Link pages and artifacts, export an offline website | [Download site](docs/authoring.md#link-pages-and-export-a-site) |
| Organize guide pages, preview chapters and move branches | [Edit guide pages](docs/authoring.md#edit-guide-pages) |
| Compare examples in the project and exported IG, resolve missing terminology and download the guide | [Build IG package](docs/authoring.md#build-ig-package) |
| Author CodeSystem hierarchies, compose ValueSets and preview membership offline | [Terminology editor](docs/authoring.md#edit-terminology) · [Agent tool](docs/agents.md#preview-a-local-valueset) |
| Map codes and preview localized displays | [ConceptMaps](docs/authoring.md#map-codes-and-localize-displays) · [R5 example](examples/visit-mapping.json) · [Offline lookup](docs/agents.md#look-up-a-code) |
| Edit a FHIRPath invariant or bind a local ValueSet | [Rules and terminology](docs/authoring.md#bind-a-local-list-of-codes) |
| Compile FSH, edit the differential and export related definitions | [FSH round trip](docs/roundtrip.md) |

Use **Export → StructureDefinition with snapshot** to rebuild inherited elements for the selected profile. [Snapshot scope](docs/core.md#snapshot-export)

Preview **FSH**, **StructureDefinition JSON** or **FHIRSchema** as you work. Keep workspace JSON for examples and terminology. Store parent schemas and the matching release catalogue alongside exported FHIRSchema files.

## Work with FHIR Shorthand

1. Choose **Import** and drop related `.fsh` files together. Set the guide’s base URL and select **Review import**. If the FHIR definitions are missing, choose **Download and check** once for this release.
2. Review the profiles compiled locally by **OctoFHIR Maki**. **Add to project** keeps the original source alongside the editable definitions.
3. After an edit, choose **Check FSH**. Review changes to authored and inherited rules, then download the checked files. You can always save the imported originals separately. [What Niten preserves and when it regenerates FSH](docs/roundtrip.md)

If your team builds with SUSHI, choose [Compare with SUSHI output](docs/roundtrip.md#compare-with-sushi-output) and select that build’s StructureDefinition JSON files. Maki remains the editor’s compiler.

## Work with an agent

The same executable provides [12 commands](docs/agents.md#commands) and an [MCP server](docs/agents.md#mcp-over-stdio). Both work offline without opening the editor. Choose **Export → Agent input · no examples** in Niten. Review the included profiles, terminology and guide text before sharing. The file omits saved examples and original FSH.

```sh
./niten describe
./niten inspect < niten-input.json
```

Start the server with `./niten mcp` from your MCP client. Agents can [preview a rule edit](docs/agents.md#preview-an-edit) and return a revision-checked change. Import the full edit response to review the diff in Niten. Applying it preserves your browser's examples. To [check every saved example](docs/agents.md#check-a-complete-workspace), pass a full workspace backup to `./niten check-project` inside a JSON object with a `workspace` field.

## Validation

- **OctoFHIR FHIRSchema** checks structure and required bindings. **OctoFHIR FHIRPath** evaluates invariants against examples. Warning rules remain visible without failing an example.
- **TermSquid Core** evaluates local compositions. Required bindings and `memberOf()` share the [release catalogue](docs/core.md#terminology-projection) and workspace terminology. An unavailable set gives an incomplete check. Other binding strengths are preserved for export.
- **Terminology → Terminology server** enables an optional fallback at `https://tx.fhir.org/r4` or `https://tx.fhir.org/r5` for the matching release or a custom base URL. Automatic checks can send a code, system, ValueSet URL and version via `ValueSet/$validate-code`. Expressions can derive codes from arbitrary example text. Use trusted profiles only. Reloading restores local-only mode. CLI validation stays offline.

## Current limits

Niten edits resource differentials and simple or nested extensions. The slice wizard supports compound discriminators, ordered groups and reslicing. Keep a workspace backup for unsupported constructs and original FSH. Generated FSH can omit rules or express them only in comments. IG export builds a local resource package, an HTML reference or a standalone static site. Registry publication and external reference resolution are outside its scope.

The Rust workers use published OctoFHIR crates and pinned Maki and Term Squid Git revisions. See [development](docs/development.md) for local overrides and regression checks. Use an independent conformance check before publishing profiles. The local server has no multi-user authentication or clinical data controls.

See the [roadmap](docs/roadmap.md) and [authoring tool research](docs/market.md) for planned work.

## License

Niten is licensed under either the [MIT License](LICENSE-MIT) or the [Apache License, Version 2.0](LICENSE-APACHE), at your option.

See [FHIR base definitions](docs/core.md) for the source and licensing of the bundled HL7 data. [Third-party notices](https://github.com/octofhir/niten/releases/download/v0.0.1/THIRD-PARTY-NOTICES.txt) list the dependencies included in version 0.0.1.
