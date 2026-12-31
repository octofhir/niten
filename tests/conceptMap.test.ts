import { test } from 'node:test'
import assert from 'node:assert/strict'
import { unzipSync, strFromU8 } from 'fflate'
import { run } from './native.ts'
import { profile } from '../src/entities/profile/index.ts'
import { blankTerm, prepareTerm } from '../src/entities/terminology/index.ts'

const base = 'https://example.org/fhir'
const system = base + '/CodeSystem/legacy'
const cs = prepareTerm(
  {
    ...blankTerm('CodeSystem'),
    name: 'Dest',
    caseSensitive: false,
    version: '1',
    concept: [{ code: 'a', designation: [{ language: 'fr', value: 'Visite <A>' }] }, { code: 'b' }],
  },
  [],
  base
)
for (const release of ['4.0.1', '5.0.0', '6.0.0-ballot5']) {
  const r4 = release === '4.0.1'
  const rel = r4 ? 'equivalence' : 'relationship'
  const negative = r4 ? 'disjoint' : 'not-related-to'
  const draft = {
    ...blankTerm('ConceptMap', r4),
    name: 'Visits',
    group: [
      {
        source: system,
        ...(r4 ? { target: cs.url, targetVersion: '1' } : { target: cs.url + '|1' }),
        element: [
          {
            code: 'H',
            target: [
              { [rel]: 'equivalent', code: 'A' },
              { [rel]: negative, code: 'b', comment: '<test>' },
            ],
          },
          { code: 'X', ...(r4 ? { target: [{ equivalence: 'unmatched' }] } : { noMap: true }) },
        ],
      },
    ],
  }
  const map = prepareTerm(draft, [cs], base, undefined, r4)
  const workspace = {
    niten: 1,
    samples: {},
    profiles: [profile('LocalPatient', 'Patient', undefined, undefined, release)],
    terminology: [cs, map],
  }
  const args = { workspace, url: map.url, system, language: 'fr-CA', code: 'H' }
  test('explicit directional assertions ' + release, () => {
    const lookup = (a = {}) => run('translate', { ...args, ...a }).mappings
    const hits = lookup()
    assert.equal(hits.length, 2)
    assert.equal(hits[0].display, 'Visite <A>')
    assert.equal(hits[1].relationship, negative)
    assert.deepEqual(lookup({ code: 'X' }), [{ source: system, target: cs.url + '|1', noMap: true }])
    assert.deepEqual(lookup({ code: 'Z' }), [])
    assert.deepEqual(lookup({ system: cs.url, code: 'a' }), [])
    assert.deepEqual(lookup({ target: cs.url + '|2' }), [])
    assert.throws(() => lookup({ language: 'en_US' }), /language tag/)
  })
  test('mapping integrity ' + release, () => {
    const edit = structuredClone(map)
    const check = () => prepareTerm(edit, [cs], base, map, r4)
    const row = edit.group[0].element[0]
    row.target[0].code = 'unknown'
    assert.throws(check, /Unknown target/)
    row.target[0].code = 'B'
    assert.throws(check, /Duplicate target/)
    row.target[0].dependsOn = [{}]
    assert.throws(check, /inspection only/)
    assert.throws(
      () => prepareTerm({ ...cs, concept: [cs.concept[1]] }, [map], base, cs, r4),
      /still referenced/
    )
  })
  test('linked map and labels in IG ' + release, () => {
    const guide = {
      canonical: base,
      title: 'Visit guide',
      packageId: 'org.example.visit',
      version: '1.0.0',
      terminology: [cs.url, map.url],
    }
    const zip = unzipSync(
      Buffer.from(run('package', { workspace, guide, format: 'site' }).contentBase64, 'base64')
    )
    const page = strFromU8(zip['ConceptMap-visits.html'])
    assert.match(page, /href="CodeSystem-dest.html"/)
    assert.match(page, /&lt;test&gt;/)
    assert.match(strFromU8(zip['CodeSystem-dest.html']), /Visite &lt;A&gt;/)
    assert.deepEqual(JSON.parse(strFromU8(zip['ConceptMap-visits.json'])), { ...map, version: guide.version })
    assert.equal(
      run('package', { workspace, guide: { ...guide, terminology: [map.url] }, format: 'tgz' })
        .terminologyWarnings.length,
      1
    )
  })
}
test('duplicate designations ignore language casing', () => {
  const designation = ['fr', 'FR'].map((language) => ({ language, value: 'Visite' }))
  assert.throws(
    () => prepareTerm({ ...cs, concept: [{ code: 'a', designation }] }, [], base),
    /Duplicate designation/
  )
})
