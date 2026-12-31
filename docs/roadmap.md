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
| FSH | SUSHI import, live output and semantic round-trip tests | Original formatting, aliases, RuleSets and comments are not represented by a compiled differential. Unsupported output in comments is ignored on recompile. |
| Terminology | Nested CodeSystems, designations, local ValueSet composition and expansion, direct ConceptMaps | Broader mapping logic and every filter or external code system are outside the current offline coverage. |
| Packages and publishing | Registry or archive installation, version pins, migration preview, draft IG package, offline HTML and static site | Dependency installation is distinct from opening a complete editable IG source tree. The manifest and project checks alone cannot prove the archive is self-contained. |
| Storage and agents | SQLite history, recovery, conflict detection, CLI and MCP, revision-checked agent edits | A server shares a workspace per release. The browser draft, SQLite history and a Git working tree have different lifetimes. |

The first 17 commits built each of these features in succession. At review, the remote default branch matched the local baseline, the [latest CI run](https://github.com/octofhir/niten/actions/runs/49161413662) and four preceding runs passed, and the [open issue list](https://github.com/octofhir/niten/issues?q=is%3Aissue%20state%3Aopen) was empty. Existing CI covers Rust, Node, the bundle and isolated browser flows. Compiler-backed FSH tests and external package fixtures need explicit setup. No repository license file was present. Select a license with the maintainers and document third-party data attribution before inviting redistribution.

## Risks and changes in this pass

- **Wrong rule or stale output.** Selecting a lazy child and collapsing its parent could show the root while editing the hidden child. Selection now follows the visible ancestor. Search projects one additional layer and stops at recursive references until expanded further. Keyboard navigation and the missing-field diagnostic link have [browser coverage](../tests/explorer.py).
- **Inheritance.** A local parent with `Patient.birthDate 1..0` could yield an invalid descendant snapshot. [Snapshot generation](../cli/snapshot.mjs) checks authored ancestors. In-place edits invalidate affected local snapshots, including children disconnected by a parent version change. Undo retains the previous workspace. Ordered slice comparison now checks the sequence of common members in explicitly ordered groups.
- **Validation.** The [worker](../engine/src/main.rs) rejects mismatched constraint bases, evaluates root Extension components separately for each parent comparison and preserves differential warnings when the translator uses an imported snapshot root. [Protocol tests](../engine/tests/protocol.rs) exercise these cases. The UI waits through its debounce before ordering profiles for the validator.
- **Import and history.** A late compiler response can no longer insert a profile after the author has changed the source or reopened Import. [Regression test](../tests/import_race.py). The new last-edit comparison stores only local verdicts in memory. No SQLite, workspace or protocol migration is required.
- **Dependencies.** Five direct OctoFHIR libraries now use published releases. [Development notes](development.md) explain the remaining Git dependency, UCUM constraint and local override.

## Priorities and acceptance tests

### P0 · Make review trustworthy

1. **Reproducible comparisons delivered.** [Review two SQLite revisions or two files](comparison.md) with FHIR Diff, example replay and diagnostic changes. Next, extend reference fixtures for complex choice paths and imported reslices, then cross-check the results against independent implementations.
2. **Export safety.** List every unsupported FSH rule with a link to the element before download. Retain the original source. Add fixture-driven SUSHI checks in CI with cached core packages and versioned tool inputs. Compare the authored differential, effective snapshot and compiler output separately. Include inherited Must Support, a nested extension discriminator and reslices.
3. **Independent IG verification.** Unpack the archive into an empty cache and resolve only declared dependencies. Verify the ImplementationGuide dependency references, package manifest, examples, versioned bindings and omitted terminology. Run a pinned IG Publisher separately and link discrepancies to elements. The current [guide builder](../cli/guide.mjs) records dependencies in the package manifest. [Project checks](../cli/tools.mjs) can see workspace terminology absent from an export.

### P1 · Work inside an existing repository

4. **Open a folder read-only first.** Recognize SUSHI configuration, source FSH, resource JSON, pages and dependencies. Show ownership and source locations. Preview a minimal patch, reject stale file hashes and ambiguous macro expansions, recompile in a temporary directory and verify an unchanged round trip. Never rewrite unrelated files. Keep SQLite recovery available.
5. **Large profiles and guidance.** Measure search, selection and edit latency on large Questionnaire, ExplanationOfBenefit and pinned US Core fixtures. Profile [workspace cloning](../src/state.ts), [synchronous draft storage](../src/persistence.ts), preview rendering, worker startup and terminology expansion separately. Optimize the measured bottleneck. Preserve checks and crash recovery. Add exact slice targets, source breadcrumbs and compact filters for overrides, inherited rules, Must Support and issues.
6. **First launch and adoption.** Package a local launcher and a diagnostic command for Rust, Node, SUSHI and cached packages. Test from a clean checkout. Offer a static synthetic review demo without uploads. Ask three IG authors to identify the changed rule and affected examples, then return a patch. Measure setup time, wrong attributions and unintended file changes.

### P2 · Expand only after validating the workflow

- Generate valid and deliberately invalid synthetic examples from common constraints. Recheck every generated resource. Mark unsupported generators explicitly.
- Deepen ConceptMap, ValueSet and CodeSystem editing based on failed real imports. Add terminology coverage to offline site pages and link each diagnostic to its source version.
- Consider FML for migrating examples across profile revisions and SQL on FHIR for checking projections against example collections. Require a concrete author task and keep these integrations optional. Defer hosted collaboration, managed terminology and billing.
