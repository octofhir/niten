# Niten authoring roadmap

Audit baseline [6b256a7](https://github.com/octofhir/niten/commit/6b256a74f40eb07c9eccda789ef262caa3c945b9) · 31 December 2026

## Product decision

Start with the person reviewing a change to an existing IG. Give them a local way to trace one constraint from its source to the effective profile, see which synthetic examples change status and return a small patch to the team's repository. The [tool comparison and community reports](market.md) suggest this workflow is worth testing. They do not establish market demand.

**First exercise.** On the starter Patient, require `identifier.use`. The first example should fail for the first time. The second was already invalid. The reviewer should be able to navigate to the new failure, read the FSH and undo the change without importing a project or configuring a server. [Walkthrough](../README.md#try-a-rule-in-the-starter-project) · [browser regression](../tests/impact.py)

## What exists

| Area | Working today | Boundary to keep visible |
| --- | --- | --- |
| Profile editor | Solid 2 inspector, inherited rule sources, constrained choices, discriminators, ordered slicing and reslicing, nested extensions, bindings and FHIRPath invariants | The editor uses a release projection. Snapshot generation uses full base catalogues. Complex imported profiles still warrant an independent Publisher check. |
| Validation | Rust worker, embedded release models, parent comparison, warning severity, local terminology and optional remote fallback | A successful example check does not establish conformance of the entire IG. Incomplete terminology remains distinct. R6 is ballot 5. |
| FSH | [Maki import and export review](roundtrip.md), saved originals, checked edits to simple cardinality and Must Support lines, comparison with supplied SUSHI output | Generated FSH can lose formatting and shared rules. Comments have no effect on compilation. Some FSH syntax and external parents prevent verification. |
| Local startup | [One Rust executable](start.md) with the compiled interface and local API, optional macOS app, on-demand FHIR core packages | Build for the target system. Node.js is used for UI builds, development scripts and tests. The executable runs on its own. |
| Terminology | Nested CodeSystems, designations, local ValueSet composition and expansion, direct ConceptMaps | Broader mapping logic and every filter or external code system are outside the current offline coverage. |
| Packages and publishing | Registry or archive installation, version pins, migration preview, draft IG package, [archive checks](authoring.md#resolve-a-missing-binding), offline HTML and static site | Dependency installation is distinct from opening a complete editable IG source tree. Offline replay covers declared dependencies and selected resources. Publisher checks are separate. |
| Storage and agents | Rust SQLite history, recovery, conflict detection, [12 CLI commands and MCP tools](agents.md#commands), revision-checked agent edits | A server shares a workspace per release. The browser draft, SQLite history and a Git working tree have different lifetimes. |

The first 17 commits built each of these features in succession. At review, the remote default branch matched the local baseline, the [latest CI run](https://github.com/octofhir/niten/actions/runs/49161413662) and four preceding runs passed, and the [open issue list](https://github.com/octofhir/niten/issues?q=is%3Aissue%20state%3Aopen) was empty. CI builds the standalone editor, verifies pinned core archives, compares Maki with SUSHI in tests and exercises isolated browser flows. External IG fixtures still need explicit setup. No repository license file was present. Select a license with the maintainers and document third-party data attribution before inviting redistribution.

## Risks and changes in this pass

- **Standalone delivery.** One Rust executable opens the editor by default, runs JSON commands or serves the same tools over stdio via [rmcp](../engine/src/agent/mcp.rs). The local API handles storage, FSH review, revision comparisons, package installation, snapshot generation and IG export. A [smoke test](../tests/standalone.py) runs a copied executable. A [compatibility test](../tests/standalone_storage.test.ts) checks that the existing SQLite reader and the Rust editor can read each other’s revisions.
- **Wrong rule or stale output.** Selecting a lazy child and collapsing its parent could show the root while editing the hidden child. Selection now follows the visible ancestor. Search projects one additional layer and stops at recursive references until expanded further. Keyboard navigation and the missing-field diagnostic link have [browser coverage](../tests/explorer.py).
- **Inheritance.** A local parent with `Patient.birthDate 1..0` could yield an invalid descendant snapshot. [Snapshot generation](../engine/src/snapshot.rs) checks authored ancestors. In-place edits invalidate affected local snapshots, including children disconnected by a parent version change. Undo retains the previous workspace. Ordered slice comparison now checks the sequence of common members in explicitly ordered groups.
- **Validation.** The [worker](../engine/src/main.rs) rejects mismatched constraint bases, evaluates root Extension components separately for each parent comparison and preserves differential warnings when the translator uses an imported snapshot root. [Protocol tests](../engine/tests/protocol.rs) exercise these cases. The UI waits through its debounce before ordering profiles for the validator.
- **Import and history.** A late compiler response can no longer insert a profile after the author has changed the source or reopened Import. [Regression test](../tests/import_race.py). The new last-edit comparison stores only local verdicts in memory. New workspace backups can carry original FSH file groups in `fshSources`. Older workspaces can still open without them.
- **Dependencies.** Five direct OctoFHIR libraries now use published releases. [Development notes](development.md) explain the Maki and Term Squid Git dependencies, UCUM constraint and local override.

## Priorities and acceptance tests

### P0 · Make review trustworthy

1. **Reproducible comparisons delivered.** [Review two SQLite revisions or two files](comparison.md) with FHIR Diff, example replay and diagnostic changes. Next, extend reference fixtures for complex choice paths and imported reslices, then cross-check the results against independent implementations.
2. **Export safety.** Niten keeps imported files and [checks the proposed export](../engine/src/review/source.rs) with Maki. It separates unsupported fields, authored changes and inherited changes. [Browser tests](../tests/fsh_review.py) exercise source preservation. [Writer tests](../tests/fsh.writer.test.ts) cover inherited Must Support, nested extension slicing and reslices against SUSHI. Next, expand Maki coverage for complex rules and dependency resolution, and test additional edits against real guide sources. Keep regenerated files clearly identified.
3. **Independent IG verification delivered for draft packages.** Niten [reopens the actual archive](../engine/src/guide/archive.rs), resolves references against the embedded release and exact installed dependencies, and [replays selected examples](../engine/src/guide/verify.rs). A [browser scenario](../tests/guide.py) repairs an omitted ValueSet and CodeSystem, checks the download fingerprint and returns to the binding. The [separate Publisher harness](publisher.md) compares synthetic R4 resources using OctoFHIR igpub or a pinned HL7 Publisher. Next, expand independent coverage to R5 and R6, additional real guide dependencies and published pages.

### P1 · Work inside an existing repository

4. **Folder review and direct FSH edits delivered.** [Open a guide read-only](roundtrip.md#open-an-ig-folder), inspect resources, pages and dependencies and follow FSH locations. A separate SQLite draft supports [reviewed single-file edits](../engine/src/folder/patch.rs) and undo. [Browser coverage](../tests/folder.py) checks Maki, shared RuleSets, stale inputs, changed drafts and recovery. Next, extend verified ownership to more FSH constructs and resolve external parents against pinned dependencies. Keep unsupported guides available for inspection.
5. **Large profile navigation delivered.** [Search by slice or path](authoring.md#find-an-element), combine filters, inspect rule sources and return through the element history. The [browser benchmark](development.md#measure-large-profiles) covers Questionnaire, ExplanationOfBenefit and pinned US Core Patient. Broad searches mounted thousands of rows. The tree and Changes now render a bounded window, and long previews retain the full text. Local checks and draft recovery still run. Next, isolate worker startup and terminology expansion in guides with large value sets.
6. **First launch and guided practice delivered.** [Getting started](start.md#your-first-session) offers an isolated rule exercise, clean profile creation, import and folder review. The [browser test](../tests/getting_started.py) runs without a prefilled package cache and checks startup recovery. The editor explains missing FSH definitions and offers a local retry. Next, verify native startup on fresh machines for each target OS. Offer a static synthetic review demo without uploads. Ask three IG authors to identify the changed rule and affected examples, then return a patch. Measure setup time, wrong attributions and unintended file changes.

### P2 · Expand only after validating the workflow

- Generate valid and deliberately invalid synthetic examples from common constraints. Recheck every generated resource. Mark unsupported generators explicitly.
- Deepen ConceptMap, ValueSet and CodeSystem editing based on failed real imports. Add terminology coverage to offline site pages and link each diagnostic to its source version.
- Consider FML for migrating examples across profile revisions and SQL on FHIR for checking projections against example collections. Require a concrete author task and keep these integrations optional. Defer hosted collaboration, managed terminology and billing.
