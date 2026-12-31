import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { openStore } from './reference/storage.mjs'

const binary = process.env.NITEN_BINARY
const url = 'https://example.org/StructureDefinition/ExamplePatient'
const base = 'https://example.org/StructureDefinition/BasePatient'

function workspace(version: string) {
  return {
    niten: 1,
    profiles: [
      {
        resourceType: 'StructureDefinition',
        name: 'ExamplePatient',
        type: 'Patient',
        url,
        title: 'Patient 👩🏻',
        baseDefinition: base,
        differential: { element: [{ id: 'Patient.name', path: 'Patient.name', min: 1 }] },
      },
      { resourceType: 'StructureDefinition', name: 'BasePatient', type: 'Patient', url: base },
    ],
    dependencies: { [base]: { name: 'example.base', version, core: false } },
    samples: { [url]: [{ resourceType: 'Patient', id: 'synthetic' }] },
    terminology: [{ resourceType: 'ValueSet', url: 'https://example.org/status' }],
    guide: {
      packageId: 'org.example.test',
      version: '1.0.0-beta.1',
      title: 'Local example',
      canonical: 'https://example.org',
      pages: [{ slug: 'index', depth: 0, title: 'Welcome', body: 'Synthetic guide' }],
    },
    fshSources: [
      {
        canonical: 'https://example.org',
        urls: [url],
        files: [{ name: 'source.fsh', text: '\uFEFF// Comment\r\nProfile: ExamplePatient\r\n' }],
      },
    ],
  }
}

async function start(t: TestContext, dir: string, db: string, home = dir) {
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const address = probe.address()
  assert.ok(address && typeof address === 'object')
  const origin = 'http://127.0.0.1:' + address.port
  await new Promise<void>((done) => probe.close(() => done()))
  const child = spawn(resolve(binary!), ['--port', String(address.port), '--no-open'], {
    cwd: dir,
    env: {
      HOME: home,
      USERPROFILE: home,
      SYSTEMROOT: process.env.SYSTEMROOT,
      PATH: '',
      NITEN_DB: db,
      NITEN_PACKAGE_CACHE: join(dir, 'packages'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let errors = ''
  child.stderr.setEncoding('utf8').on('data', (s) => (errors += s))
  const closed = new Promise<void>((done) => child.once('close', () => done()))
  async function stop() {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    const force = setTimeout(() => child.kill('SIGKILL'), 3000)
    await closed
    clearTimeout(force)
  }
  t.after(async () => {
    await stop()
    rmSync(dir, { recursive: true, force: true })
  })
  const ready = new Promise<void>((done, fail) => {
    const timer = setTimeout(() => fail(Error('Startup timed out. ' + errors)), 30000)
    let output = ''
    child.stdout.setEncoding('utf8').on('data', (s) => {
      output += s
      if (output.includes('Niten ready at ' + origin + '/')) {
        clearTimeout(timer)
        done()
      }
    })
    child.once('error', fail)
    child.once('close', () => {
      clearTimeout(timer)
      fail(Error('Standalone process stopped before startup. ' + errors))
    })
  })
  await ready
  async function api(action: string, data: object = {}, status = 200) {
    const response = await fetch(origin + '/api/workspace/' + action, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', connection: 'close' },
      body: JSON.stringify({ fhirVersion: '4.0.1', ...data }),
      signal: AbortSignal.timeout(10000),
    })
    const result = await response.json()
    assert.equal(response.status, status, JSON.stringify(result))
    return result
  }
  return { api, stop, origin }
}

test(
  'SQLite revisions are interchangeable between legacy storage and the standalone binary',
  {
    skip: !binary,
  },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'niten sqlite '))
    const db = join(dir, 'private', 'project.sqlite')
    const source = openStore(db)
    let first
    try {
      first = source.save({ baseRevision: 0, workspace: workspace('1.0.0') })
    } finally {
      source.close()
    }

    const { api, stop } = await start(t, dir, db)
    assert.deepEqual(await api('read'), first)
    assert.deepEqual(await api('read', { fhirVersion: '5.0.0' }), {
      revision: 0,
      updatedAt: 0,
      workspace: null,
    })
    assert.deepEqual(await api('save', { baseRevision: 1, workspace: first.workspace }), first)
    const invalid = workspace('2.0.0')
    invalid.fshSources[0].files[0].name = '../not-local.fsh'
    assert.equal((await api('save', { baseRevision: 1, workspace: invalid }, 400)).code, 'invalid')
    const second = await api('save', {
      baseRevision: 1,
      workspace: workspace('2.0.0'),
      requireRollback: true,
    })
    assert.equal(second.revision, 2)
    assert.deepEqual(second.workspace, workspace('2.0.0'))
    assert.equal((await api('save', { baseRevision: 1, workspace: first.workspace }, 409)).code, 'conflict')
    assert.equal((await api('restore', { baseRevision: 2, revision: 77 }, 400)).code, 'not_found')
    const third = await api('restore', { baseRevision: 2, revision: 1 })
    assert.equal(third.revision, 3)
    assert.deepEqual(third.workspace, first.workspace)
    const history = await api('history')
    assert.deepEqual(history[2].beforeUpdate, ['example.base 1.0.0 → 2.0.0'])
    assert.equal(history[1].bytes, Buffer.byteLength(JSON.stringify(second.workspace)))
    await stop()

    // The native server initialized a second, empty database for R5.
    const fresh = openStore(db + '.r5.sqlite')
    try {
      assert.deepEqual(fresh.read(), { revision: 0, updatedAt: 0, workspace: null })
    } finally {
      fresh.close()
    }
    const reopened = openStore(db)
    try {
      assert.deepEqual(reopened.read(), third)
      assert.deepEqual(reopened.readRevision(1), first)
      assert.deepEqual(reopened.readRevision(2), second)
      assert.deepEqual(reopened.history(), history)
      assert.equal(reopened.restore({ baseRevision: 3, revision: 2 }).revision, 4)
    } finally {
      reopened.close()
    }
  }
)

test(
  'native import, preview and export agree with real SUSHI output on three FHIR releases',
  {
    skip: !binary || process.env.NITEN_SUSHI_TEST !== '1',
  },
  async (t) => {
    const { default: sushi } = await import('./reference/import-fsh.cjs')
    const dir = mkdtempSync(join(tmpdir(), 'niten fsh '))
    const { origin } = await start(t, dir, join(dir, 'test.sqlite'), process.env.HOME)
    const canonical = 'https://clinic.example.org/ig'
    const files = [
      { name: 'local.fsh', text: 'Profile: LocalPatient\nParent: Patient\nId: local-patient\n* name MS\n' },
    ]
    async function post(action: string, body: object, expected = 200) {
      const response = await fetch(origin + '/api/fsh' + action, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60000),
      })
      const result = await response.json()
      assert.equal(response.status, expected, JSON.stringify(result))
      return result
    }
    for (const fhirVersion of ['4.0.1', '5.0.0', '6.0.0-ballot5']) {
      const reference = (await sushi.compileFiles(files, fhirVersion, canonical)).profiles
      const request = { files, fhirVersion, canonical, reference }
      const imported = await post('', request)
      assert.deepEqual(
        imported.compatibility,
        { notes: [], changes: [] },
        fhirVersion + JSON.stringify(imported.compatibility)
      )
      const { profiles } = imported
      const preview = await post('/preview', { profiles, url: profiles[0].url })
      const output = await post('/export', { fhirVersion, canonical, profiles, context: profiles, reference })
      assert.equal(output.files[0].text, preview.text)
      assert.equal(output.mode, 'generated')
      for (const field of ['changes', 'notes', 'issues'])
        assert.deepEqual(output[field], [], JSON.stringify(output))
      assert.deepEqual(output.compatibility, { notes: [], changes: [] })
      const rebuilt = await sushi.compileFiles(output.files, fhirVersion, canonical)
      assert.deepEqual(rebuilt.profiles, reference)
      reference[0].differential.element.find((e: any) => e.id === 'Patient.name').mustSupport = false
      const changed = await post('', request)
      assert.ok(changed.compatibility.changes.some((c: any) => c.field === 'mustSupport'))
      assert.deepEqual(changed.profiles, profiles)
    }
    await post('/archive', { files: [{ name: '../unsafe.fsh', text: 'x' }] }, 400)
    await post('/archive', { files: files.concat(files) }, 400)
  }
)
