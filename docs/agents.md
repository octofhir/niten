# Niten for agents

The [Niten executable](start.md) runs the editor, CLI and MCP server. Without a command it opens the editor. Run `describe` to see all 12 offline tools, or configure your [MCP client](#mcp-over-stdio) to run `niten mcp`. Neither mode needs Node.js, a browser or a source checkout.

```sh
./niten describe
./niten inspect < niten-input.json
```

Use **Export → Agent input · no examples** in the editor to create `niten-input.json`. The CLI and MCP server take JSON over stdin and write JSON to stdout. They leave browser state and the SQLite database untouched. Pass the data itself on stdin. These commands make no network requests. Your shell or MCP client handles files.

Commands below use `./niten` from the folder containing the executable. Substitute `./engine/target/release/niten` in a source checkout, `./Niten.app/Contents/Helpers/niten` beside the macOS app or `.\niten.exe` in Windows PowerShell. The shell examples use `jq` to construct requests and synthetic workspaces such as [DeviceReading](../examples/device-reading.json) and [VisitMapping](../examples/visit-mapping.json).

## Choose a release

The CLI and MCP select a catalogue for each request from `workspace.profiles[].fhirVersion`. Every profile in the workspace must use the same release, including parents and extensions. A profile without `fhirVersion` defaults to R4. The separate `version` field identifies a published version of that profile.

| FHIR release | `fhirVersion` | Example element to inspect |
| --- | --- | --- |
| R4 | `4.0.1` | `MedicationRequest.reported[x]` |
| R5 | `5.0.0` | `MedicationRequest.reported` |
| R6 ballot 5 | `6.0.0-ballot5` | `MedicationRequest.isRecordOfRequest` |

`describe` lists the supported versions in `fhirVersions` and the default in `fhirVersion`. Workspace commands return the selected `fhirVersion`. A single MCP connection can handle consecutive requests for different releases. The `diff` command compares two workspaces targeting the same release.

## Use a packaged parent

Keep a local profile first in `profiles`. Include the parent StructureDefinitions in that array and record their canonical URLs under the optional `workspace.dependencies` map. Each entry identifies the package and its version. For example, a local Observation profile can use `http://hl7.org/fhir/StructureDefinition/vitalsigns` as its `baseDefinition` and include the corresponding R4 definition in the workspace.

```json
{
  "dependencies": {
    "http://hl7.org/fhir/StructureDefinition/vitalsigns": {
      "name": "hl7.fhir.r4.core",
      "version": "4.0.1",
      "core": true
    }
  }
}
```

`list` and `inspect` mark imported definitions with `readOnly: true` and include their package metadata. Both preview and apply reject direct changes with `read_only`. Edit a local child to narrow inherited rules. Only package definitions may use names outside the editor's local naming convention.

Set `core` to true only for a constraint already supplied by the selected release's built-in package. Those definitions participate in editor inheritance and the worker resolves them from its own catalogue. Set `core` to false for implementation guide profiles so the validation worker receives their definitions. The CLI never downloads packages. Snapshot generation and guide verification can read locally installed packages. FSH exports reference external definitions by canonical URL.

## Preview an edit

Send a JSON object containing the workspace exported from Niten. Include the profile's canonical URL and the full ElementDefinition ID. Here is a complete request using a synthetic profile.

```sh
./niten edit <<'JSON'
{
  "workspace": {
    "niten": 1,
    "profiles": [{
      "resourceType": "StructureDefinition",
      "id": "contact-patient",
      "url": "https://example.org/fhir/StructureDefinition/contact-patient",
      "name": "ContactPatient",
      "status": "draft",
      "fhirVersion": "4.0.1",
      "kind": "resource",
      "abstract": false,
      "type": "Patient",
      "baseDefinition": "http://hl7.org/fhir/StructureDefinition/Patient",
      "derivation": "constraint",
      "differential": { "element": [] }
    }],
    "samples": {}
  },
  "url": "https://example.org/fhir/StructureDefinition/contact-patient",
  "id": "Patient.birthDate",
  "changes": { "min": 1, "mustSupport": true }
}
JSON
```

1. Review `before`, `after`, `issues` and `droppedSnapshots`. A preview returns no workspace.
2. To apply, send the same edit with the latest workspace, `"apply": true` and `"expectedRevision"` set to the preview's `revision`. Niten compares a SHA-256 hash of the parsed workspace, including parent profiles, examples and terminology. Object key order and indentation do not matter. Array order matters. If the source changed, preview again.
3. A successful apply returns a complete replacement under `workspace`. Check `nextRevision` against the preview. The caller decides whether to persist that workspace. The server keeps no session copy. The check protects the supplied input only. If a host writes to disk, it must check the source again before replacing it.

On an existing element, edit `min`, `max`, `mustSupport`, `short`, `definition`, `binding` or `constraint`. Use an integer for `min`, a string such as `"1"` or `"*"` for `max`, and `null` to clear a local field. Edits preserve fields omitted from `changes`. Changes invalidate imported snapshots on the edited profile and its descendants. Editor consistency checks block apply when they detect invalid rules in those profiles.

## Bindings and FHIRPath invariants

To bind a coded element, keep the `workspace` and `url` from the preview example and replace `id` and `changes` with these fields.

```json
{
  "id": "Patient.gender",
  "changes": {
    "binding": {
      "strength": "required",
      "valueSet": "http://hl7.org/fhir/ValueSet/administrative-gender|4.0.1",
      "description": "Administrative gender"
    }
  }
}
```

This replaces the local binding. Supply a `valueSet` HTTP(S) canonical or URN, optionally with `|version`, and a `strength` of `required`, `extensible`, `preferred` or `example`. The description is optional. The preview reports attempts to weaken an inherited binding or bind an unsupported type. Use `{"binding":null}` inside `changes` to restore the inherited binding.

Set `id` to the profile root for resource-wide invariants. Each expression runs in the context of the selected element.

```json
{
  "id": "Patient",
  "changes": {
    "constraint": [
      {
        "key": "contact-1",
        "severity": "error",
        "human": "Provide a given name.",
        "expression": "name.given.exists()"
      },
      {
        "key": "contact-2",
        "severity": "warning",
        "human": "A birth date is preferred.",
        "expression": "birthDate.exists()"
      }
    ]
  }
}
```

The array **replaces all local invariants on the selected element**. Inspect `local.constraint` first and include every local rule you want to keep. Inherited rules remain in force. Each key must be unique within the array and contain 1–64 letters, digits, dots or hyphens. Include a severity of `error` or `warning`, a nonempty `human` message and a FHIRPath `expression`. An optional `source` must equal the edited profile's canonical URL. Use `{"constraint":null}` inside `changes` to clear the local array.

Both fields follow the same preview and revision checks. Malformed input produces `invalid_input`. Inheritance conflicts appear in `issues` and block apply with `invalid_edit`. The edit command checks the shape of expressions. Pass the resulting workspace and synthetic examples to `validate` to compile expressions and evaluate rules in the Rust worker. Check warnings and incomplete terminology checks separately.

## Commands

Run `./niten COMMAND` with one UTF-8 JSON request on stdin. File arguments are unsupported. You can run `describe` without input. The CLI returns one JSON object on stdout and sets a nonzero exit code on errors. Each request is limited to 8 MiB. Use synthetic examples. The host or agent can see the workspace and responses, including examples returned by apply.

| Command | Arguments | Result |
| --- | --- | --- |
| `describe` | None | Capabilities, limits and tool schemas |
| `list` | `workspace` | Revision, profile URLs, bases and counts |
| `check-project` | `workspace` | Project status, profile and example counts, ordered results and source revision |
| `inspect` | `workspace`, `url`, optional `id` | Inherited, local and effective element, children, lineage and editor issues. Defaults to the profile root |
| `compare` | `workspace`, `other`, `url`, optional `examplesFrom` | [Effective rules and offline example impact](comparison.md#compare-two-files-offline) for one canonical across two workspaces |
| `diff` | `workspace`, `url`, optional `other` workspace | Local fields beside inherited values, or changes in differential rules keyed by ID from the first workspace to the second |
| `edit` | See preview above | Preview or checked replacement workspace |
| `export` | `workspace`, `url`, `format` | `content` as `sd` JSON, `snapshot` JSON with inherited elements, `fsh` text or `fhirschema` JSON. See [FSH export](#review-generated-fsh) for issues and verification |
| `validate` | `workspace`, `url`, optional `examples` array | Rust engine response including `schema`, `results` and immediate-parent `baseValidity` in input order |
| `expand` | `workspace`, `url` | [Local ValueSet membership](#preview-a-local-valueset), up to 500 entries |
| `translate` | `workspace`, `url`, `system`, `code`, optional `target`, `language` | [ConceptMap matches](#look-up-a-code) and localized displays |
| `package` | `workspace`, optional `guide`, `examples`, `format` | [Guide archive, HTML, ZIP site or dry run](#build-a-guide-archive) |

Validation defaults to `workspace.samples[url]` or an empty array. Empty results indicate no examples were checked. Supply up to 50 objects per profile. An optional `workspace.terminology` array carries local ValueSet and CodeSystem resources for the selected release. The CLI omits browser settings such as `txServer` from the engine request. A successful command may contain invalid examples. Check each result's `errors`, `warnings` and `incomplete`. With `incomplete: true`, `valid` covers only completed checks. The validation worker has a 12-second timeout and a 12 MiB output limit.

## Review generated FSH

```sh
jq '. + {format: "fsh"}' niten-input.json | ./niten export
```

`export` and `niten_export` return generated FSH in `content`, a list of `issues` and `verified: false`. Each issue has the profile `url`, element `id` or root ID, `field` and original `value`. An unsupported field in a comment has no effect when compiled. Even an empty issue list only means the writer reported no unsupported fields.

The CLI and MCP generate one profile from the differential. To preserve original files and compare the result with Maki, open **Check FSH** in the editor. The [FSH guide](roundtrip.md) covers comparison with JSON supplied from a SUSHI build and how to download the original files.

## Check a complete workspace

Run `./niten check-project` with a single JSON object containing `workspace`. To check a full workspace backup exported from the browser, the shell can wrap its JSON before sending it to the CLI.

```sh
jq '{workspace: .}' clinical-core.json | ./niten check-project
```

The MCP tool is `niten_check-project`. It accepts the same object. Use a workspace with synthetic examples. The browser's **Agent input · no examples** export leaves every profile unchecked.

The report includes `revision`, `ok`, `status`, `totals` and `profiles` in workspace order. Each profile has its name, URL, status, counters and a `results` array keyed by zero-based example `index`. The report omits examples, schemas, actual values and diagnostic text. Use `inspect` for rule issues or `validate` for individual example diagnostics.

| Status in priority order | Meaning |
| --- | --- |
| `errors` | At least one editor issue or failed example |
| `incomplete` | Some checks could not finish, for example because a required value set was unavailable |
| `unchecked` | At least one local profile has no examples |
| `warnings` | All examples passed with complete checks and at least one warning |
| `passed` | Every profile had examples and all checks passed without warnings |

`passed` counts fully checked, valid examples including those with warnings. `failed` counts invalid examples. `incomplete` counts partially checked examples and can overlap with `failed`. `unchecked` counts local profiles without examples. `errors` includes editor `issues` and individual validation errors. `warnings` counts individual warnings. Editor checks apply to every local profile. A read-only profile without examples gets the profile-only status `dependency` and leaves the overall status unchanged. If it has examples, the worker checks them as usual.

For automation, the CLI exits **0** when `ok` is true (`passed` or `warnings`), **2** for a completed report with `ok: false`, and **1** on a tool error. MCP treats a completed report as a successful tool call even when `ok` is false. Always inspect `ok`.

The project budget is 50 profiles, 250 examples overall and 50 examples per profile. Each populated profile uses one local worker with a 12-second limit and the remaining project budget of 30 seconds. Examples under unknown profile URLs, oversized projects and worker failures produce a tool error. No partial report is returned. `describe` exposes the project limits in `projectLimits`.

## MCP over stdio

Point your MCP client at the absolute path to the executable. For clients that use `mcpServers`, add this entry and replace the path. On a Mac, the executable inside the app is `/Applications/Niten.app/Contents/Helpers/niten` if you installed it in Applications.

```json
{
  "mcpServers": {
    "niten": {
      "command": "/absolute/path/to/niten",
      "args": ["mcp"]
    }
  }
}
```

The server uses rmcp with newline-delimited JSON-RPC 2.0 on stdio. Each line may contain up to 8 MiB including the JSON-RPC envelope. Send `initialize`, wait for the response, then send `notifications/initialized`. Use `tools/list` for the 12 input schemas. Each tool has the CLI name prefixed with `niten_`. For example, send this request after initialization.

```json
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"niten_describe","arguments":{}}}
```

Parse the JSON string in `result.content[0].text` and check `result.isError` for tool errors. Protocol errors use the JSON-RPC `error` field. Close stdin to stop the server.

## Review a change in the browser

1. Open **Export → Agent input · no examples**. The JSON contains the active URL and a workspace with an empty samples map. It omits original FSH files. Check the included definitions, terminology and guide text before sharing.
2. Run `./niten inspect < niten-input.json`. Add `id` and `changes` to that input and use the two-step edit workflow above. Save the full applied edit response as JSON.
3. In **Import**, open that response, including both revisions. Review the local field changes and any snapshots that will be dropped. **Apply edit** reruns validation using the browser's examples. Undo remains available.

Use one edit per export. The browser reconstructs the change against the current definitions and terminology and compares the complete result with the returned workspace. A stale response or extra changes are rejected. Applying the reviewed edit keeps the browser’s examples and original FSH. A revision detects a stale source. It cannot authenticate an agent. Only import responses you trust. Importing just the nested workspace as a backup would discard your samples and original FSH files.

## Preview a local ValueSet

Use `expand` or `niten_expand` with a workspace and a ValueSet canonical URL. This example uses [DeviceReading](../examples/device-reading.json).

```sh
jq '{workspace:.,url:.terminology[1].url}' examples/device-reading.json | ./niten expand
```

The response includes `revision`, `fhirVersion`, `total` and the first 500 `members` at most. The request to the offline worker includes only the target URL, FHIR release and terminology. Unavailable versions, incomplete systems and unsupported compositions can fail expansion. Treat those errors as unknown membership. The preview does not change the workspace.

## Build a guide archive

Pass a workspace and guide metadata to `package` or `niten_package`. This example uses a workspace backup and writes an archive through the shell. Use `base64 -D` if your system requires that spelling for decoding.

```sh
jq '{workspace: ., guide: {packageId: "org.example.clinical", version: "0.1.0", title: "Clinical Core", canonical: "https://example.org/fhir", terminology: []}}' workspace.json |
  ./niten package > guide-result.json
jq -er '.contentBase64' guide-result.json | base64 -d > guide.tgz
tar tzf guide.tgz
```

The result includes `revision`, `filename`, `sha256`, `resources`, `dependencies` and `contentBase64`. The SHA-256 digest covers the compressed bytes. Supply an optional publisher and select terminology by canonical URL in `guide.terminology`. The default selection is empty. See [package contents and limits](authoring.md#build-ig-package).

### Author guide pages

The optional `guide.pages` array uses preorder. Omit it or send an empty array for a resource-only guide. The first entry must be `index` at depth 0. Use depths 1–5 after that, increasing by at most one per row. Slugs are unique, start with a lowercase ASCII letter and contain only lowercase ASCII letters, digits and hyphens (54 characters maximum). Allow up to 100 pages, 160 characters per title and 500,000 total body characters, counted in UTF-16 code units.

```json
[
  {"depth":0,"slug":"index","title":"Overview","body":"# Scope\nThis guide covers observations."},
  {"depth":1,"slug":"setup","title":"Setup","body":"- Install the package\n- Validate an example"}
]
```

Each line is a paragraph, heading (`#` through `###`) or bullet (`- `). The renderer escapes HTML. R4 pages reference contained HTML Binary resources via `nameReference`. R5 and R6 pages carry `name` and HTML in `sourceString`. The response reports `pageCount` separately from package resources.

### Link and publish a static site

Use `[[page:setup]]` and `[[resource:https://example.org/StructureDefinition/my-profile]]` inline. Targets must be existing page slugs or exact canonical URLs of packaged artifacts. Include referenced terminology in `guide.terminology`. Check and export fail on unresolved links. The single HTML document uses fragment links. The site and embedded guide content use relative filenames.

Pass `format: "site"` to `package` or `niten_package`. The response includes the ZIP filename, SHA-256 and Base64 content. The uncompressed site is limited to 64 MiB and 4096 files. Extract into an empty directory and open `index.html`.

```bash
jq '{workspace: ., format: "site"}' workspace.json | ./niten package > site.json
jq -er '.contentBase64' site.json | base64 -d > site.zip
unzip site.zip -d site
```

### Reuse guide settings

A saved workspace can include `workspace.guide`. Pass only `workspace` to reuse it. A top-level `guide` replaces the saved settings for that invocation. Optional fields include `description` and `packages`, a map of package IDs to exact versions. For example, `{"hl7.fhir.us.core":"7.0.0"}` declares a manifest dependency. Conflicts with the core release or a pinned parent stop the build. This command never installs packages.

Set `format` to `html` to generate a standalone reference with escaped text and embedded FHIR JSON. The response uses the same digest and Base64 fields as the default `tgz` format.

```sh
jq '{workspace: ., format: "html"}' workspace.json | ./niten package > reference.json
jq -er '.contentBase64' reference.json | base64 -d > reference.html
```

### Check the package and opt in to examples

The optional top-level `examples` array selects saved synthetic examples by local profile URL and zero-based index. Selections apply to one invocation. Omit this argument to keep every example out of the result. Review the selected JSON before sharing. Neither output format redacts resource content.

```sh
jq '{workspace: ., guide: {packageId: "org.example.readings", version: "0.1.0", title: "Readings", canonical: "https://example.org/niten"}, examples: [{url: .profiles[0].url, index: 0}], format: "check"}' examples/device-reading.json |
  ./niten package | jq -e '.ok == true'
```

Inspect `ok`, `artifacts` and `checks` for a dry run. The example above deliberately leaves the ValueSet out, so the draft can be built while `verification.complete` is false. A check reports the selected verdicts and counts without returning example bodies. Malformed input and snapshot errors fail the call. Change the format to `tgz` or `html` to build. Niten validates the selection again and rejects failures, incomplete checks and duplicate resource identities. Up to 250 examples across profiles can be selected, subject to workspace and worker limits.

`terminologyWarnings` reports local references omitted from the export or pinned to a different version. Each warning identifies the source, resource type, canonical URL and reason (`omitted` or `version-mismatch`). A warning alone leaves `ok` true. For `check` and `tgz`, inspect the independent `verification` object. Niten reopens the archive and loads only resources from the embedded release or exact manifest dependencies available locally. It reads the matching IG resource to fill in `dependsOn` when possible. Package names and versions alone cannot establish a guide URL.

- `verification.issues` gives source paths for unresolved references, missing guide URLs and version mismatches. Up to 200 unresolved resource references are reported. External lookups stop at 1,024 keys or 32 MiB of definitions, with a finding on overflow.
- `verification.checks` contains archive verdicts for the same selections, keyed by profile URL and original index. An invalid replay blocks the archive. A missing dependency or incomplete replay can leave `ok` true for a draft. Require both `ok` and `verification.complete` for a complete offline check and review warnings separately.
- Compare `verification.sha256` from the check with `sha256` from the download. Changes to installed packages can affect guide references and validation. The [Publisher integration](publisher.md) is a separate test.

## Look up a code

Use `translate` or `niten_translate` with a workspace, a ConceptMap canonical URL, source system and code. The optional `target` narrows results to a target system. Append `|version` to a map or system URL to match a specific version.

```sh
jq '{workspace:.,url:.terminology[2].url,system:.terminology[2].group[0].source,code:"H",language:"fr-CA"}' examples/visit-mapping.json | ./niten translate
```

The result includes the revision, FHIR version and a `mappings` array. This example returns `home` with `Visite à domicile`. Lookup tries the requested language, then its base language, then the map display or local code display. All explicit assertions are returned. Inspect `relationship` before using a code. R4 equivalence names are preserved in that field. Neither `disjoint` nor `not-related-to` indicates a positive match. For `X` the entry has `noMap: true`. For an unknown source the array is empty. This read-only operation never contacts a terminology server.
