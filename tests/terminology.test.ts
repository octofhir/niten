import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blankTerm, prepareTerm, editableTerm } from '../src/entities/terminology/index.ts'
import { run } from './native.ts'
import { profile } from '../src/entities/profile/index.ts'
import { type SD } from '../src/shared/fhir/index.ts'
import { unzipSync, strFromU8 } from 'fflate'

const base = 'https://example.org/fhir'
const cs = prepareTerm(
  {
    ...blankTerm('CodeSystem'),
    name: 'VisitCodes',
    hierarchyMeaning: 'is-a',
    concept: [
      {
        code: 'visit',
        concept: [
          {
            code: 'home',
            display: 'Home <visit>',
            definition: 'At home',
            designation: [{ language: 'en', value: 'Home' }],
          },
        ],
      },
    ],
  },
  [],
  base
)
const vs = prepareTerm(
  {
    ...blankTerm('ValueSet'),
    name: 'VisitModes',
    compose: { include: [{ system: cs.url }], exclude: [{ system: cs.url, concept: [{ code: 'home' }] }] },
  },
  [cs],
  base
)
test('nested concepts, metadata and stable identities survive edits', () => {
  assert.equal(cs.count, 2)
  const before = { ...cs, extension: [{ url: 'https://example.org/source', valueString: 'local' }] }
  const draft = structuredClone(before)
  draft.concept[0].concept[0].display = 'Home'
  const saved = prepareTerm(draft, [vs], base, before)
  assert.deepEqual(saved.extension, before.extension)
  assert.equal(saved.concept[0].concept[0].designation[0].language, 'en')
  assert.equal(before.concept[0].concept[0].display, 'Home <visit>')
  assert.throws(() => prepareTerm({ ...draft, url: base }, [], base, before), /identity/)
  assert.throws(
    () => prepareTerm({ ...draft, concept: [{ code: 'visit' }] }, [vs], base, before),
    /still referenced/
  )
  assert.throws(
    () => prepareTerm({ ...cs, caseSensitive: false, concept: [...cs.concept, { code: 'HOME' }] }, [], base),
    /Duplicate code/
  )
  assert.throws(() => prepareTerm(cs, [cs], base), /Duplicate/)
})
test('compose guards preserve explicit selection and detect local cycles', () => {
  const save = (part: SD, other: SD[] = []) =>
    prepareTerm({ ...vs, compose: { include: [part] } }, [cs, ...other], base, vs)
  assert.throws(() => save({ system: cs.url, concept: [] }), /at least one/)
  assert.throws(() => save({ system: cs.url, concept: [{ code: 'unknown' }] }), /Unknown code/)
  assert.throws(
    () => save({ system: cs.url, filter: [{ op: 'exists', property: 'inactive', value: '1' }] }),
    /true or false/
  )
  assert.throws(() => save({ valueSet: [vs.url] }), /Circular/)
  const peer = {
    ...vs,
    url: base + '/ValueSet/peer',
    id: 'peer',
    compose: { include: [{ valueSet: [vs.url] }] },
  }
  assert.throws(() => save({ valueSet: [peer.url] }, [peer]), /Circular/)
  assert.equal(editableTerm({ ...vs, expansion: { contains: [] } }), false)
  assert.equal(editableTerm({ ...cs, content: 'supplement' }), false)
  assert.deepEqual(save({ valueSet: [base + '/ValueSet/other|1.0.0'] }).compose.include[0].valueSet, [
    base + '/ValueSet/other|1.0.0',
  ])
})
for (const release of ['4.0.1', '5.0.0', '6.0.0-ballot5'])
  test('terminology tables and source JSON in ' + release, () => {
    const workspace = {
      niten: 1,
      samples: {},
      profiles: [profile('LocalPatient', 'Patient', undefined, undefined, release)],
      terminology: [cs, vs],
    }
    const guide = {
      canonical: base,
      title: 'Visit guide',
      packageId: 'org.example.visit',
      version: '1.0.0',
      terminology: [cs.url, vs.url],
    }
    const args = { workspace, guide }
    const zip = unzipSync(Buffer.from(run('package', { ...args, format: 'site' }).contentBase64, 'base64'))
    const page = (name: string) => strFromU8(zip[name + '.html'])
    assert.match(page('CodeSystem-visit-codes'), /Home &lt;visit&gt;/)
    assert.match(page('ValueSet-visit-modes'), /href="CodeSystem-visit-codes.html"/)
    assert.match(page('ValueSet-visit-modes'), /<td>Exclude<\/td>/)
    assert.equal(JSON.parse(strFromU8(zip['CodeSystem-visit-codes.json'])).count, 2)
    const single = Buffer.from(run('package', { ...args, format: 'html' }).contentBase64, 'base64').toString()
    assert.match(single, /<caption>Concepts<\/caption>/)
    assert.match(single, /<caption>Composition<\/caption>/)
  })

import { existsSync } from 'node:fs'
test(
  'offline agent preview expands exclusions without leaking workspace samples',
  { skip: !existsSync('engine/target/debug/niten-engine') },
  () => {
    const workspace = {
      niten: 1,
      profiles: [profile('LocalPatient', 'Patient')],
      samples: {},
      terminology: [cs, vs],
    }
    const result = run('expand', { workspace, url: vs.url })
    assert.equal(result.total, 1)
    assert.equal(result.members[0].code, 'visit')
    assert.throws(() => run('expand', { workspace, url: vs.url + '|other' }), /Unknown value set/)
    assert.throws(
      () => run('expand', { workspace: { ...workspace, terminology: [vs] }, url: vs.url }),
      /Cannot expand locally/
    )
  }
)
