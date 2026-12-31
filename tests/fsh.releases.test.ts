import assert from 'node:assert/strict'
import { test } from 'node:test'
import importFSH from './reference/import-fsh.cjs'
import { projectFSH, toFSH } from '../src/entities/fsh/index.ts'
import { entries, profile, rule, setRule } from '../src/entities/profile/index.ts'

const sushi = { skip: process.env.NITEN_SUSHI_TEST !== '1' }
const versions = ['5.0.0', '6.0.0-ballot5']

test('R4 FSH remains unchanged, new releases preserve version pins and reject mixed workspaces', async () => {
  const legacy = profile('Legacy', 'Patient')
  const original = toFSH(legacy, [legacy])
  assert.doesNotMatch(original, /fhirVersion/)
  delete legacy.fhirVersion
  assert.equal(toFSH(legacy, [legacy]), original)
  for (const version of versions) {
    const p = profile('Demo', 'Patient', undefined, undefined, version)
    p.baseDefinition += '|' + version
    const text = toFSH(p, [p])
    assert.ok(text.includes('Parent: Patient\n'))
    assert.ok(text.includes('* ^fhirVersion = #' + version))
    assert.ok(text.includes('* ^baseDefinition = "' + p.baseDefinition + '"'))
    assert.doesNotMatch(text, /Unsupported/)
    assert.throws(() => projectFSH([p, legacy]), /different FHIR releases/)
    assert.throws(() => toFSH(p, [legacy]), /different FHIR releases/)
  }
  await assert.rejects(importFSH(original, undefined, '6.0.0-ballot4'), /Unsupported FHIR version/)
})

for (const version of versions) {
  test(
    'SUSHI ' + version + ' preserves an extension, a CodeableReference and a release-specific field',
    sushi,
    async () => {
      const field = version === '5.0.0' ? 'reported' : 'isRecordOfRequest'
      const source = `Profile: LocalMedication
Parent: Medication
Id: local-medication
* code 1..1

Profile: LocalRequest
Parent: MedicationRequest
Id: local-request
* statusChanged 1..1
* medication only CodeableReference(LocalMedication)
* ${field} MS

Extension: AliasName
Id: alias-name
Context: Patient
* extension 0..0
* value[x] only string
* value[x] 1..1`
      const warnings: string[] = []
      const profiles = await importFSH(source, (message) => warnings.push(message), version)
      assert.equal(profiles.length, 3)
      assert.ok(warnings.every((message) => typeof message === 'string'))
      const request = profiles.find((p) => p.name === 'LocalRequest')
      setRule(request, 'MedicationRequest.' + field, { min: 1 })
      const text = projectFSH(profiles)
      assert.doesNotMatch(text, /Unsupported/)
      assert.ok(text.includes('* medication only CodeableReference(LocalMedication)'))
      assert.ok(text.includes('* ' + field + ' 1.. MS'))
      const out = await importFSH(text, undefined, version)
      assert.equal(out.length, profiles.length)
      for (const p of profiles) {
        const actual = out.find((result) => result.url === p.url)
        assert.equal(actual.fhirVersion, version)
        assert.equal(actual.baseDefinition, p.baseDefinition)
        assert.deepEqual(actual.extension, p.extension)
        assert.deepEqual(actual.context, p.context)
        assert.equal(entries(actual).length, entries(p).length)
        for (const row of entries(p)) assert.deepEqual(rule(actual, row.id), row)
      }
    }
  )
}

test('an FSH caret assignment cannot silently switch the selected release', sushi, async () => {
  await assert.rejects(
    importFSH(
      `Profile: DifferentRelease
Parent: Patient
* ^fhirVersion = #4.0.1
* name 1..*`,
      undefined,
      '5.0.0'
    ),
    /Expected FHIR 5\.0\.0.*4\.0\.1/
  )
})
