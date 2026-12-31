import assert from 'node:assert/strict'
import { test } from 'node:test'
import { toFSH } from '../src/entities/fsh/index.ts'
import { HL7 } from '../src/shared/fhir/index.ts'
import { profile, rule, setRule, slice, starter } from '../src/entities/profile/index.ts'
import importFSH from './reference/import-fsh.cjs'

function sample() {
  const [patient, observation, alias] = starter()
  const mrn = slice(patient, 'Patient.identifier', 'mrn', 'value', 'system', 'open', 1, '1')
  setRule(patient, mrn + '.system', { fixedUri: 'https://example.org/mrn' })
  slice(patient, 'Patient.extension', 'alias', 'value', 'url', 'open', 0, '1', alias)
  setRule(patient, 'Patient', {
    short: 'Core patient',
    constraint: [{ key: 'p-1', severity: 'warning', human: 'Need a name', expression: 'name.exists()' }],
  })
  setRule(patient, 'Patient.maritalStatus', {
    patternCodeableConcept: {
      coding: [{ system: 'https://example.org/marital', code: 'S', display: 'Single' }],
    },
  })
  setRule(patient, 'Patient.gender', {
    fixedCode: 'female',
    binding: { strength: 'required', valueSet: 'http://hl7.org/fhir/ValueSet/administrative-gender' },
  })
  const child = profile('ChildPatient', 'Patient', patient.url)
  setRule(child, mrn, { mustSupport: true })
  return [patient, observation, alias, child]
}

test('resolves project parents by canonical, never duplicates inherited slice declarations', () => {
  const profiles = sample()
  const child = toFSH(profiles[3], profiles)
  assert.match(child, /^Profile: ChildPatient\nParent: CorePatient\nId: child-patient/m)
  assert.match(child, /^\* identifier\[mrn\] MS$/m)
  assert.doesNotMatch(child, /contains/)
  assert.match(toFSH(profiles[0], profiles), /^Parent: Patient$/m)
  assert.match(
    toFSH(profiles[3], []),
    /^Parent: https:\/\/example.org\/fhir\/StructureDefinition\/core-patient$/m
  )
})

test('keeps one-sided cardinalities, MS, root rules and escaped string values', () => {
  const p = profile('Demo', 'Patient')
  setRule(p, 'Patient', { short: 'A "name"', definition: 'Line 1\nLine 2' })
  setRule(p, 'Patient.name', { min: 1, mustSupport: true })
  setRule(p, 'Patient.photo', { max: '0' })
  setRule(p, 'Patient.birthDate', { mustSupport: false })
  const text = toFSH(p, [p])
  for (const line of [
    '* . ^short = "A \\"name\\""',
    '* . ^definition = "Line 1\\nLine 2"',
    '* name 1.. MS',
    '* photo ..0',
    '* birthDate ^mustSupport = false',
  ]) {
    assert.ok(text.split('\n').includes(line), line)
  }
})

test('orders discriminators, contains and slice children without mutating input', () => {
  const profiles = sample()
  const p = profiles[0]
  rule(p, 'Patient.identifier')!.slicing.discriminator.push({ type: 'value', path: 'use' })
  p.differential.element.reverse()
  const saved = structuredClone(p)
  const text = toFSH(p, profiles)
  const expected = [
    '* identifier ^slicing.discriminator[0].path = "system"',
    '* identifier ^slicing.discriminator[1].type = #value',
    '* identifier ^slicing.discriminator[1].path = "use"',
    '* identifier ^slicing.ordered = false',
    '* identifier ^slicing.rules = #open',
    '* identifier contains mrn 1..1',
    '* identifier[mrn].system = "https://example.org/mrn" (exactly)',
  ]
  let at = -1
  for (const part of expected) {
    assert.ok(text.indexOf(part) > at, part)
    at = text.indexOf(part)
  }
  assert.deepEqual(p, saved)
})

test('emits extension context, URL and value constraints, and named uses', () => {
  const profiles = sample()
  const text = toFSH(profiles[2], profiles)
  assert.match(text, /^Extension: PatientAlias\nParent: Extension/m)
  assert.match(text, /^Context: Patient$/m)
  assert.ok(text.includes('* url = "' + profiles[2].url + '" (exactly)'))
  assert.ok(text.includes('* extension ..0'))
  assert.ok(text.includes('* value[x] only string'))
  assert.ok(toFSH(profiles[0], profiles).includes('* extension contains PatientAlias named alias 0..1'))
})

test('handles type unions, profile and Reference targetProfile separately', () => {
  const profiles = sample()
  const [p, o] = profiles
  setRule(o, 'Observation.subject', { type: [{ code: 'Reference', targetProfile: [p.url, HL7 + 'Group'] }] })
  setRule(o, 'Observation.value[x]', {
    type: [{ code: 'Quantity', profile: [HL7 + 'SimpleQuantity'] }, { code: 'string' }],
  })
  const text = toFSH(o, profiles)
  assert.ok(text.includes('* subject only Reference(CorePatient or Group)'))
  assert.ok(text.includes('* value[x] only SimpleQuantity or string'))
})

test('distinguishes fixed and pattern values, emits binding and invariant', () => {
  const profiles = sample()
  setRule(profiles[0], 'Patient.active', { patternBoolean: false })
  const text = toFSH(profiles[0], profiles)
  assert.ok(text.includes('* gender from http://hl7.org/fhir/ValueSet/administrative-gender (required)'))
  assert.ok(text.includes('* gender = #female (exactly)'))
  assert.ok(text.includes('* active = false\n'))
  assert.ok(text.includes('* maritalStatus ^patternCodeableConcept.coding[0].code = #S'))
  assert.ok(text.includes('* obeys p-1'))
  assert.ok(
    text.includes(
      'Invariant: p-1\nDescription: "Need a name"\nSeverity: #warning\nExpression: "name.exists()"'
    )
  )
})

test('unsupported values stay visible in comments without introducing active rules', () => {
  const p = profile('Demo', 'Patient')
  setRule(p, 'Patient.name', {
    alias: ['ignored\n* photo ..0'],
    fixedHumanName: { family: 'Doe' },
    type: [{ code: 'HumanName', aggregation: ['contained'] }],
  })
  const text = toFSH(p, [p])
  assert.ok(text.includes('// Unsupported Patient.name.alias = ["ignored\\n* photo ..0"]'))
  assert.ok(text.includes('// Unsupported Patient.name.fixedHumanName = {"family":"Doe"}'))
  assert.ok(text.includes('// Unsupported Patient.name.type.aggregation = ["contained"]'))
  assert.doesNotMatch(text, /^\* photo/m)
})

test('rejects missing source before loading the optional compiler', async () => {
  await assert.rejects(importFSH(' '), /non-empty FSH/)
})

// Run with NITEN_SUSHI_TEST=1 when SUSHI and the R4 core package are present locally.
test(
  'local SUSHI compiles the project and reports errors without partial output',
  {
    skip: process.env.NITEN_SUSHI_TEST !== '1',
  },
  async () => {
    const profiles = sample()
    const text = profiles.map((p) => toFSH(p, profiles)).join('\n')
    const out = await importFSH(text)
    assert.deepEqual(out.map((p) => p.url).sort(), profiles.map((p) => p.url).sort())
    const [patient, obs, alias, child] = profiles.map((input) => out.find((p) => p.url === input.url))
    assert.equal(child.baseDefinition, patient.url)
    assert.equal(rule(child, 'Patient.identifier:mrn')?.mustSupport, true)
    assert.equal(rule(patient, 'Patient.identifier:mrn.system')?.fixedUri, 'https://example.org/mrn')
    assert.equal(rule(patient, 'Patient')?.constraint[0].expression, 'name.exists()')
    assert.equal(rule(patient, 'Patient.maritalStatus')?.patternCodeableConcept.coding[0].code, 'S')
    assert.equal(rule(patient, 'Patient.gender')?.fixedCode, 'female')
    assert.equal(rule(patient, 'Patient.gender')?.binding.strength, 'required')
    assert.equal(rule(patient, 'Patient.extension:alias')?.type[0].profile[0], alias.url)
    assert.equal(rule(obs, 'Observation.subject')?.type[0].targetProfile[0], patient.url)
    assert.equal(rule(alias, 'Extension.value[x]')?.type[0].code, 'string')
    await assert.rejects(
      importFSH('Profile: Invalid\nParent: Patient\n* notAField 1..1'),
      /Line 3:.*notAField/
    )
  }
)
