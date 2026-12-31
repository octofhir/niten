import { test } from 'node:test'
import assert from 'node:assert/strict'
import { run } from './native.ts'
import { starter, profile, setRule, slice, expireSnapshots } from '../src/entities/profile/index.ts'
import { type SD } from '../src/shared/fhir/index.ts'

function generate(p: SD, profiles: SD[]) {
  return run('export', { workspace: { niten: 1, profiles, samples: {} }, url: p.url, format: 'snapshot' })
    .content
}
for (const version of ['4.0.1', '5.0.0', '6.0.0-ballot5']) {
  test('regenerate the full inherited snapshot offline for ' + version, () => {
    const profiles = starter(version)
    const parent = profiles[0]
    parent.version = '3'
    const p = profile('Local', 'Patient', parent.url + '|3', undefined, version)
    p.snapshot = { element: [{ id: 'obsolete' }] }
    setRule(p, 'Patient.name.family', { min: 1 })
    setRule(p, 'Patient', {
      constraint: [{ key: 'local-1', severity: 'error', human: 'Check name', expression: 'name.exists()' }],
    })
    profiles.push(p)
    p.snapshot = { element: [{ id: 'obsolete' }] }
    const before = structuredClone(profiles)
    const sd = generate(p, profiles)
    const rows = sd.snapshot.element
    const row = (id: string) => rows.find((e) => e.id === id)
    assert.ok(rows.length > 40)
    assert.equal(row('Patient.name').min, 1)
    assert.equal(row('Patient.name.family').min, 1)
    assert.equal(row('Patient.name.family').base.path, 'HumanName.family')
    assert.equal(row('Patient.id').base.path, 'Resource.id')
    assert.ok(row('Patient').constraint.some((c) => c.key === 'local-1'))
    assert.ok(row('Patient').constraint.length > 1)
    assert.equal(row('obsolete'), undefined)
    assert.deepEqual(profiles, before)
    for (const s of profiles.slice(0, 3)) assert.ok(generate(s, profiles).snapshot.element.length)
  })
}
test('snapshot keeps slice constraints and backbone children in order', () => {
  const p = profile('Lab', 'Observation')
  const id = slice(p, 'Observation.component', 'systolic', 'value', 'code', 'open', 1, '1')
  const elements = generate(p, [p]).snapshot.element
  const ids = elements.map((e) => e.id)
  assert.ok(ids.indexOf(id) > ids.indexOf('Observation.component.code'))
  assert.ok(ids.indexOf(id + '.code') > ids.indexOf(id))
  assert.equal(elements.find((e) => e.id === id).sliceName, 'systolic')
  assert.equal(elements.find((e) => e.id === id + '.code').base.path, 'Observation.component.code')
  assert.equal(ids.length, new Set(ids).size)
})
test('unavailable differential paths block snapshot generation', () => {
  const p = profile('Bad', 'Patient')
  setRule(p, 'Patient.missing', { min: 1 })
  assert.throws(() => generate(p, [p]), /missing/)
})

import { execFileSync } from 'node:child_process'
test(
  'pinned US Core typed choice expansion requires a matching installed chain',
  { skip: !process.env.NITEN_US_CORE },
  () => {
    const url = 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-pulse-oximetry'
    const base = JSON.parse(
      execFileSync('engine/target/debug/niten-packages', {
        input: JSON.stringify({
          action: 'resolve',
          name: 'hl7.fhir.us.core',
          version: '7.0.0',
          url,
          fhirVersion: '4.0.1',
        }),
        encoding: 'utf8',
      })
    )
    const p = profile('Local', 'Observation', url + '|7.0.0')
    setRule(p, 'Observation.subject', { mustSupport: true })
    const args = {
      format: 'snapshot',
      workspace: { niten: 1, profiles: [p, ...base.profiles], dependencies: base.dependencies, samples: {} },
      url: p.url,
    }
    const sd = run('export', args).content
    assert.ok(sd.snapshot.element.some((e) => e.id === 'Observation.value[x]:valueQuantity.system'))
    assert.ok(sd.snapshot.element.some((e) => e.id === 'Observation.component:FlowRate.value[x].system'))
    base.profiles[0].title = 'changed'
    assert.throws(() => run('export', args), /differs from the pinned/)
  }
)

test('an invalid local ancestor blocks the child snapshot even if the element is untouched', () => {
  const parent = profile('Parent', 'Patient')
  const child = profile('Child', 'Patient', parent.url)
  const leaf = profile('Leaf', 'Patient', child.url)
  setRule(parent, 'Patient.birthDate', { min: 1, max: '0' })
  assert.throws(() => generate(leaf, [leaf, child, parent]), /Patient.birthDate in Parent.*Invalid cardinality/)
})

test('in-place edits expire only affected local snapshots, preserving the previous revision', () => {
  const parent = profile('Parent', 'Patient')
  parent.version = '1'
  setRule(parent, 'Patient.name', { min: 0 })
  const child = profile('Child', 'Patient', parent.url + '|1')
  const leaf = profile('Leaf', 'Patient', child.url)
  const other = profile('Other', 'Patient')
  const pinned = profile('Pinned', 'Patient', parent.url)
  const original = [parent, child, leaf, other, pinned]
  for (const p of original) p.snapshot = { element: [{ id: 'Patient.name', min: 0 }] }
  const before = structuredClone(original)
  for (const action of ['edit', 'version', 'noop']) {
    const next = structuredClone(original)
    if (action === 'version') next[0].version = '2'
    else setRule(next[0], 'Patient.name', { min: action === 'edit' ? 1 : 0 })
    expireSnapshots(parent, next[0], next, { [pinned.url]: { name: 'example.ig' } })
    if (action === 'noop') assert.deepEqual(next, before)
    else {
      assert.ok(next.slice(0, 3).every(p => !p.snapshot))
      assert.deepEqual(next.slice(3), before.slice(3))
    }
    if (action === 'edit')
      assert.equal(generate(next[2], next).snapshot.element.find(e => e.id === 'Patient.name').min, 1)
    assert.deepEqual(original, before)
  }
})
