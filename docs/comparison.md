# Compare saved profile revisions

Open **Saved in SQLite → Compare revisions** after at least two saves. The initial pair is the previous and latest saved version. The compare button on an older row starts with that revision instead. Pick any retained **Before** and **After** pair, swap the direction or select another **Profile**. The canonical URL above the results identifies the profile. Each release has its own [history](storage.md). Unsaved drafts are outside this view.

Try requiring `Patient.identifier.use` in the [starter project](../README.md#try-a-rule-in-the-starter-project) after an initial save. Compare against the preceding version. The first example now fails. Expand the second to see whether its existing errors changed. Swapping revisions turns the first regression into a fix.

## Review the rules

- **Effective** shows the changes classified by [FHIR Diff](https://docs.rs/fhir-diff/0.2.1/fhir_diff/) with a path, severity and old and new values. Filter by path, rule or severity. A breaking change may affect other inputs even if all examples pass.
- **Definitions** compares authored fields, metadata, package pins and differentials along the parent chain. Use this view for changes that have no effective rule entry, including the relative order of shared slices in an ordered group. A parent edit at the same path is a clue to investigate, not proof of causation.
- **Context** shows each chain and the changes to terminology resources across the entire workspace. A ValueSet edit can alter validation with no profile rule change. This list may include resources unrelated to the selected profile.

The [Rust adapter](../engine/src/bin/niten-diff.rs) constructs separate FHIR Diff pools per revision using the selected release's embedded schemas. Only the selected canonical is a comparison target. A changed canonical appears as a removal and an addition. A profile present on just one side has no paired verdict. Inspect comparison notes before drawing conclusions. Neither view is a byte-level snapshot diff.

When **After** matches the saved editor revision, click a linked path to inspect the editable profile. If the path has disappeared, the editor selects the closest available ancestor. Comparing, downloading or closing the report leaves the workspace and history unchanged.

## Read the example results

**Test examples** defaults to both revisions. Choose **Before only** to see whether previous examples still work or **After only** to test the new examples against the old rules. Every selected input runs against both available profiles. Each side uses its own dependencies and local terminology. The comparison ignores any remote terminology server setting.

Identical JSON inputs match even when object keys or examples move. Duplicate occurrences are preserved. Editing a resource creates two distinct inputs even when its ID stays the same. The labels identify the source revision and example number. As in the editor, a missing sample list uses labelled starter examples for non-Extension profiles. An explicit empty array stays empty.

| Result | Meaning |
| --- | --- |
| New failure / Fixed | A complete check crossed the failure boundary. Warnings alone do not fail a check. |
| Changed checks | Diagnostics, warning status or the immediate parent's verdict changed without crossing that boundary. |
| Still failing / Unchanged | The two results agree. **Hide unchanged** hides both groups. |
| Incomplete | A required check was inconclusive or authored rules have unresolved issues. |
| One side only / Unavailable | A profile or validation result is missing. Check the notes. |

Expand a row for both parent verdicts and diagnostic differences. No examples means unknown impact. Counts describe the selected inputs only. Review **JSON** before sharing. The report omits raw example resources, but definition fields and diagnostic text may contain sensitive values.

## Compare two files offline

Set up the [Node.js CLI and its Rust workers](agents.md) in a source checkout. The standalone editor compares saved revisions directly. To compare two exported workspaces with the same release, use the following command with synthetic inputs.

```sh
node -e '
  const read = path => JSON.parse(require("node:fs").readFileSync(path, "utf8"))
  const [before, after, url] = process.argv.slice(1)
  console.log(JSON.stringify({workspace: read(before), other: read(after), url, examplesFrom: "both"}))
' before.json after.json https://example.org/StructureDefinition/Patient | node cli/niten.mjs compare
```

Use the same request with MCP `niten_compare`. The URL must be unversioned. The 8 MiB input limit covers both files together. Each side checks batches of up to 50 examples under a shared time budget. The report includes workspace hashes `revision` and `otherRevision`, profile summaries, `semantic`, `declarations`, `terminology` and `impact`. The browser adds SQLite numbers `from` and `to`. Example indexes in JSON are zero-based. Check `impact.counts`, per-side errors and notes even when the command succeeds. For a differential-only review, use [diff](agents.md#commands).
