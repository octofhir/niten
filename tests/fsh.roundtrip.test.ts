import assert from 'node:assert/strict'
import { test } from 'node:test'
import importFSH from './reference/import-fsh.cjs'
import { model, problems, ordered, entries, rule, setRule, profile } from '../src/entities/profile/index.ts'
import { projectFSH } from '../src/entities/fsh/index.ts'
import core from '../src/entities/workspace/config/core.json' with { type: 'json' }

const sushi = { skip: process.env.NITEN_SUSHI_TEST !== '1' }
test('FSH → SD → edits → FSH preserves each rule across a project', sushi, async () => {
  const fsh = `
Invariant: scoped-1
Description: "A value is required"
Severity: #warning
Expression: "value.exists()"
Extension: TestAlias
Id: test-alias
Context: Patient, Practitioner
* extension 0..0
* value[x] only string
* value[x] 1..1

Profile: BasePatient
Parent: Patient
Id: basepatient
* identifier ^slicing.discriminator.type = #value
* identifier ^slicing.discriminator.path = "system"
* identifier ^slicing.rules = #open
* identifier contains mrn 1..* and local 0..1
* identifier[mrn] ^slicing.discriminator.type = #value
* identifier[mrn] ^slicing.discriminator.path = "use"
* identifier[mrn] ^slicing.rules = #open
* identifier[mrn] contains official 0..1
* identifier[mrn][official].use = #official (exactly)
* identifier[mrn].system = "https://example.org/mrn" (exactly)
* identifier[mrn].value 1..1
* identifier[mrn] obeys scoped-1
* identifier[local].system = "https://example.org/local" (exactly)
* extension contains TestAlias named alias 0..1 MS
* gender from http://hl7.org/fhir/ValueSet/administrative-gender (required)

Profile: ChildPatient
Parent: BasePatient
Id: childpatient
* identifier[mrn] MS
* identifier[mrn].value ^short = "MRN"
* extension[alias].valueString 1..1 MS
* identifier[mrn][official].value ^short = "Official"
* identifier[local] obeys scoped-1

Profile: Panel
Parent: Observation
Id: panel
* component ^slicing.discriminator.type = #value
* component ^slicing.discriminator.path = "code"
* component ^slicing.rules = #open
* component contains systolic 1..1 and diastolic 0..1
* component[systolic].code = http://loinc.org#8480-6
* component[systolic].value[x] only Quantity
* component[systolic].valueQuantity.unit 1..1
* component[diastolic].code = http://loinc.org#8462-4
* value[x] only Quantity or CodeableConcept
* valueQuantity.unit 1..1
* valueCodeableConcept from http://hl7.org/fhir/ValueSet/observation-codes (required)
`
  const ps = await importFSH(fsh)
  const p = ps.find((p) => p.name === 'BasePatient'),
    child = ps.find((p) => p.name === 'ChildPatient'),
    o = ps.find((p) => p.name === 'Panel'),
    ex = ps.find((p) => p.name === 'TestAlias')
  p.version = '1.2'
  child.baseDefinition = p.url + '|1.2'
  setRule(child, 'Patient.identifier:mrn/official.value', { short: 'Official MRN', maxLength: 34 })
  setRule(child, 'Patient.extension:alias.value[x]', { maxLength: 20 })
  setRule(ex, 'Extension.value[x]', { short: 'Alternate name', maxLength: 36 })
  setRule(p, 'Patient.gender', {
    binding: { ...rule(p, 'Patient.gender').binding, description: 'Administrative gender' },
  })
  setRule(o, 'Observation.subject', {
    type: [{ code: 'Reference', targetProfile: [child.url, p.url + '|1.2'] }],
  })
  setRule(o, 'Observation.component:systolic.value[x].unit', { short: 'Pressure unit', fixedString: 'mmHg' })
  setRule(o, 'Observation.value[x]:valueQuantity.unit', { mustSupport: true })
  for (const [s, id] of [
    [p, 'Patient.identifier:mrn'],
    [child, 'Patient.identifier:local'],
  ])
    setRule(s, id, {
      constraint: rule(s, id).constraint.map((c) => ({ ...c, human: 'An identifier value is required' })),
    })

  for (const sd of ps) assert.deepEqual(problems(sd, model(sd, ps, core, [])), [])
  const saved = structuredClone(ps)
  const text = projectFSH(ps.map((sd) => ordered(sd, ps, core)))
  assert.deepEqual(ps, saved)
  assert.doesNotMatch(text, /Unsupported/)
  assert.equal(text.match(/^Invariant: scoped-1$/gm)?.length, 1)
  assert.equal(text.match(/obeys scoped-1/g)?.length, 2)
  assert.equal(text.match(/identifier\[mrn\] contains official/g)?.length, 1)
  assert.ok(text.includes('* identifier[mrn][official].value ^maxLength = 34'))
  assert.ok(text.includes('* component[systolic].value[x].unit = "mmHg" (exactly)'))
  assert.ok(text.includes('* valueQuantity.unit 1.. MS'))
  const out = await importFSH(text)
  assert.equal(out.length, ps.length)
  for (const sd of ps) {
    const actual = out.find((result) => result.url === sd.url)
    assert.ok(actual, sd.name)
    assert.equal(actual.baseDefinition, sd.baseDefinition)
    assert.equal(actual.version, sd.version)
    assert.deepEqual(actual.context, sd.context)
    assert.equal(entries(actual).length, entries(sd).length, sd.name)
    for (const e of entries(sd)) assert.deepEqual(rule(actual, e.id), e, sd.name + ' ' + e.id)
  }
})

test('import never silently drops non-profile artifacts', sushi, async () => {
  await assert.rejects(
    importFSH(`Profile: Sample
Parent: Patient
* birthDate 1..1
ValueSet: SampleValues
Id: sample-values
* http://example.org/system#entry`),
    /ValueSet\/sample-values/
  )
})

test('conflicting invariant declarations are visible and cannot replace the original', () => {
  const a = profile('A', 'Patient'),
    b = profile('B', 'Patient')
  for (const p of [a, b])
    setRule(p, 'Patient', {
      constraint: [
        {
          key: 'same-key',
          severity: 'error',
          human: 'Need a value',
          expression: p === a ? 'name.exists()' : 'identifier.exists()',
        },
      ],
    })
  const text = projectFSH([a, b])
  assert.equal(text.match(/^Invariant: same-key$/gm)?.length, 1)
  assert.equal(text.match(/^\* obeys same-key$/gm)?.length, 1)
  assert.match(text, /\/\/ Unsupported Patient.constraint.*identifier\.exists\(\)/)
})
