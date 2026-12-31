# Development

## Standalone editor

[Build the executable](start.md#build-from-a-checkout) from the repository root. After `npm ci`, `npm run binary` builds the interface and release executable. For development, `npm run dev` rebuilds the interface and launches the debug executable. Restart that command after changing the UI. Cargo embeds the compiled assets from `dist/` at build time.

Without a subcommand, the [Rust entry point](../engine/src/standalone.rs) starts a [loopback HTTP server](../engine/src/desktop.rs). It serves the compiled Solid interface and handles [SQLite history](../engine/src/store.rs), [packages](../engine/src/registry.rs), [snapshot generation](../engine/src/snapshot.rs), [revision review](../engine/src/review.rs) and [IG export](../engine/src/guide.rs). Validation, Maki compilation, FHIR Diff and package operations can run as isolated subprocesses of the same binary. The finished editor runs without Node.js or the source tree.

The [folder session](../engine/src/folder.rs) accepts paths only from the native picker or `--project`. The SUSHI configuration reader and source index use Maki. A review refers to a saved draft revision, profile URL and input fingerprint. The server retains a single-use ticket, recomputes the patch and verifies its digest before replacing one file. The browser supplies neither a write path nor replacement text. [Folder tests](../tests/folder.py) use a disposable guide and isolated SQLite files.

The executable also supports [12 offline JSON commands](agents.md#commands). Run `./engine/target/release/niten describe` to see their schemas. The [CLI dispatcher](../engine/src/agent.rs) and [rmcp adapter](../engine/src/agent/mcp.rs) share the same handlers. With `niten mcp` the server speaks JSON-RPC over stdio. Both modes use only the supplied workspace and leave the editor's SQLite database closed.

### Prepare desktop builds

Run [Build standalone binaries](../.github/workflows/binary.yml) manually on main. Each native job prepares its final download, opens it outside the checkout, and runs [the first session twice](../tests/clean_start.py) in Chromium with a fresh home, empty PATH, default SQLite location and no package cache. [Port tests](../tests/port.py) exercise fallback and explicit bindings. macOS verifies the extracted app signature. Windows verifies the native controls and shutdown. Ubuntu installs the Debian package, validates its desktop entry and exercises the launch window in Xvfb. These are hosted runners with isolated application environments. They do not test consumer download quarantine, publisher trust or managed device policies.

Test builds use a Debian preview suffix. For a release, enable **Use the exact binary version** when dispatching the workflow. The jobs check the version and upload temporary artifacts. Publishing a tag and release is a separate maintainer action. After publishing, update [the download manifest](../src/pages/demo/config/release.json) with the version and byte sizes from the release assets. CI checks the [download page](https://octofhir.github.io/niten/#start) before deploying it to Pages. Downloads come directly from the public release.

## Frontend architecture

The editor and the static demo use Feature-Sliced Design. Start with the [editor page](../src/pages/editor/ui/EditorPage.tsx) to see how the panels fit together, or the [dialog router](../src/widgets/editor-dialogs/ui/Dialogs.tsx) to find the action behind a menu item.

| Layer | What belongs here | Examples |
| --- | --- | --- |
| [app](../src/app) | Startup, global styles and responsive layout | Mount the editor |
| [pages](../src/pages) | Screen composition and page lifecycle | Editor shortcuts, demo scenario selection |
| [widgets](../src/widgets) | Independent sections that combine actions and data | Explorer, inspector, checks, preview |
| [features](../src/features) | A task a user performs | Add a slice, review versions, exchange FSH, sync a folder |
| [entities](../src/entities) | Domain models and their operations | Profile inheritance, terminology, workspace history |
| [shared](../src/shared) | Reusable primitives with no editor state | HTTP transport, FHIR release constants, icons, downloads |

A slice groups one responsibility. Put its components and styles in `ui/`, state and rules in `model/`, transport in `api/` and local helpers in `lib/` as needed. Add only the segments the slice uses.

- Import down the table through the target's `index.ts`. Keep public exports explicit. Inside a slice, import the implementation directly. Use relative paths with file extensions so Node tests can load the same domain code as Vite.
- Compose sibling features in a widget or page. For a relationship between entities, expose only what the consumer needs through an `@x` file. For example, [profile/@x/workspace.ts](../src/entities/profile/@x/workspace.ts) is for the workspace entity alone. Shared segments can import each other's public APIs.
- Keep browser initialization inside the editor boundary. Importing the [workspace](../src/entities/workspace) opens storage and loads one catalogue. The [demo entry](../demo/main.tsx) passes generated cases and the logo to its page. It must work offline without workspace access. Pure model tests can use [profile](../src/entities/profile/index.ts), [scenario](../src/entities/scenario/index.ts) and other domain APIs without a DOM.

For example, a change to the FSH import review starts in [ImportDialog](../src/features/transfer-fsh/ui/ImportDialog.tsx). Shared comparison rules belong in [comparison.ts](../src/features/transfer-fsh/model/comparison.ts). Validation of the original source files belongs to [the FSH entity](../src/entities/fsh/model/source.ts). The workspace applies an accepted import in [load.ts](../src/entities/workspace/model/load.ts).

Run `npm run check:fsd` for a fast boundary check. [The checker](../scripts/check-fsd.mjs) also runs during `npm run build`. It checks static imports, re-exports, type references, literal dynamic imports and cycles between eagerly loaded modules. The [fixture tests](../tests/architecture.test.ts) cover valid and invalid dependencies.

## Static review demo

The [public demo](https://octofhir.github.io/niten/) is a separate build. With the debug standalone binary built, Python 3.11+ and Playwright Chromium installed, run the following from the repository root.

```sh
npm run demo
python3 tests/demo.py
python3 -m http.server 8080 --bind 127.0.0.1 --directory demo/dist
```

Set `NITEN_BINARY` to use another standalone build. The [generator](../scripts/demo-data.py) supplies only a synthetic Patient exercise and the checked-in DeviceReading and DeviceState fixtures to Niten. Keep those fixtures synthetic. It checks the differential with FHIR Diff, validates both revisions including each adjusted example, and builds patches from Niten’s FSH exports. Failed expectations stop the build. The page loads the generated results as part of its bundle. It has no editor API, storage or upload path. Only preset identifiers appear in shared URL fragments.

CI serves the production output under `/niten/`, checks downloads and tries each patch on the original FSH. Successful pushes to `octofhir/niten` on `main` publish only `demo/dist/` to GitHub Pages. Pull requests run the same tests without deploying. The editor build and executable do not include the demo.

## Testing a local FHIRSchema change

The standard build uses octofhir-fhirschema 0.4.5, octofhir-fhirpath 0.5.19, octofhir-fhir-model 0.1.20, octofhir-canonical-core 0.2.20 and fhir-diff 0.2.1 from crates.io. The term-squid-core dependency uses [281db7a](https://github.com/octofhir/term-squid/commit/281db7ab963e415e8ed7302562b9aaccc27eb4e5). Both FHIRPath and Term Squid resolve UCUM 0.9.5. See the [terminology decision](terminology-decision.md).

To test a matching FHIRSchema checkout, run this command from Niten.

```sh
node scripts/local-engine.mjs "$HOME/work/octofhir/fhirschema"
```

This runs worker protocol tests and builds the individual test binaries. The editor, CLI and MCP server continue to use the engine embedded in the standalone executable. The development manifest and lockfile stay in `engine/target/local-engine`. The source lockfile stays pinned. Rebuild with `cargo build --locked --manifest-path engine/Cargo.toml` to restore the registry build. The [DeviceState](../examples/device-state.json) fixture exercises a binding on a restricted choice.

## FSH compilation

The [niten-fsh worker](../engine/src/bin/niten-fsh.rs) calls `compile_profiles` from `maki-core` pinned to [v0.0.9](https://github.com/octofhir/maki/tree/v0.0.9). Cargo builds it with the default features. There is no dependency on a system Maki executable. The worker reads one JSON request with `files` (name and text), `canonical` and `fhirVersion`. Diagnostics identify a zero-based file index and a one-based line when available.

The editor [reviews exports](../engine/src/review/source.rs) by trying the saved source, a limited edit to that source, then generated text. [Comparison](../engine/src/review/fsh.rs) checks authored rules and independently rebuilt snapshots. Users can supply StructureDefinition JSON from a SUSHI build for comparison. Only the test suite runs the pinned `fsh-sushi@3.21.1` dependency.

### Cases from the SUSHI issue tracker

These [Maki tests](https://github.com/octofhir/maki/blob/v0.0.9/crates/maki-core/tests/profile_compiler.rs) and [Niten tests](../tests/fsh-compile.test.ts) exercise specific behaviors. An issue link explains the scenario. It does not imply the problem is still open in SUSHI.

| Case | Expected result |
| --- | --- |
| [Constraints on child profiles](https://github.com/FHIR/sushi/issues/1663) and [closed slicing](https://github.com/FHIR/sushi/issues/471) | Reject weaker cardinality, removal of inherited Must Support, a weaker binding and new slices under closed slicing. Allow slices defined alongside the original declaration. |
| [Must Support on slice members](https://github.com/FHIR/sushi/issues/1666) | Keep an explicit flag on a slice child even when the unsliced child carries the same flag. |
| [Integer overflow](https://github.com/FHIR/sushi/issues/1668) | Check signed, positive and unsigned integer bounds against the declared FHIR type, including typed choices. |
| [Year precision](https://github.com/FHIR/sushi/issues/1483) | Preserve a four-digit year on a date field. Report SUSHI 3.21.1’s rejection of the unquoted year without replacing the Maki output. |
| [Zero-argument RuleSets](https://github.com/FHIR/sushi/issues/1558) | Accept empty parentheses in Maki. Prefer omitting them in sources shared with other compilers. |

## Checks

Use Node.js 24, npm and Rust 1.98 or newer. The commands below build the test workers and the standalone executable, then run the Rust and Node suites. The [SQLite compatibility test](../tests/standalone_storage.test.ts) uses `NITEN_BINARY` to verify that existing revisions survive edits in the Rust application.

```sh
npm ci
npm run build
cargo fmt --manifest-path engine/Cargo.toml --check
cargo build --manifest-path engine/Cargo.toml --locked --features standalone -j2
cargo test --manifest-path engine/Cargo.toml --locked --features standalone -j2
cargo clippy --manifest-path engine/Cargo.toml --locked --features standalone -j2 --all-targets -- -D warnings
NITEN_BINARY="$PWD/engine/target/debug/niten" npm test
```

For the compiler and browser suites, use Python 3.12+, curl and Python Playwright with Chromium. This example uses a fresh home for the [three pinned core packages](../scripts/fhir-core.json). The fixture script verifies every archive, including cache hits. It refuses to replace an existing FHIR package directory. Run these commands in a virtual environment with Playwright installed. The subshell keeps your usual home directory active afterward.

```sh
(
set -e
mkdir -p .evidence
export NITEN_BINARY="$PWD/engine/target/debug/niten"
export PLAYWRIGHT_BROWSERS_PATH="$PWD/.evidence/chromium"
python3 -m playwright install chromium
test_home="$(mktemp -d)"
export HOME="$test_home"
python3 scripts/cache-fhir-core.py .evidence/fhir-archives
NITEN_SUSHI_TEST=1 npm test
python3 tests/standalone.py "$NITEN_BINARY"
python3 tests/editor.py
python3 tests/getting_started.py
python3 tests/fsh_review.py
python3 tests/folder.py
python3 tests/explorer.py
python3 tests/explorer_filters.py
python3 tests/large_output.py
python3 tests/impact.py
python3 tests/comparison.py
python3 tests/import_race.py
python3 tests/author.py
python3 tests/validation.py
python3 tests/agent_review.py
python3 tests/persistence.py
python3 tests/releases.py
python3 tests/packages.py
python3 tests/install.py
python3 tests/slicing.py
python3 tests/guide.py
python3 tests/terminology.py
)
```

The [first session test](../tests/getting_started.py) starts Niten with an empty home and package cache, checks the exercise on R4, R5 and R6 ballot 5, verifies that replay preserves the active project and tests startup recovery.

The [standalone smoke test](../tests/standalone.py) copies the executable to a temporary directory and checks startup and recovery. Other browser suites use [BrowserServer](../tests/browser_server.py), which starts `NITEN_BINARY` or `engine/target/debug/niten` with a disposable database under `.evidence`. For an optional online registry check, run `NITEN_REGISTRY=1 python3 tests/install.py`. With `hl7.fhir.us.core#7.0.0` installed in your usual home directory, run `NITEN_US_CORE=1 python3 tests/packages.py`.

## Measure large profiles

Run `python3 tests/large_profiles.py` with `NITEN_BINARY` pointing to an optimized standalone build. The script uses isolated SQLite databases and R4 Questionnaire and ExplanationOfBenefit profiles with 96 slices and 385 differential elements each. Set `NITEN_US_CORE=1` to include a Patient derived from a locally installed `hl7.fhir.us.core#7.0.0`.

Compare builds on the same machine and browser. Each JSON record reports the initial load and medians for five trials after a warm-up. Search, selection, Must Support edits and broad search include the frame after the DOM change. The checked time includes debounce and requests. Clone, serialization and browser storage timings cover the synchronous edit. The rows field counts mounted elements, including context. Timing varies with load and refresh rate. CI checks reachability and bounded rendering instead of imposing a millisecond limit.

The tree and Changes render a moving window above 120 rows. Previews over 350 lines or 50,000 UTF-16 code units use one selectable text node plus visible line numbers. The [output test](../tests/large_output.py) compares the full JSON preview with the download.
