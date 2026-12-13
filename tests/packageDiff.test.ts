import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { profile, setRule } from '../src/model.ts'
import { packageImpact, ruleChanges } from '../src/packageDiff.ts'

const core = JSON.parse(readFileSync(new URL('../src/core.json', import.meta.url), 'utf8'))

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
