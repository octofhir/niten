import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { profile, setRule, slice } from '../src/entities/profile/index.ts'
import { migration, packageImpact, ruleChanges } from '../src/entities/package/index.ts'

const core = JSON.parse(readFileSync(new URL('../src/entities/workspace/config/core.json', import.meta.url), 'utf8'))

test('package comparison detects reordered siblings in ordered slices and reslices', () => {
  for (const ordered of [true, false]) {
    const p = profile('Identifiers', 'Patient')
    const group = 'Patient.identifier'
    const add = (id: string, name: string) =>
      slice(p, id, name, 'value', 'system', 'open', 0, '*', undefined, [], ordered)
    const first = add(group, 'mrn')
    const last = add(group, 'local')
    const a = add(first, 'clinic')
    const b = add(first, 'hospital')
    const q = structuredClone(p)
    q.differential.element.reverse()
    assert.deepEqual(ruleChanges(p, q), ordered ? [
      { id: group, field: 'sliceOrder', before: [first, last], after: [last, first] },
      { id: first, field: 'sliceOrder', before: [a, b], after: [b, a] },
    ] : [])
  }
})

test('parent preview detects new conflicts in descendants, preserves pins and excludes unrelated profiles', () => {
  const base = profile('RegionalPatient', 'Patient')
  base.version = '2025'
  setRule(base, 'Patient.name', { min: 1 })
  const child = profile('LocalPatient', 'Patient', base.url + '|2025')
  const leaf = profile('ClinicPatient', 'Patient', child.url)
  setRule(leaf, 'Patient.name', { max: '1' })
  setRule(child, 'Patient.identifier', { min: 1 })
  const other = profile('OtherPatient', 'Patient')
  const pin = { name: 'example.ig', version: '1.0.0', core: false }
  const current = { profiles: [child, leaf, base, other], dependencies: { [base.url]: pin } }
  const original = structuredClone(current)
  const candidate = structuredClone(base)
  assert.equal(
    packageImpact(current, { profiles: [candidate], dependencies: current.dependencies }, core),
    undefined
  )
  candidate.version = '2026'
  setRule(candidate, 'Patient.name', { min: 2 })
  const result = packageImpact(
    current,
    { profiles: [candidate], dependencies: { [base.url]: { ...pin, version: '2.0.0' } } },
    core
  )!
  assert.deepEqual(
    result.affected.map((i) => [i.name, i.issues.length]),
    [
      ['LocalPatient', 0],
      ['ClinicPatient', 1],
    ]
  )
  assert.equal(result.affected[1].issues[0].id, 'Patient.name')
  assert.deepEqual(result.updates[0].changes, [{ id: 'Patient.name', field: 'min', before: 1, after: 2 }])
  assert.deepEqual(current, original)
})
test('compare additions and removals without treating object key order as a change', () => {
  const p = profile('A', 'Patient')
  setRule(p, 'Patient.gender', { binding: { strength: 'required', valueSet: 'https://example.org/vs' } })
  const q = structuredClone(p)
  setRule(q, 'Patient.gender', { binding: { valueSet: 'https://example.org/vs', strength: 'required' } })
  setRule(q, 'Patient.name', { min: 1 })
  setRule(p, 'Patient.active', { min: 1 })
  assert.deepEqual(
    ruleChanges(p, q).map((x) => x.id),
    ['Patient.active', 'Patient.name']
  )
})

test('migration retargets local children, expires snapshots and preserves samples and unrelated profiles', () => {
  const p = profile('Source', 'Patient')
  p.version = 'a'
  const local = profile('Local', 'Patient', p.url + '|a')
  const child = profile('Nested', 'Patient', local.url)
  const other = profile('Unrelated', 'Observation')
  for (const x of [local, child, other]) x.snapshot = { element: [] }
  const pin = { name: 'example.ig', version: '1.0.0', core: false }
  const current = {
    profiles: [local, p, other, child],
    dependencies: { [p.url]: pin },
    samples: { [local.url]: [{ resourceType: 'Patient' }] },
    terminology: [],
  }
  const updated = { ...p, version: 'b' }
  const proposed = {
    profiles: [updated],
    dependencies: { [p.url]: { ...pin, version: '2.0.0' } },
    terminology: [],
  }
  const next = migration(current, proposed, core)
  assert.equal(next.profiles[0].baseDefinition, p.url + '|b')
  assert.equal(next.profiles[0].snapshot, undefined)
  assert.equal(next.profiles.find((s) => s.url === child.url)?.snapshot, undefined)
  assert.deepEqual(
    next.profiles.find((s) => s.url === other.url),
    other
  )
  assert.deepEqual(next.samples, current.samples)
  assert.equal(local.baseDefinition, p.url + '|a')
  assert.ok(child.snapshot)
  assert.equal(next.dependencies?.[p.url].version, '2.0.0')
  const conflicting = {
    ...current,
    terminology: [{ resourceType: 'ValueSet', url: 'http://example.org/vs' }],
  }
  assert.throws(
    () =>
      migration(
        conflicting,
        { ...proposed, terminology: [{ ...conflicting.terminology[0], version: '2' }] },
        core
      ),
    /Conflicting terminology/
  )
})
