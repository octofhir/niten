# Development

## Testing a local FHIRSchema change

The standard build uses octofhir-fhirschema 0.4.5, octofhir-fhirpath 0.5.19, octofhir-fhir-model 0.1.20, octofhir-canonical-core 0.2.20 and fhir-diff 0.2.1 from crates.io. The unpublished term-squid-core dependency uses [281db7a](https://github.com/octofhir/term-squid/commit/281db7ab963e415e8ed7302562b9aaccc27eb4e5). Both FHIRPath and Term Squid resolve UCUM 0.9.5. See the [terminology decision](terminology-decision.md).

To test a matching FHIRSchema checkout, run this command from Niten.

```sh
node scripts/local-engine.mjs "$HOME/work/octofhir/fhirschema"
```

This runs the worker protocol tests and builds the executable used by the editor and CLI. The development manifest and lockfile stay in `engine/target/local-engine`. The source lockfile stays pinned. Rebuild with `cargo build --locked --manifest-path engine/Cargo.toml` to restore the registry build. The [DeviceState](../examples/device-state.json) fixture exercises a binding on a restricted choice.

## Checks

```sh
npm run build
NITEN_SUSHI_TEST=1 npm test
cargo test --manifest-path engine/Cargo.toml --locked
cargo clippy --manifest-path engine/Cargo.toml --locked --all-targets -- -D warnings
mkdir -p .evidence
python3 tests/editor.py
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
# Optional online check with an isolated package cache
NITEN_REGISTRY=1 python3 tests/install.py
# Optional with hl7.fhir.us.core#7.0.0 installed
NITEN_US_CORE=1 python3 tests/packages.py
```

Browser suites start isolated loopback servers with disposable SQLite files under `.evidence`. Install Python Playwright with Chromium. The editor suite also needs the optional FSH importer.
