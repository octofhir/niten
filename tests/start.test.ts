import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

async function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'niten launcher '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const file = (...parts: string[]) => join(root, ...parts)
  for (const dir of ['scripts', 'bin', 'engine/src']) mkdirSync(file(dir), { recursive: true })
  const script = file('scripts/start.mjs')
  copyFileSync(new URL('../scripts/start.mjs', import.meta.url), script)
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const env = {
    HOME: root,
    USERPROFILE: root,
    PATH: file('bin'),
    PORT: String(address.port),
    NITEN_NO_OPEN: '1',
    NITEN_DB: file('preserve.sqlite'),
    CARGO_TARGET_DIR: file('my target'),
    NODE: process.execPath,
  }
  writeFileSync(env.NITEN_DB, 'untouched')
  function run(options = {}, args = [script]) {
    const result = spawnSync(process.execPath, args, {
      cwd: file('bin'),
      env: { ...env, ...options },
      encoding: 'utf8',
      timeout: 10000,
    })
    assert.ifError(result.error)
    assert.equal(readFileSync(env.NITEN_DB, 'utf8'), 'untouched')
    return result
  }
  const close = () => new Promise<void>((ok) => server.close(() => ok()))
  t.after(() => {
    if (server.listening) server.close()
  })
  return { file, close, run, script }
}

test('import does nothing and bad or occupied ports fail before installing packages', async (t) => {
  const { run, close, file } = await fixture(t)
  const imported = run({}, ['--input-type=module', '-e', "await import('../scripts/start.mjs')"])
  assert.equal(imported.status, 0, imported.stderr)
  assert.equal(imported.stdout, '')
  assert.match(run({ PORT: '0' }).stderr, /Set PORT/)
  const busy = run()
  assert.equal(busy.status, 1)
  assert.match(busy.stderr, /already in use/)
  assert.equal(existsSync(file('node_modules')), false)
  await close()
})

// Stub both tools to keep the tests offline and independent of the real checkout.
test(
  'bootstrap once, refresh only stale inputs and preserve overrides',
  { skip: process.platform === 'win32' },
  async (t) => {
    const { file, run, close } = await fixture(t)
    await close()
    const pkg = { dependencies: { tiny: '1' } }
    const lock = { packages: { '': pkg, 'node_modules/tiny': { version: '1', integrity: 'fixture' } } }
    writeFileSync(file('package.json'), JSON.stringify(pkg))
    writeFileSync(file('package-lock.json'), JSON.stringify(lock))
    writeFileSync(file('engine/Cargo.toml'), '')
    writeFileSync(file('engine/Cargo.lock'), 'deps')
    writeFileSync(file('engine/src/main.rs'), 'original')
    writeFileSync(
      file('server.mjs'),
      `
    import { existsSync } from 'node:fs'
    for (const key of ['NITEN_ENGINE', 'NITEN_DIFF', 'NITEN_PACKAGES', 'NITEN_FSH']) {
      if (!existsSync(process.env[key])) throw Error('Missing ' + key)
    }
    console.log('Serving with', process.env.NITEN_ENGINE)
  `
    )
    const stub = (name: string, body: string) =>
      writeFileSync(file('bin', name), '#!/bin/sh\necho ' + name + ' "$@"\n' + body, { mode: 0o755 })
    assert.match(run().stderr, /Could not find npm/)
    mkdirSync(file('node_modules'))
    writeFileSync(file('node_modules/unmanaged'), 'keep')
    assert.match(run().stderr, /unmanaged/)
    assert.equal(readFileSync(file('node_modules/unmanaged'), 'utf8'), 'keep')
    rmSync(file('node_modules/unmanaged'))
    stub(
      'npm',
      `exec "$NODE" --input-type=module -e '
    import { mkdirSync, copyFileSync, writeFileSync } from "node:fs"
    mkdirSync("node_modules/tiny", {recursive: true})
    copyFileSync("package-lock.json", "node_modules/.package-lock.json")
    writeFileSync("node_modules/tiny/package.json", JSON.stringify({version:"1"}))
  '`
    )
    const missing = run()
    assert.match(missing.stdout, /npm ci/)
    assert.match(missing.stderr, /Could not find cargo/)
    stub(
      'cargo',
      `exec "$NODE" --input-type=module -e '
    import { mkdirSync, writeFileSync } from "node:fs"
    const dir = process.env.CARGO_TARGET_DIR + "/debug/"
    mkdirSync(dir, {recursive: true})
    for (const worker of ["engine", "packages", "diff", "fsh"])
      writeFileSync(dir + "niten-" + worker, "built", {mode:0o755})
  '`
    )
    function launch(options = {}) {
      const result = run(options)
      assert.equal(result.status, 0, result.stderr)
      assert.match(result.stdout, /Niten is ready/)
      assert.equal(result.stderr, '')
      return result.stdout
    }
    assert.match(launch(), /cargo build --locked -j2/)
    assert.doesNotMatch(launch(), /npm ci|cargo build/)
    writeFileSync(file('engine/src/main.rs'), 'changed')
    assert.match(launch(), /cargo build --locked -j2/)
    writeFileSync(file('node_modules/tiny/package.json'), '{"version":"0"}')
    const refreshed = launch()
    assert.match(refreshed, /npm ci/)
    assert.doesNotMatch(refreshed, /cargo build/)
    rmSync(file('my target/debug/niten-engine'))
    assert.ok(launch({ NITEN_ENGINE: file('bin/cargo') }).includes('Serving with ' + file('bin/cargo')))
    assert.match(run({ NITEN_ENGINE: 'missing' }).stderr, /Check NITEN_ENGINE/)
    assert.match(launch(), /cargo build --locked -j2/)
    writeFileSync(file('package.json'), '{}')
    assert.match(run().stderr, /disagree/)
  }
)
