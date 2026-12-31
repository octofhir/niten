import assert from 'node:assert/strict'
import { once } from 'node:events'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { openStore } from './reference/storage.mjs'

function setup(t: TestContext) {
  const root = fileURLToPath(new URL('../.evidence/', import.meta.url))
  mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(join(root, 'storage-test-'))
  const file = join(dir, 'private', 'niten.sqlite')
  const connections: ReturnType<typeof openStore>[] = []
  t.after(() => {
    for (const store of connections) store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return {
    dir,
    file,
    open() {
      const store = openStore(file)
      connections.push(store)
      return store
    },
  }
}

function example(title = 'Patient 👩🏻') {
  const url = 'https://example.org/fhir/StructureDefinition/patient'
  return {
    niten: 1,
    profiles: [{ resourceType: 'StructureDefinition', name: 'ExamplePatient', type: 'Patient', title, url }],
    samples: { [url]: [{ resourceType: 'Patient', id: 'synthetic' }] },
    terminology: [{ resourceType: 'ValueSet', url: 'https://example.org/fhir/ValueSet/status' }],
  }
}

test('a private WAL database retains exact JSON and UTF-8 history metadata across reopen', (t) => {
  const { open, file, dir } = setup(t)
  const store = open()
  assert.deepEqual(store.read(), { revision: 0, workspace: null, updatedAt: 0 })
  assert.deepEqual(store.history(), [])
  const workspace = example()
  const before = Date.now()
  const saved = store.save({ baseRevision: 0, workspace })
  assert.ok(saved.updatedAt >= before && saved.updatedAt <= Date.now())
  assert.deepEqual(store.history(), [
    {
      revision: 1,
      updatedAt: saved.updatedAt,
      profiles: 1,
      bytes: Buffer.byteLength(JSON.stringify(workspace)),
    },
  ])
  workspace.profiles[0].title = 'changed after save'
  assert.deepEqual(saved.workspace, example())
  const inspect = new DatabaseSync(file, { readOnly: true })
  try {
    assert.equal(inspect.prepare('PRAGMA journal_mode').get()?.journal_mode, 'wal')
    assert.equal(inspect.prepare('PRAGMA user_version').get()?.user_version, 1)
    assert.ok(inspect.prepare('PRAGMA application_id').get()?.application_id)
    if (process.platform !== 'win32') {
      assert.equal(statSync(join(dir, 'private')).mode & 0o777, 0o700)
      for (const path of [file, file + '-wal', file + '-shm'])
        assert.equal(statSync(path).mode & 0o777, 0o600)
    }
  } finally {
    inspect.close()
  }
  store.close()
  if (process.platform !== 'win32') chmodSync(file, 0o644)
  const again = open()
  assert.deepEqual(again.read(), saved)
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  const { niten, profiles, samples, terminology } = example()
  assert.deepEqual(
    again.save({ baseRevision: 1, workspace: { samples, profiles, niten, terminology } }),
    saved
  )
  assert.equal(again.history().length, 1)
})

test('two connections use optimistic concurrency for saves, duplicate saves and restores', (t) => {
  const { open } = setup(t)
  const first = open(),
    second = open()
  const v1 = first.save({ baseRevision: 0, workspace: example('One') })
  assert.deepEqual(second.read(), v1)
  assert.throws(() => second.save({ baseRevision: 0, workspace: v1.workspace }), {
    code: 'conflict',
    currentRevision: 1,
  })
  const v2 = second.save({ baseRevision: 1, workspace: example('Two') })
  assert.throws(() => first.save({ baseRevision: 1, workspace: example('Stale') }), {
    code: 'conflict',
    currentRevision: 2,
  })
  assert.throws(() => first.restore({ baseRevision: 1, revision: 1 }), {
    code: 'conflict',
    currentRevision: 2,
  })
  assert.throws(() => first.restore({ baseRevision: 2, revision: 99 }), { code: 'not_found' })
  assert.deepEqual(first.read(), v2)
  const restored = first.restore({ baseRevision: 2, revision: 1 })
  assert.equal(restored.revision, 3)
  assert.deepEqual(restored.workspace, v1.workspace)
  assert.equal(second.restore({ baseRevision: 3, revision: 3 }).revision, 4)
  assert.deepEqual(
    first.history().map((r) => r.revision),
    [4, 3, 2, 1]
  )
  assert.deepEqual(first.restore({ baseRevision: 4, revision: 2 }).workspace, v2.workspace)
})

test('a writer waits for the lock and checks its base revision after the competing commit', async (t) => {
  const { open, file } = setup(t)
  const store = open()
  const worker = new Worker(
    [
      "const {workerData,parentPort}=require('node:worker_threads')",
      "const db=new (require('node:sqlite').DatabaseSync)(workerData.file)",
      "db.exec('BEGIN IMMEDIATE')",
      "db.prepare('INSERT INTO revisions (revision,updated_at,workspace) VALUES (1,1,?)').run(workerData.data)",
      "parentPort.postMessage('locked')",
      'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,100)',
      "db.exec('COMMIT')",
      'db.close()',
    ].join('\n'),
    { eval: true, workerData: { file, data: JSON.stringify(example('winner')) } }
  )
  const done = once(worker, 'exit')
  try {
    await once(worker, 'message')
    assert.throws(() => store.save({ baseRevision: 0, workspace: example() }), {
      code: 'conflict',
      currentRevision: 1,
    })
    assert.deepEqual(store.read().workspace, example('winner'))
  } finally {
    assert.deepEqual(await done, [0])
  }
})

test('invalid input cannot change the head or persist session settings', (t) => {
  const { open } = setup(t)
  const store = open()
  const saved = store.save({ baseRevision: 0, workspace: example() })
  for (const baseRevision of [null, undefined, NaN, -1, 1.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => store.save({ baseRevision, workspace: example() }), { code: 'invalid' })
  }
  for (const revision of [null, 0, '1', -1, 2.5]) {
    assert.throws(() => store.restore({ revision, baseRevision: 1 }), { code: 'invalid' })
  }
  for (const change of [
    { niten: 2 },
    { profiles: [] },
    { profiles: [{ resourceType: 'Patient' }] },
    { samples: null },
    { samples: [] },
    { samples: { foo: 'x' } },
    { terminology: [null] },
    { terminology: {} },
    { txServer: 'https://example.org' },
  ]) {
    assert.throws(() => store.save({ baseRevision: 1, workspace: { ...example(), ...change } }), {
      code: 'invalid',
    })
  }
  assert.deepEqual(store.read(), saved)
  assert.equal(store.history().length, 1)
})

test('keeps 50 snapshots and rolls back pruning if insertion fails', (t) => {
  const { open, file } = setup(t)
  const store = open()
  for (let i = 0; i < 50; i++) store.save({ baseRevision: i, workspace: example(String(i)) })
  const before = store.history()
  const other = new DatabaseSync(file)
  try {
    other.exec(
      "CREATE TRIGGER fail BEFORE INSERT ON revisions BEGIN SELECT RAISE(ABORT, 'insert failed'); END"
    )
    assert.throws(() => store.save({ baseRevision: 50, workspace: example('abort') }), /insert failed/)
    assert.deepEqual(store.history(), before)
    other.exec('DROP TRIGGER fail')
  } finally {
    other.close()
  }
  assert.equal(store.save({ baseRevision: 50, workspace: example('last') }).revision, 51)
  assert.equal(store.history().length, 50)
  assert.equal(store.history().at(-1)?.revision, 2)
  assert.throws(() => store.restore({ baseRevision: 51, revision: 1 }), { code: 'not_found' })
  assert.deepEqual(store.restore({ baseRevision: 51, revision: 2 }).workspace, example('1'))
  assert.equal(store.history().at(-1)?.revision, 3)
})

test('byte budget evicts the oldest snapshots and rejects oversize writes', (t) => {
  const { open } = setup(t)
  const store = open()
  const max = 32 * 1024 * 1024
  const payload = 'x'.repeat(2 * 1024 * 1024)
  for (let i = 0; i < 16; i++) store.save({ baseRevision: i, workspace: example(i + payload) })
  const history = store.history()
  assert.equal(history.at(-1)?.revision, 2)
  assert.ok(history.reduce((sum, entry) => sum + entry.bytes, 0) <= max)
  assert.throws(() => store.save({ baseRevision: 16, workspace: example('x'.repeat(max)) }), {
    code: 'too_large',
  })
  assert.deepEqual(store.history(), history)
  assert.equal(store.read().revision, 16)
})

test('refuses foreign and newer databases without replacing them', (t) => {
  const { open, file } = setup(t)
  open().close()
  const db = new DatabaseSync(file)
  db.exec('PRAGMA user_version=42')
  db.close()
  assert.throws(open, { code: 'unsupported_schema' })
  const otherPath = file + '.other'
  const other = new DatabaseSync(otherPath)
  other.exec('CREATE TABLE something(data TEXT); INSERT INTO something VALUES (42)')
  other.close()
  const before = readFileSync(otherPath)
  assert.throws(() => openStore(otherPath), { code: 'unsupported_schema' })
  assert.deepEqual(readFileSync(otherPath), before)
})

test('rejects symlinks in the database or its sidecars', { skip: process.platform === 'win32' }, (t) => {
  const { dir } = setup(t)
  const other = join(dir, 'other')
  const link = join(dir, 'linked.sqlite')
  writeFileSync(other, 'untouched')
  symlinkSync(other, link)
  assert.throws(() => openStore(link), { code: 'unsafe_file' })
  const db = join(dir, 'sidecar.sqlite')
  symlinkSync(other, db + '-wal')
  assert.throws(() => openStore(db), { code: 'unsafe_file' })
  assert.equal(readFileSync(other, 'utf8'), 'untouched')
})

test('an update rolls pruning back when the old and new versions cannot coexist', (t) => {
  const store = setup(t).open()
  const large = 'x'.repeat(16 * 1024 * 1024)
  store.save({ baseRevision: 0, workspace: example(large) })
  assert.throws(
    () => store.save({ baseRevision: 1, workspace: example(large + '1'), requireRollback: true }),
    { code: 'too_large' }
  )
  assert.equal(store.read().revision, 1)
})

test('guide metadata, extra pins and terminology selection survive reopening and rollback', (t) => {
  const { open } = setup(t)
  const store = open()
  const guide = {
    packageId: 'org.example.demo',
    version: '1.0.0',
    title: 'Demo',
    canonical: 'https://example.org/fhir',
    packages: { 'org.example.other': '2.0.0' },
    terminology: [example().terminology[0].url],
  }
  const workspace = { ...example(), guide }
  store.save({ baseRevision: 0, workspace })
  assert.deepEqual(open().read().workspace.guide, guide)
  assert.throws(() =>
    store.save({ baseRevision: 1, workspace: { ...workspace, guide: { ...guide, version: 'latest' } } })
  )
  store.save({ baseRevision: 1, workspace: example() })
  assert.deepEqual(store.restore({ baseRevision: 2, revision: 1 }).workspace.guide, guide)
})

test('reading a historical revision is isolated, immutable and does not advance the head', (t) => {
  const store = setup(t).open()
  const a = store.save({ baseRevision: 0, workspace: example('Before') })
  const b = store.save({ baseRevision: 1, workspace: example('After') })
  const history = store.history()
  const copy = store.readRevision(1)
  copy.workspace.profiles[0].title = 'temporary'
  assert.deepEqual(store.readRevision(1), a)
  for (const invalid of [0, -1, 0.5, '1', null])
    assert.throws(() => store.readRevision(invalid), { code: 'invalid' })
  assert.throws(() => store.readRevision(3), { code: 'not_found' })
  assert.deepEqual(store.read(), b)
  assert.deepEqual(store.history(), history)
})

test('FSH originals survive revisions and restoration without becoming part of a profile', (t) => {
  const db = setup(t).open()
  const file = { name: 'source.fsh', text: '\uFEFF// Comment\r\nProfile: Demo\r\nParent: Patient\r\n' }
  const group = { canonical: 'https://example.org', urls: ['https://example.org/Demo'], files: [file] }
  const w = { ...example('Demo'), fshSources: [group] }
  db.save({ baseRevision: 0, workspace: w })
  db.save({ baseRevision: 1, workspace: example('Replaced') })
  assert.deepEqual(db.restore({ baseRevision: 2, revision: 1 }).workspace.fshSources, [group])
  file.name = '../secret.fsh'
  assert.throws(() => db.save({ baseRevision: 3, workspace: w }), { code: 'invalid' })
  assert.equal(db.read().revision, 3)
})
