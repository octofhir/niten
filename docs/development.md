# Development

## Testing a local FHIRSchema change

The standard build uses octofhir-fhirschema 0.4.5, octofhir-fhirpath 0.5.19, octofhir-fhir-model 0.1.20, octofhir-canonical-core 0.2.20 and fhir-diff 0.2.1 from crates.io. The term-squid-core dependency uses [281db7a](https://github.com/octofhir/term-squid/commit/281db7ab963e415e8ed7302562b9aaccc27eb4e5). Both FHIRPath and Term Squid resolve UCUM 0.9.5. See the [terminology decision](terminology-decision.md).

To test a matching FHIRSchema checkout, run this command from Niten.

```sh
node scripts/local-engine.mjs "$HOME/work/octofhir/fhirschema"
```

This runs the worker protocol tests and builds the executable used by the editor and CLI. The development manifest and lockfile stay in `engine/target/local-engine`. The source lockfile stays pinned. Rebuild with `cargo build --locked --manifest-path engine/Cargo.toml` to restore the registry build. The [DeviceState](../examples/device-state.json) fixture exercises a binding on a restricted choice.

## FSH compilation

The [niten-fsh worker](../engine/src/bin/niten-fsh.rs) calls `compile_profiles` from `maki-core` pinned to [v0.0.9](https://github.com/octofhir/maki/tree/v0.0.9). Cargo builds it with the default features. There is no dependency on a system Maki executable. The worker reads one JSON request with `files` (name and text), `canonical` and `fhirVersion`. Diagnostics identify a zero-based file index and a one-based line when available.

[Import](../cli/fsh-compile.mjs) uses Maki. [Export review](../cli/fsh-review.mjs) tries saved source, a limited edit to that source, then generated text. [Comparison](../cli/fsh-check.mjs) checks authored rules and independently rebuilt snapshots. The optional SUSHI 3.21.1 compatibility check uses the locked npm dependency. It never supplies a replacement import.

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

Use Node.js 24, npm and Rust 1.98 or newer. See [startup](start.md) for the launcher and local macOS build.

```sh
npm ci
npm run build
cargo fmt --manifest-path engine/Cargo.toml --check
cargo build --manifest-path engine/Cargo.toml --locked -j2
cargo test --manifest-path engine/Cargo.toml --locked -j2
cargo clippy --manifest-path engine/Cargo.toml --locked -j2 --all-targets -- -D warnings
npm test
```

For the compiler and browser suites, use Python 3.12+, curl and Python Playwright with Chromium. This example uses a fresh home for the [three pinned core packages](../scripts/fhir-core.json). The fixture script verifies every archive, including cache hits. It refuses to replace an existing FHIR package directory. Run these commands in a virtual environment with Playwright installed. The subshell keeps your usual home directory active afterward.

```sh
(
set -e
mkdir -p .evidence
export PLAYWRIGHT_BROWSERS_PATH="$PWD/.evidence/chromium"
python3 -m playwright install chromium
test_home="$(mktemp -d)"
export HOME="$test_home"
python3 scripts/cache-fhir-core.py .evidence/fhir-archives
NITEN_SUSHI_TEST=1 npm test
python3 tests/editor.py
python3 tests/fsh_review.py
python3 tests/explorer.py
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

Browser suites start isolated loopback servers with disposable SQLite files under `.evidence`. For an optional online registry check, run `NITEN_REGISTRY=1 python3 tests/install.py`. With `hl7.fhir.us.core#7.0.0` installed in your usual home directory, run `NITEN_US_CORE=1 python3 tests/packages.py`.
