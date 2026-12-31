import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { profile, setRule, starter } from '../src/model.ts'
import { engineRequest, run } from '../cli/tools.mjs'

const cli = fileURLToPath(new URL('../cli/niten.mjs', import.meta.url))
const engine = new URL(
  '../engine/target/debug/niten-engine' + (process.platform === 'win32' ? '.exe' : ''),
  import.meta.url
)
function request(command: string, input: unknown = {}, status = 0) {
  const result = spawnSync(process.execPath, [cli, command], {
    input: JSON.stringify(input, null, 2),
    encoding: 'utf8',
    timeout: 16000,
  })
  assert.equal(result.status, status, result.stderr || result.stdout.slice(0, 300))
  return JSON.parse(result.stdout)
}

function fixture() {
  const p = profile('ContactPatient', 'Patient')
  setRule(p, 'Patient.name', { min: 1, mustSupport: true })
  const child = profile('LocalPatient', 'Patient', p.url)
  child.snapshot = { element: [] }
  const samples = {
    [child.url]: [{ resourceType: 'Patient', name: [{ family: 'Synthetic' }] }, { resourceType: 'Patient' }],
  }
  const workspace = { niten: 1, profiles: [p, child], samples, terminology: [] }
  return { workspace, url: child.url }
}

test('CLI previews without leaking examples, returns a checked copy and diffs it', () => {
  const src = fixture()
  const args = { ...src, id: 'Patient.name.family', changes: { min: 1, mustSupport: true } }
  const list = request('list', { workspace: src.workspace })
  assert.equal(list.profiles[1].samples, 2)
  assert.doesNotMatch(JSON.stringify(list), /Synthetic/)
  const preview = request('edit', args)
  assert.equal(preview.revision, list.revision)
  assert.equal(preview.applied, false)
  assert.equal(preview.workspace, undefined)
  assert.equal(preview.before, null)
  assert.deepEqual(preview.droppedSnapshots, [src.url])
  assert.equal(preview.after.min, 1)
  const apply = { ...args, apply: true, expectedRevision: preview.revision }
  const copy = request('edit', apply)
  assert.equal(copy.applied, true)
  assert.equal(copy.nextRevision, preview.nextRevision)
  assert.equal(copy.workspace.profiles[1].snapshot, undefined)
  assert.deepEqual(copy.workspace.samples, src.workspace.samples)
  assert.deepEqual(copy.workspace.profiles[0], src.workspace.profiles[0])
  const changed = request('diff', { ...src, other: copy.workspace })
  assert.deepEqual(changed.changes, [{ id: args.id, before: null, after: preview.after }])
  assert.equal(changed.otherRevision, preview.nextRevision)
  assert.equal(request('edit', { ...apply, workspace: copy.workspace }, 1).error.code, 'revision_conflict')
  // The hash covers parent changes as well as the selected profile.
  setRule(src.workspace.profiles[0], 'Patient.active', { mustSupport: true })
  assert.equal(request('edit', apply, 1).error.code, 'revision_conflict')
})

test('CLI rejects unknown paths, unsupported changes and invalid inherited cardinalities', () => {
  const args = { ...fixture(), id: 'Patient.name', changes: { min: 0 } }
  const preview = request('edit', args)
  assert.match(preview.issues[0].message, /inherited cardinality/)
  assert.equal(request('edit', { ...args, apply: true }, 1).error.code, 'invalid_input')
  assert.equal(
    request('edit', { ...args, apply: true, expectedRevision: preview.revision }, 1).error.code,
    'invalid_edit'
  )
  assert.equal(request('edit', { ...args, id: 'Patient.notAField' }, 1).error.code, 'not_found')
  for (const changes of [{ id: 'Patient.gender' }, { max: 1 }, { min: false }, { mustSupport: 'true' }]) {
    assert.equal(request('edit', { ...args, changes }, 1).error.code, 'invalid_input')
  }
})

test('CLI exports ordered SD and FSH using the editor rules', () => {
  const profiles = starter()
  const src = { workspace: { niten: 1, profiles, samples: {} }, url: profiles[0].url }
  const sd = request('export', { ...src, format: 'sd' }).content
  assert.equal(sd.resourceType, 'StructureDefinition')
  assert.equal(sd.url, src.url)
  const fsh = request('export', { ...src, format: 'fsh' }).content
  assert.match(fsh, /^Profile: CorePatient$/m)
  assert.match(fsh, /^\* name 1\.\. MS$/m)
  const changes = request('diff', src).changes
  assert.deepEqual(changes.find((x) => x.id === 'Patient.name').fields[0], {
    field: 'min',
    inherited: 0,
    local: 1,
  })
})

test(
  'CLI validates with the actual Rust engine and exports the same FHIRSchema',
  {
    skip: !existsSync(engine) && 'Build engine/target/debug/niten-engine to run this integration test.',
  },
  () => {
    const src = fixture()
    setRule(src.workspace.profiles[1], 'Patient.birthDate', { min: 1 })
    const result = request('validate', src)
    assert.deepEqual(result.baseValidity, [true, false])
    assert.deepEqual(
      result.results.map((x) => x.valid),
      [false, false]
    )
    assert.match(result.results[0].errors[0].message, /birthDate/)
    const sample = { ...src.workspace.samples[src.url][0], birthDate: '2000-02-29' }
    assert.equal(request('validate', { ...src, examples: [sample] }).results[0].valid, true)
    assert.deepEqual(request('export', { ...src, format: 'fhirschema' }).content, result.schema)
  }
)

test('engine payload forwards local terminology and ignores browser server settings', () => {
  const { workspace, url } = fixture()
  const terminology = [{ resourceType: 'ValueSet', url: 'https://example.org/vs', status: 'draft' }]
  const payload = engineRequest({ ...workspace, terminology, txServer: 'https://example.invalid' }, url, [])
  assert.deepEqual(payload, { profiles: workspace.profiles, url, examples: [], terminology })
  assert.throws(() => run('validate', { workspace, url, txServer: 'https://example.invalid' }), /arguments/)
})

test('a parent edit invalidates descendant snapshots and a no-op preserves them', () => {
  const { workspace } = fixture()
  const url = workspace.profiles[0].url
  const args = { workspace, url, id: 'Patient.name', changes: { min: null } }
  const preview = run('edit', args)
  assert.deepEqual(preview.droppedSnapshots, [workspace.profiles[1].url])
  const revision = preview.revision
  const applied = run('edit', { ...args, apply: true, expectedRevision: revision })
  assert.deepEqual(applied.after, { id: args.id, path: args.id, mustSupport: true })
  assert.ok(workspace.profiles[1].snapshot)
  const noop = run('edit', { ...args, changes: { min: 1 }, apply: true, expectedRevision: revision })
  assert.equal(noop.nextRevision, revision)
  assert.deepEqual(noop.workspace, workspace)
})

test(
  'MCP negotiates over live stdio, recovers from errors and guards edits',
  { timeout: 10000 },
  async (t) => {
    const server = spawn(process.execPath, [cli, 'mcp'])
    t.after(() => {
      server.kill()
    })
    const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]()
    const write = (data) => server.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n')
    const read = async () => JSON.parse((await lines.next()).value)
    let seq = 0
    async function call(method, params = {}) {
      const id = ++seq
      write({ id, method, params })
      const reply = await read()
      assert.equal(reply.jsonrpc, '2.0')
      assert.equal(reply.id, id)
      return reply
    }
    assert.equal((await call('tools/list')).error.code, -32002)
    const init = await call('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    })
    assert.equal(init.result.protocolVersion, '2025-06-18')
    write({ method: 'notifications/initialized' })
    const list = await call('tools/list')
    assert.equal(list.result.tools.length, 12)
    assert.ok(list.result.tools.some((t) => t.name === 'niten_compare'))
    assert.ok(list.result.tools.some((t) => t.name === 'niten_expand'))
    assert.ok(
      list.result.tools.every(
        (t) => t.annotations.readOnlyHint && t.inputSchema.additionalProperties === false
      )
    )
    server.stdin.write('{bad\n')
    assert.equal((await read()).error.code, -32700)
    assert.equal((await call('tools/call', { name: 'read_file' })).error.code, -32602)
    async function tool(name, args, error = false) {
      const { result } = await call('tools/call', { name: 'niten_' + name, arguments: args })
      assert.equal(result.isError, error)
      return JSON.parse(result.content[0].text)
    }
    const src = fixture()
    assert.equal((await tool('inspect', { ...src, file: '/not-readable' }, true)).error.code, 'invalid_input')
    const inspect = await tool('inspect', { ...src, id: 'Patient.name' })
    assert.equal(inspect.inherited.min, 1)
    assert.ok(inspect.children.includes('Patient.name.family'))
    const args = { ...src, id: 'Patient.birthDate', changes: { min: 1 } }
    const preview = await tool('edit', args)
    const applied = await tool('edit', { ...args, apply: true, expectedRevision: preview.revision })
    assert.equal(applied.workspace.profiles[1].differential.element[0].min, 1)
    const report = await tool('compare', { ...src, other: applied.workspace })
    assert.equal(report.impact.counts.regression, 1)
    assert.equal(report.semantic.changes[0].rule, 'min-increased')
    assert.equal((await tool('inspect', { ...src, id: args.id })).local, null)
    const done = once(server, 'close')
    server.stdin.end()
    assert.equal((await done)[0], 0)
  }
)
