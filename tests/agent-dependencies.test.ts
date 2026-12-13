import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import { engineRequest, run } from '../cli/tools.mjs'
import { HL7, profile, setRule } from '../src/model.ts'
import { projectFSH } from '../src/fsh.ts'

const worker = new URL(
  '../engine/target/debug/niten-engine' + (process.platform === 'win32' ? '.exe' : ''),
  import.meta.url
)
const integration = { skip: !existsSync(worker) && 'Build the Rust worker first.' }
function fixture() {
  const external = profile('BasePatient', 'Patient')
  external.name = 'package-patient'
  external.version = '1.0'
  setRule(external, 'Patient.name', { min: 1 })
  const local = profile('LocalPatient', 'Patient', external.url + '|1.0')
  const builtIn = profile('VitalSigns', 'Observation', undefined, HL7 + 'vitalsigns')
  builtIn.name = 'observation-vitalsigns'
  setRule(builtIn, 'Observation.subject', { min: 1 })
  const workspace = {
    niten: 1,
    profiles: [local, external, builtIn],
    dependencies: {
      [external.url]: { name: 'example.ig', version: '1.0.2', core: false },
      [builtIn.url]: { name: 'hl7.fhir.r4.core', version: '4.0.1', core: true },
    },
    samples: { [local.url]: [{ resourceType: 'Patient', name: [{ family: 'Synthetic' }] }] },
  }
  return { workspace, local, external, builtIn }
}

test('package constraints participate in inheritance and remain read-only through preview and apply', () => {
  const { workspace, external, local, builtIn } = fixture()
  const saved = structuredClone(workspace)
  const list = run('list', { workspace })
  assert.deepEqual(list.profiles[1].dependency, workspace.dependencies[external.url])
  assert.equal(list.profiles[2].readOnly, true)
  const target = { workspace, url: local.url, id: 'Patient.name' }
  const view = run('inspect', target)
  assert.equal(view.inherited.min, 1)
  assert.deepEqual(view.lineage, [external.url, local.url])
  assert.ok(run('edit', { ...target, changes: { min: 0 } }).issues.length)
  const result = run('edit', {
    ...target,
    changes: { mustSupport: true },
    apply: true,
    expectedRevision: list.revision,
  })
  assert.deepEqual(result.workspace.dependencies, workspace.dependencies)
  assert.deepEqual(result.workspace.profiles.slice(1), [external, builtIn])
  for (const dep of [external, builtIn]) {
    const args = { workspace, url: dep.url, id: dep.type }
    assert.equal(run('inspect', args).readOnly, true)
    for (const apply of [false, true])
      assert.throws(
        () =>
          run('edit', { ...args, changes: { short: 'Override' }, apply, expectedRevision: list.revision }),
        { code: 'read_only' }
      )
  }
  const payload = engineRequest(workspace, local.url, [])
  assert.deepEqual(
    payload.profiles.map((p) => p.url),
    [local.url, external.url]
  )
  assert.ok(!Object.hasOwn(payload, 'dependencies'))
  assert.deepEqual(workspace, saved)
})

test('project FSH emits the local profile once and references its external parent by canonical', () => {
  const { workspace, external, local } = fixture()
  const fsh = projectFSH(workspace.profiles, workspace.dependencies)
  assert.equal(fsh.match(/^Profile:/gm)?.length, 1)
  assert.ok(fsh.includes('Parent: ' + external.url + '\n'))
  assert.ok(fsh.includes('* ^baseDefinition = "' + local.baseDefinition + '"'))
  assert.equal(run('export', { workspace, url: local.url, format: 'fsh' }).content, fsh)
})

test('dependency metadata cannot loosen workspace checks on local profiles', () => {
  const { workspace, local, external } = fixture()
  const list = (workspace) => run('list', { workspace })
  assert.throws(
    () => list({ ...workspace, profiles: [external, local, workspace.profiles[2]] }),
    /local profile first/
  )
  assert.throws(() => list({ ...workspace, profiles: [local, external] }), /Invalid package dependencies/)
  assert.throws(() => list({ ...workspace, dependencies: [] }), /Invalid package dependencies/)
  for (const dep of [
    null,
    {},
    { name: 'ig', version: '1', core: 'false' },
    { name: 'ig', version: '', core: false },
  ]) {
    assert.throws(
      () => list({ ...workspace, dependencies: { ...workspace.dependencies, [external.url]: dep } }),
      /Invalid package dependencies/
    )
  }
  local.name = 'lower-case'
  assert.throws(() => list(workspace), { code: 'invalid_input' })
})

test(
  'unsampled packages leave the local result intact and explicit package examples are checked',
  integration,
  () => {
    const { workspace, external, builtIn } = fixture()
    const result = run('check-project', { workspace })
    assert.equal(result.ok, true)
    assert.deepEqual(
      result.profiles.map((p) => p.status),
      ['passed', 'dependency', 'dependency']
    )
    assert.equal(result.totals.unchecked, 0)
    workspace.samples[external.url] = [{ resourceType: 'Patient' }]
    workspace.samples[builtIn.url] = [
      { resourceType: 'Observation', status: 'final', code: { text: 'Synthetic' } },
    ]
    const checked = run('check-project', { workspace })
    assert.equal(checked.ok, false)
    assert.deepEqual(
      checked.profiles.map((p) => p.status),
      ['passed', 'errors', 'errors']
    )
    assert.equal(checked.totals.failed, 2)
  }
)
