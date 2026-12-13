import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { engineRequest, run } from '../cli/tools.mjs'
import { profile, setRule } from '../src/model.ts'

const cli = fileURLToPath(new URL('../cli/niten.mjs', import.meta.url))
const worker = new URL(
  '../engine/target/debug/niten-engine' + (process.platform === 'win32' ? '.exe' : ''),
  import.meta.url
)
const versions = ['4.0.1', '5.0.0', '6.0.0-ballot5']
const fields = ['reported[x]', 'reported', 'isRecordOfRequest']
function input(i: number) {
  const p = profile('RequestProfile', 'MedicationRequest', undefined, undefined, versions[i])
  p.baseDefinition += '|' + versions[i]
  return { workspace: { niten: 1, profiles: [p], samples: {} }, url: p.url }
}

test('CLI loads the matching catalogue for inspect, edit, diff, export and project checks', () => {
  assert.deepEqual(run('describe', {}).fhirVersions, versions)
  for (const i of [1, 2, 0]) {
    const args = input(i)
    const id = 'MedicationRequest.' + fields[i]
    const inspect = run('inspect', { ...args, id })
    assert.equal(inspect.fhirVersion, versions[i])
    assert.equal(inspect.effective.min, 0)
    assert.deepEqual(inspect.issues, [])
    assert.throws(() => run('inspect', { ...args, id: 'MedicationRequest.' + fields[(i + 1) % 3] }), {
      code: 'not_found',
    })
    const edit = { ...args, id, changes: { min: 1 } }
    const preview = run('edit', edit)
    assert.deepEqual(preview.issues, [])
    const { workspace } = run('edit', { ...edit, apply: true, expectedRevision: preview.revision })
    assert.equal(run('diff', { ...args, other: workspace }).changes[0].id, id)
    const updated = { ...args, workspace }
    const sd = run('export', { ...updated, format: 'sd' }).content
    assert.equal(sd.fhirVersion, versions[i])
    assert.equal(sd.differential.element[0].id, id)
    const fsh = run('export', { ...updated, format: 'fsh' }).content
    assert.ok(fsh.includes('Parent: MedicationRequest\n'))
    assert.ok(fsh.includes('* ' + fields[i] + ' 1..'))
    assert.equal(run('check-project', { workspace }).fhirVersion, versions[i])
    const request = engineRequest(workspace, args.url, [])
    assert.deepEqual(Object.keys(request).sort(), ['examples', 'profiles', 'terminology', 'url'])
    assert.equal(request.profiles[0].fhirVersion, versions[i])
  }
})

test('legacy profiles default to R4 without mutating the source and mixed or unknown releases fail', () => {
  const { workspace, url } = input(0)
  const p = workspace.profiles[0]
  delete p.fhirVersion
  assert.equal(run('list', { workspace }).fhirVersion, '4.0.1')
  assert.equal(engineRequest(workspace, url, []).profiles[0].fhirVersion, '4.0.1')
  assert.ok(!Object.hasOwn(p, 'fhirVersion'))
  const r5 = input(1).workspace
  assert.throws(() => run('diff', { workspace, url, other: r5 }), /same FHIR release/)
  workspace.profiles.push(profile('Another', 'Patient', undefined, undefined, '5.0.0'))
  assert.throws(() => run('inspect', { workspace, url }), /different FHIR releases/)
  assert.throws(() => engineRequest(workspace, url, []), /different FHIR releases/)
  workspace.profiles.pop()
  p.fhirVersion = '6.0.0'
  assert.throws(() => run('list', { workspace }), /Unsupported FHIR version/)
  p.fhirVersion = '5.0.0'
  assert.throws(() => run('list', { workspace }), /incompatible base/)
})

test('a single MCP process can switch releases without carrying catalogue state', () => {
  const order = [2, 0, 1, 2]
  const frames = [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { method: 'notifications/initialized' },
    ...order.map((i, index) => ({
      id: index + 2,
      method: 'tools/call',
      params: { name: 'niten_inspect', arguments: { ...input(i), id: 'MedicationRequest.' + fields[i] } },
    })),
  ]
    .map((frame) => JSON.stringify({ jsonrpc: '2.0', ...frame }))
    .join('\n')
  const proc = spawnSync(process.execPath, [cli, 'mcp'], {
    encoding: 'utf8',
    input: frames + '\n',
    timeout: 16000,
  })
  assert.equal(proc.status, 0, proc.stderr)
  const replies = proc.stdout
    .trim()
    .split('\n')
    .slice(1)
    .map((line) => JSON.parse(line))
  assert.deepEqual(
    replies.map((r) => JSON.parse(r.result.content[0].text).fhirVersion),
    order.map((i) => versions[i])
  )
  assert.ok(replies.every((r) => !r.result.isError))
})

test(
  'the worker validates release-specific Observation fields from the same CLI request shape',
  {
    skip: !existsSync(worker) && 'Build the Rust worker first.',
  },
  () => {
    const sample = { resourceType: 'Observation', status: 'final', code: { text: 'Synthetic observation' } }
    for (const [i, field, values] of [
      [0, 'issued', { issued: '2026-01-01T00:00:00Z' }],
      [
        1,
        'instantiates[x]',
        { instantiatesCanonical: 'https://example.org/fhir/ObservationDefinition/example' },
      ],
      [2, 'organizer', { organizer: true }],
    ] as const) {
      const p = profile('LabProfile', 'Observation', undefined, undefined, versions[i])
      setRule(p, 'Observation.' + field, { min: 1 })
      const workspace = { niten: 1, profiles: [p], samples: { [p.url]: [{ ...sample, ...values }, sample] } }
      const output = run('validate', { workspace, url: p.url })
      assert.equal(output.fhirVersion, versions[i])
      assert.deepEqual(output.baseValidity, [true, true])
      assert.deepEqual(
        output.results.map((r) => r.valid),
        [true, false]
      )
      assert.equal(output.results[1].errors[0].type, 'FS1011')
    }
  }
)
