import assert from 'node:assert/strict'
import { test } from 'node:test'
import importFSH from './reference/import-fsh.cjs'
import { complexExtension, profile, rule, setRule, slice } from '../src/entities/profile/index.ts'
import { pathOf, projectFSH, reviewFSH, toFSH } from '../src/entities/fsh/index.ts'
import { HL7 } from '../src/shared/fhir/index.ts'

const sushi = { skip: process.env.NITEN_SUSHI_TEST !== '1' }

test('review associates each unsupported field with the original definition and element', () => {
  const pinned = profile('Pinned', 'Patient')
  const p = profile('Local', 'Patient', pinned.url)
  const other = profile('Panel', 'Observation')
  const profiles = [pinned, p, other]
  const dependencies = { [pinned.url]: { name: 'sample.guide', version: '1.0.0' } }
  pinned.unknown = 'external'
  p.text = { status: 'generated', div: '<div>Example</div>' }
  const mrn = slice(p, 'Patient.identifier', 'mrn', 'value', 'system', 'open', 0, '*')
  const local = slice(p, mrn, 'local', 'value', 'use', 'open', 0, '1')
  setRule(p, local + '.value', { unknown: 'Unsupported\n* photo 0..0' })
  rule(p, mrn)!.slicing.discriminator[0].unrecognized = 42
  setRule(other, 'Observation.code', { binding: { strength: 'invalid' } })
  const saved = structuredClone(profiles)
  const { text, issues } = reviewFSH(profiles, dependencies)
  assert.equal(text, projectFSH(profiles, dependencies))
  assert.doesNotMatch(text, /^Profile: Pinned|^\* photo/m)
  assert.match(text, /^Parent: https:\/\/example\.org\/fhir\/StructureDefinition\/pinned$/m)
  assert.equal(text.match(/^\/\/ Unsupported /gm)?.length, issues.length)
  assert.deepEqual(issues, [
    { url: p.url, id: 'Patient', field: 'text', value: p.text },
    { url: p.url, id: mrn, field: 'slicing.discriminator[0].unrecognized', value: 42 },
    { url: p.url, id: local + '.value', field: 'unknown', value: 'Unsupported\n* photo 0..0' },
    { url: other.url, id: 'Observation.code', field: 'binding', value: { strength: 'invalid' } },
  ])
  const one = reviewFSH(profiles, dependencies, p.url)
  assert.equal(one.text, toFSH(p, profiles, dependencies))
  assert.deepEqual(
    one.issues,
    issues.filter((e) => e.url === p.url)
  )
  assert.throws(() => reviewFSH(profiles, dependencies, 'absent'), /not found/)
  assert.deepEqual(profiles, saved)
})

test('FSH paths preserve all reslice levels on ordinary and typed choice elements', () => {
  assert.equal(pathOf('Patient'), '.')
  assert.equal(pathOf('Patient.identifier:mrn/a/b.value'), 'identifier[mrn][a][b].value')
  assert.equal(pathOf('Observation.value[x]:valueQuantity/pressure.unit'), 'valueQuantity[pressure].unit')
})

test('shared and slice-specific MS survive on a new slice and an inherited reslice', sushi, async () => {
  const base = profile('IdentifiedPatient', 'Patient')
  const child = profile('LocalPatient', 'Patient', base.url)
  const mrn = slice(base, 'Patient.identifier', 'mrn', 'value', 'system', 'open', 0, '*')
  setRule(base, mrn + '.system', { fixedUri: 'https://example.org/mrn' })
  setRule(base, 'Patient.identifier.value', { min: 1, mustSupport: true })
  setRule(base, mrn + '.value', { mustSupport: true, short: 'Record number' })
  const official = slice(child, mrn, 'official', 'value', 'use', 'open', 0, '1')
  setRule(child, official + '.use', { fixedCode: 'official' })
  setRule(child, mrn + '.period', { mustSupport: true })
  setRule(child, official + '.period', { mustSupport: true })
  const { text, issues } = reviewFSH([base, child])
  assert.deepEqual(issues, [])
  assert.equal(text.match(/identifier contains mrn/g)?.length, 1)
  const out = await importFSH(text)
  const parent = out.find((sd) => sd.url === base.url)
  const derived = out.find((sd) => sd.url === child.url)
  assert.equal(rule(parent, 'Patient.identifier.value')?.min, 1)
  for (const id of ['Patient.identifier.value', mrn + '.value'])
    assert.equal(rule(parent, id)?.mustSupport, true, id)
  for (const id of [mrn + '.period', official + '.period'])
    assert.equal(rule(derived, id)?.mustSupport, true, id)
  assert.equal(rule(derived, official + '.use')?.fixedCode, 'official')
  assert.deepEqual(rule(derived, mrn)?.slicing, rule(child, mrn)?.slicing)
})

test(
  'nested extension discriminators and mixed extension contexts retain their full paths',
  sushi,
  async () => {
    const ex = complexExtension(
      'ContactDetails',
      'https://example.org/StructureDefinition/contact-details',
      '4.0.1',
      [{ path: 'address.city', code: 'string', min: 1, max: '1' }],
      ['string']
    )
    ex.context = [
      { type: 'element', expression: 'Observation.value[x]' },
      { type: 'extension', expression: 'https://example.org/StructureDefinition/outer' },
    ]
    ex.contextInvariant = ['true']
    const group = 'Extension.extension:address.extension'
    const slicing = rule(ex, group)!.slicing
    slicing.discriminator.push({
      type: 'value',
      path: "extension('https://example.org/key').value.ofType(string)",
    })
    const { text, issues } = reviewFSH([ex])
    assert.deepEqual(issues, [])
    const [result] = await importFSH(text)
    assert.deepEqual(result.context, ex.context)
    assert.deepEqual(result.contextInvariant, ex.contextInvariant)
    assert.deepEqual(rule(result, group)?.slicing.discriminator, slicing.discriminator)
    assert.equal(rule(result, group + ':city.value[x]')?.min, 1)
  }
)

test(
  'common SD metadata, mappings, examples, limits and Reference constraints compile through SUSHI',
  sushi,
  async () => {
    const sd = profile('MetadataPatient', 'Patient')
    const metadata = {
      language: 'en',
      contact: [{ name: 'Tester', telecom: [{ system: 'email', value: 'test@example.org' }] }],
      identifier: [{ system: 'https://example.org', use: 'official', value: 'abc' }],
      jurisdiction: [{ coding: [{ system: 'urn:iso:std:iso:3166', code: 'GB' }] }],
      extension: [{ url: 'https://example.org/status', valueCode: 'active' }],
      mapping: [{ identity: 'test', uri: 'https://example.org/map', name: 'Example' }],
    }
    Object.assign(sd, metadata)
    setRule(sd, 'Patient.name', {
      alias: ['Alias 1', 'Alias 2'],
      meaningWhenMissing: 'Missing',
      mapping: [{ identity: 'test', map: 'NAME' }],
      example: [{ label: 'Demo', valueHumanName: { family: 'Doe' } }],
    })
    setRule(sd, 'Patient.birthDate', { minValueDate: '1900-01-01', maxValueDate: '2020-12-31' })
    setRule(sd, 'Patient.managingOrganization', {
      type: [
        {
          code: 'Reference',
          targetProfile: [HL7 + 'Organization'],
          aggregation: ['contained'],
          versioning: 'specific',
        },
      ],
    })
    const { text, issues } = reviewFSH([sd])
    assert.deepEqual(issues, [])
    const [result] = await importFSH(text)
    for (const [key, value] of Object.entries(metadata)) assert.deepEqual(result[key], value, key)
    for (const element of sd.differential.element) assert.deepEqual(rule(result, element.id), element)
  }
)

test('report dropped R5 and R6 fields while compiling additional bindings', sushi, async () => {
  for (const version of ['5.0.0', '6.0.0-ballot5']) {
    const sd = profile('AdditionalBindings', 'Patient', undefined, undefined, version)
    sd.copyrightLabel = 'Example'
    sd.versionAlgorithmString = 'semver'
    const binding = {
      strength: 'required',
      valueSet: 'http://hl7.org/fhir/ValueSet/administrative-gender|' + version,
      additional: [
        { purpose: 'candidate', valueSet: 'https://example.org/candidate', documentation: 'Candidate' },
      ],
    }
    setRule(sd, 'Patient.gender', { binding, mustHaveValue: true })
    setRule(sd, 'Patient.active', { valueAlternatives: ['https://example.org/ext'] })
    const { text, issues } = reviewFSH([sd])
    assert.deepEqual(
      issues.map(({ id, field }) => [id, field]),
      [
        ['Patient', 'copyrightLabel'],
        ['Patient', 'versionAlgorithmString'],
        ['Patient.gender', 'mustHaveValue'],
        ['Patient.active', 'valueAlternatives'],
      ]
    )
    const [result] = await importFSH(text, undefined, version)
    assert.deepEqual(rule(result, 'Patient.gender')?.binding, binding)
  }
})

test('malformed repeated properties are surfaced instead of being silently discarded', () => {
  const sd = profile('Malformed', 'Patient')
  setRule(sd, 'Patient.identifier', {
    constraint: { key: 'invalid' },
    slicing: { discriminator: { path: 'system' }, ordered: 'false' },
    type: [{ code: 'Identifier', profile: 'https://example.org/bad' }],
  })
  const { issues, text } = reviewFSH([sd])
  assert.deepEqual(
    issues.map((i) => i.field),
    ['slicing.discriminator', 'slicing.ordered', 'type.profile', 'constraint']
  )
  assert.doesNotMatch(text, /^\* identifier \^slicing.ordered = true/m)
})
