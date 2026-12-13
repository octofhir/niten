import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { run } from '../cli/tools.mjs'
import { profile, setRule } from '../src/model.ts'

const cli = fileURLToPath(new URL('../cli/niten.mjs', import.meta.url))
const worker = new URL(
  '../engine/target/debug/niten-engine' + (process.platform === 'win32' ? '.exe' : ''),
  import.meta.url
)
const integration = { skip: !existsSync(worker) && 'Build the Rust worker first.' }
function fixture() {
  const profiles = ['One', 'Two', 'Three', 'Four', 'Five'].map((name) => profile(name, 'Patient'))
  setRule(profiles[1], 'Patient.birthDate', { min: 1 })
  setRule(profiles[2], 'Patient.gender', {
    binding: { strength: 'required', valueSet: 'https://example.org/ValueSet/missing' },
  })
  setRule(profiles[3], 'Patient', {
    constraint: [
      { key: 'w-1', severity: 'warning', human: 'Sensitive warning', expression: 'birthDate.exists()' },
    ],
  })
  const example = { resourceType: 'Patient', name: [{ family: 'PrivateSample' }] }
  return {
    niten: 1,
    profiles,
    samples: {
      [profiles[0].url]: [example],
      [profiles[1].url]: [
        { ...example, birthDate: '2000-01-01' },
        { ...example, birthDate: 'PrivateValue' },
      ],
      [profiles[2].url]: [{ ...example, gender: 'male' }],
      [profiles[3].url]: [example],
    },
  }
}

function invoke(command, input, code) {
  const proc = spawnSync(process.execPath, [cli, command], { input, encoding: 'utf8', timeout: 35000 })
  assert.equal(proc.status, code, proc.stderr || proc.stdout.slice(0, 250))
  return proc.stdout
}

test(
  'project CLI checks each profile and omits schemas, examples and identifying diagnostics',
  integration,
  () => {
    const workspace = fixture()
    const raw = invoke('check-project', JSON.stringify({ workspace }), 2)
    assert.doesNotMatch(
      raw,
      /PrivateSample|PrivateValue|Sensitive warning|birthDate|schema|valueSet|samples|baseValidity/
    )
    const result = JSON.parse(raw)
    assert.equal(result.revision, run('list', { workspace }).revision)
    assert.equal(result.ok, false)
    assert.equal(result.status, 'errors')
    assert.deepEqual(
      result.profiles.map((p) => p.status),
      ['passed', 'errors', 'incomplete', 'warnings', 'unchecked']
    )
    assert.deepEqual(
      result.profiles[1].results.map((r) => [r.index, r.status]),
      [
        [0, 'passed'],
        [1, 'errors'],
      ]
    )
    assert.equal(result.profiles[2].results[0].incomplete, true)
    assert.deepEqual(result.totals, {
      profiles: 5,
      examples: 5,
      passed: 3,
      failed: 1,
      incomplete: 1,
      unchecked: 1,
      errors: 1,
      warnings: 2,
      issues: 0,
    })
  }
)

test('complete checks accept warnings and incomplete terminology blocks acceptance', integration, () => {
  const { profiles, samples } = fixture()
  for (const [index, status, exit] of [
    [3, 'warnings', 0],
    [2, 'incomplete', 2],
  ]) {
    const p = profiles[index]
    const workspace = { niten: 1, profiles: [p], samples: { [p.url]: samples[p.url] } }
    const result = JSON.parse(invoke('check-project', JSON.stringify({ workspace }), exit))
    assert.equal(result.ok, exit === 0)
    assert.equal(result.status, status)
  }
})

test('MCP reports missing examples separately from tool errors and still checks profile rules', () => {
  const p = profile('Unchecked', 'Patient')
  const workspace = { niten: 1, profiles: [p], samples: {} }
  const frames = [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/call', params: { name: 'niten_check-project', arguments: { workspace } } },
  ]
    .map((frame) => JSON.stringify({ jsonrpc: '2.0', ...frame }))
    .join('\n')
  const reply = JSON.parse(
    invoke('mcp', frames + '\n', 0)
      .trim()
      .split('\n')
      .at(-1)!
  )
  assert.equal(reply.result.isError, false)
  const result = JSON.parse(reply.result.content[0].text)
  assert.equal(result.status, 'unchecked')
  assert.equal(result.ok, false)
  assert.equal(result.totals.unchecked, 1)
  setRule(p, 'Patient.gender', { max: '*' })
  const report = run('check-project', { workspace })
  assert.equal(report.status, 'errors')
  assert.equal(report.totals.issues, 1)
  assert.equal(report.totals.unchecked, 1)
})

test('project limits reject oversized requests, unassigned examples and unsupported arguments', () => {
  const { projectLimits } = run('describe', {})
  const many = Array.from({ length: projectLimits.profiles + 1 }, (_, i) => profile('Demo' + i, 'Patient'))
  const check = (profiles, samples) => run('check-project', { workspace: { niten: 1, profiles, samples } })
  assert.throws(() => check(many, {}), { code: 'project_limit' })
  const profiles = many.slice(0, Math.floor(projectLimits.examples / 50) + 1)
  assert.throws(() => check(profiles, Object.fromEntries(profiles.map((p) => [p.url, Array(50).fill({})]))), {
    code: 'project_limit',
  })
  assert.throws(() => check(profiles, { missing: [{}] }), /missing profile/)
  assert.throws(() => run('check-project', { workspace: fixture(), txServer: 'https://example.invalid' }), {
    code: 'invalid_input',
  })
})

test('an exhausted project budget aborts before running the next worker', (t) => {
  let calls = 0
  t.mock.method(performance, 'now', () => (calls++ === 0 ? 0 : 100000))
  assert.throws(() => run('check-project', { workspace: fixture() }), { code: 'project_timeout' })
})
