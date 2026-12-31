import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkFSH } from './reference/fsh-check.mjs'
import importFSH from './reference/import-fsh.cjs'
import { projectFSH } from '../src/entities/fsh/index.ts'
import { entries, profile, rule, setRule, slice, starter } from '../src/entities/profile/index.ts'

const r4 = '4.0.1'

test('compare metadata and authored rules separately from inherited snapshot effects', () => {
  const parent = profile('Parent', 'Patient')
  parent.publisher = 'Example'
  parent.differential.extension = [{ url: 'https://example.org/extra', valueBoolean: true }]
  setRule(parent, 'Patient.name', { min: 1, mustSupport: true })
  parent.snapshot = { element: [{ id: 'Patient.name', min: 0 }] }
  const child = profile('Child', 'Patient', parent.url)
  const expected = [child, parent]
  const saved = structuredClone(expected)
  const compiled = structuredClone(expected).reverse()
  delete compiled[0].publisher
  delete compiled[0].differential.extension
  delete compiled[0].snapshot
  setRule(compiled[0], 'Patient.name', { min: null })
  const { changes, notes } = checkFSH(expected, compiled, r4)
  assert.deepEqual(notes, [])
  assert.deepEqual(expected, saved)
  assert.deepEqual(
    changes.map((c) => [c.url, c.layer, c.field]),
    [
      [child.url, 'effective', 'min'],
      [parent.url, 'definition', 'publisher'],
      [parent.url, 'definition', 'differential.extension'],
      [parent.url, 'definition', 'min'],
      [parent.url, 'effective', 'min'],
    ]
  )
  assert.equal(changes[0].id, 'Patient.name')
  assert.equal(changes[0].before, 1)
  assert.equal(changes[0].after, 0)
})

test('reordering affects ordered groups, including reslices, and preserves actual rule changes', () => {
  const p = profile('Identifiers', 'Patient')
  const id = 'Patient.identifier'
  const mrn = slice(p, id, 'mrn', 'value', 'system', 'open', 0, '*')
  slice(p, id, 'other', 'value', 'system', 'open', 0, '*')
  slice(p, mrn, 'local', 'value', 'use', 'open', 0, '1')
  slice(p, mrn, 'official', 'value', 'use', 'open', 0, '1')
  const out = structuredClone(p)
  entries(out).reverse()
  assert.deepEqual(checkFSH([p], [out], r4), { changes: [], notes: [] })
  for (const sd of [p, out]) rule(sd, mrn)!.slicing.ordered = true
  const { changes, notes } = checkFSH([p], [out], r4)
  assert.deepEqual(notes, [])
  assert.deepEqual(
    changes.map((c) => [c.id, c.layer, c.field]),
    [
      [mrn, 'definition', 'sliceOrder'],
      [mrn, 'effective', 'sliceOrder'],
    ]
  )
  assert.deepEqual(changes[0].before, [mrn + '/local', mrn + '/official'])
  assert.deepEqual(changes[0].after, [mrn + '/official', mrn + '/local'])
})

test('report dropped nested fields without listing unchanged lazy datatype siblings', () => {
  const a = profile('Demo', 'Patient')
  const b = structuredClone(a)
  setRule(a, 'Patient.name.family', { maxLength: 20 })
  const { changes, notes } = checkFSH([a], [b], r4)
  assert.deepEqual(notes, [])
  assert.deepEqual(
    changes.map((c) => [c.layer, c.id]),
    [
      ['definition', 'Patient.name.family'],
      ['effective', 'Patient.name.family'],
    ]
  )
})

test('report unmatched URLs, duplicate IDs and unresolved snapshots without suppressing definition changes', () => {
  const [p, o, x] = starter()
  const invalid = structuredClone(p)
  invalid.baseDefinition = 'https://example.org/absent'
  const { changes, notes } = checkFSH([p, o], [invalid, x], r4)
  assert.deepEqual(
    changes.map((c) => c.field),
    ['baseDefinition', 'definition', 'definition']
  )
  assert.equal(notes.length, 1)
  assert.match(notes[0], /compiled snapshot.*Missing parent/)
  assert.doesNotMatch(notes[0], /\n|\bat .*\.mjs/)
  entries(invalid).push(entries(invalid)[0])
  assert.match(checkFSH([p], [invalid], r4).notes[0], /unique element IDs/)
  assert.match(checkFSH([p], [p], '5.0.0').notes[0], /release/)
})

test('recognize only known defaults and preserve changes to binding, invariant and extension metadata', () => {
  const [p, , ex] = starter('5.0.0')
  const binding = { strength: 'required', valueSet: 'https://example.org/set' }
  setRule(p, 'Patient.gender', { binding })
  setRule(p, 'Patient', {
    constraint: [{ key: 'n-1', human: 'Need a name', expression: 'name.exists()', severity: 'error' }],
  })
  const [next, extension] = structuredClone([p, ex])
  rule(next, 'Patient')!.constraint[0].source = p.url
  extension.extension = [
    {
      url: 'http://hl7.org/fhir/StructureDefinition/structuredefinition-type-characteristics',
      valueCode: 'can-bind',
    },
  ]
  assert.deepEqual(checkFSH([p, ex], [next, extension], '5.0.0'), { changes: [], notes: [] })
  rule(next, 'Patient')!.constraint[0].severity = 'warning'
  rule(next, 'Patient.gender')!.binding.valueSet = 'https://example.org/other'
  extension.extension[0].valueCode = 'custom'
  const { changes } = checkFSH([p, ex], [next, extension], '5.0.0')
  assert.deepEqual(
    changes.map((c) => c.field),
    ['binding', 'constraint', 'constraint', 'binding', 'extension']
  )
})

for (const release of [r4, '5.0.0', '6.0.0-ballot5']) {
  test(
    'SUSHI defaults in local profiles and extensions ' + release,
    {
      skip: process.env.NITEN_SUSHI_TEST !== '1',
    },
    async () => {
      const ps = starter(release)
      const [p, o, ex] = ps
      const child = profile('LocalChild', 'Patient', p.url, undefined, release)
      ps.push(child, profile('Extra', 'Observation', undefined, undefined, release))
      const alias = slice(p, 'Patient.extension', 'alias', 'value', 'url', 'open', 0, '1', ex)
      setRule(child, alias, { mustSupport: true })
      setRule(o, 'Observation.value[x]', { type: [{ code: 'string' }, { code: 'Quantity' }] })
      setRule(p, 'Patient', {
        constraint: [{ key: 'demo-1', severity: 'error', human: 'Need a name', expression: 'name.exists()' }],
      })
      const out = await importFSH(projectFSH(ps), undefined, release)
      assert.deepEqual(checkFSH(ps, out, release), { changes: [], notes: [] })
    }
  )
}

test('an explicit source removed by compilation remains an authored loss', () => {
  const p = profile('Demo', 'Patient')
  setRule(p, 'Patient', {
    constraint: [
      { key: 'n-1', human: 'Need a name', expression: 'name.exists()', severity: 'error', source: p.url },
    ],
  })
  const compiled = structuredClone(p)
  delete rule(compiled, 'Patient')!.constraint[0].source
  const { changes, notes } = checkFSH([p], [compiled], r4)
  assert.deepEqual(notes, [])
  assert.deepEqual(
    changes.map((c) => c.field),
    ['constraint', 'constraint']
  )
})

test(
  'real SUSHI round trip detects cardinality added by a fixed discriminator',
  {
    skip: process.env.NITEN_SUSHI_TEST !== '1',
  },
  async () => {
    const p = profile('PatientWithMRN', 'Patient')
    const id = slice(p, 'Patient.identifier', 'mrn', 'value', 'system', 'open', 1, '*') + '.system'
    setRule(p, 'Patient.identifier', { min: 1 })
    setRule(p, id, { fixedUri: 'https://example.org/mrn' })
    const compiled = await importFSH(projectFSH([p]), undefined, r4)
    const { changes, notes } = checkFSH([p], compiled, r4)
    assert.deepEqual(notes, [])
    assert.deepEqual(
      changes.map((c) => [c.layer, c.id, c.field, c.after]),
      [
        ['definition', id, 'min', 1],
        ['effective', id, 'min', 1],
      ]
    )
  }
)
