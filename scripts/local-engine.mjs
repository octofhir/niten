// Build and test the worker against an explicit local FHIRSchema checkout.
// Isolate Cargo's development lockfile while sharing the project's build cache.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.argv.length !== 3) throw Error('Usage: node scripts/local-engine.mjs <fhirschema repository>')
const crate = realpathSync(join(process.argv[2], 'octofhir-fhirschema'))
if (!existsSync(join(crate, 'Cargo.toml'))) throw Error('Missing octofhir-fhirschema crate')
const engine = fileURLToPath(new URL('../engine/', import.meta.url))
const target = join(engine, 'target')
const local = join(target, 'local-engine')
mkdirSync(local, { recursive: true })
const manifest = join(local, 'Cargo.toml')
const source = readFileSync(join(engine, 'Cargo.toml'), 'utf8')
const lock = readFileSync(join(engine, 'Cargo.lock'))
writeFileSync(join(local, 'Cargo.lock'), lock)
writeFileSync(
  manifest,
  source.replaceAll('path = "src/', 'path = "../../src/') +
    `
[workspace]

[[bin]]
name = "niten-engine"
path = "../../src/main.rs"

[[test]]
name = "protocol"
path = "../../tests/protocol.rs"

[[test]]
name = "diff"
path = "../../tests/diff.rs"

[[test]]
name = "fsh"
path = "../../tests/fsh.rs"

[patch.crates-io]
octofhir-fhirschema = { path = ${JSON.stringify(crate)} }
`
)
const cargo = (args, stdio = 'inherit') =>
  execFileSync('cargo', [...args, '--manifest-path', manifest], {
    cwd: engine,
    stdio,
    encoding: 'utf8',
    env: { ...process.env, CARGO_INCREMENTAL: '0', CARGO_TARGET_DIR: target, CARGO_BUILD_JOBS: '2' },
  })
const deps = cargo(['tree', '--depth', '1', '--prefix', 'none'], ['ignore', 'pipe', 'inherit'])
if (
  !deps
    .split('\n')
    .some((line) => line.startsWith('octofhir-fhirschema v') && line.includes('(' + crate + ')'))
)
  throw Error('The local crate version does not satisfy the worker dependency.')
cargo(['test', '--locked'])
cargo(['build', '--locked'])

// The choice case requires the translator fix in the local checkout.
const executable = join(target, 'debug', 'niten-engine' + (process.platform === 'win32' ? '.exe' : ''))
const { deepStrictEqual } = await import('node:assert/strict')
for (const name of ['device-state', 'device-reading']) {
  const workspace = JSON.parse(
    readFileSync(new URL('../examples/' + name + '.json', import.meta.url), 'utf8')
  )
  const { profiles, samples, terminology } = workspace
  const url = profiles[0].url
  const r = JSON.parse(
    execFileSync(executable, [], {
      input: JSON.stringify({ profiles, url, examples: samples[url], terminology }),
      encoding: 'utf8',
    })
  )
  deepStrictEqual(
    r.results.map((row) => [row.valid, row.errors[0]?.type, row.warnings?.[0]?.type]),
    [
      [true, undefined, undefined],
      [false, 'FS1012', undefined],
      [false, 'FS1010', undefined],
      [true, undefined, 'FS1010'],
    ]
  )
  console.log(name + ' ✓')
}
