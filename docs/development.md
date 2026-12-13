# Development

## Testing a local FHIRSchema change

The standard build pins a Git revision of octofhir-fhirschema. To run Niten against a compatible checkout containing the multi-coding and choice binding fixes, use this command from Niten.

```sh
node scripts/local-engine.mjs "$HOME/work/octofhir/fhirschema"
```

This runs the worker tests and builds the executable used by the editor and CLI. The development manifest and lockfile stay in `engine/target/local-engine`. The source lockfile stays pinned. Rebuild with the standard command to restore the pinned Git dependency. The [DeviceState](../examples/device-state.json) fixture exercises a binding on a restricted choice.

## Checks

```sh
npm run build
NITEN_SUSHI_TEST=1 npm test
cargo test --manifest-path engine/Cargo.toml --locked
cargo clippy --manifest-path engine/Cargo.toml --locked --all-targets -- -D warnings
mkdir -p .evidence
python3 tests/editor.py
python3 tests/author.py
python3 tests/validation.py
python3 tests/agent_review.py
```

The browser test requires a running local server, Python Playwright with Chromium and the optional FSH importer. It uses a separate browser context.
