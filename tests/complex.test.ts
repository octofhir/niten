import { test } from 'node:test'
import assert from 'node:assert/strict'
import { complexExtension, addParts } from '../src/complex.ts'
import { profile, rule, slice } from '../src/model.ts'
import { run } from './native.ts'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
const compile = createRequire(import.meta.url)('./reference/import-fsh.cjs')

const parts = [
  { path: 'name', code: 'string', min: 1, max: '1' },
  { path: 'address.city', code: 'string', min: 1, max: '1' },
  { path: 'address.zip', code: 'string', min: 0, max: '1' },
]
const url = 'https://example.org/fhir/StructureDefinition/emergency'
function fixture(version = '4.0.1') {
  const ex = complexExtension('Emergency', url, version, parts, ['string'])
  ex.context = [{ type: 'element', expression: 'Patient' }]
  const p = profile('LocalPatient', 'Patient', undefined, undefined, version)
  slice(p, 'Patient.extension', 'emergency', 'value', 'url', 'open', 0, '1', ex)
  return { niten: 1, profiles: [p, ex], samples: {} }
}
test('complex extensions generate typed, nested slices across releases', () => {
  for (const version of ['4.0.1', '5.0.0', '6.0.0-ballot5']) {
    const w = fixture(version)
    const ex = w.profiles[1]
    const snap = run('export', { workspace: w, url, format: 'snapshot' }).content
    assert.equal(rule(ex, 'Extension.value[x]')?.max, '0')
    const ids = snap.snapshot.element.map((e) => e.id)
    assert.ok(!ids.includes('Extension.extension.value[x]'))
    assert.ok(!ids.includes('Extension.extension:address.extension.value[x]'))
    assert.equal(rule(ex, 'Extension.extension:address.url')?.fixedUri, 'address')
    assert.equal(
      snap.snapshot.element.find((e) => e.id === 'Extension.extension:address.extension:city.value[x]')
        .type[0].code,
      'string'
    )
    assert.throws(() => addParts(ex, [parts[0]], ['string']), /exists/)
    assert.throws(
      () => addParts(ex, [{ ...parts[0], path: 'name.extra' }], ['string']),
      /already has a value/
    )
  }
})
test(
  'nested cardinalities, wrong choices, mixed value and children are checked on the containing resource',
  { skip: !existsSync('engine/target/debug/niten-engine') },
  () => {
    for (const version of ['4.0.1', '5.0.0', '6.0.0-ballot5']) {
      const w = fixture(version)
      const name = { url: 'name', valueString: 'Jane' }
      const address = { url: 'address', extension: [{ url: 'city', valueString: 'A' }] }
      const examples = [
        [name],
        [name, address],
        [{ url: 'name', valueInteger: 2 }],
        [address],
        [name, name],
        [{ url: 'name' }],
        [name, { url: 'address', extension: [{ url: 'zip', valueString: 'A' }] }],
        [{ ...name, extension: [address] }],
      ].map((extension) => ({ resourceType: 'Patient', extension: [{ url, extension }] }))
      const r = run('validate', { workspace: w, url: w.profiles[0].url, examples })
      assert.deepEqual(
        r.results.map((row) => row.valid),
        [true, true, false, false, false, false, false, false],
        version + JSON.stringify(r.results).slice(0, 1000)
      )
    }
  }
)
test('FSH with nested components compiles in SUSHI', { skip: !process.env.NITEN_SUSHI_TEST }, async () => {
  const source = run('export', { workspace: fixture(), url, format: 'fsh' }).content
  const [sd] = await compile(source)
  assert.ok(rule(sd, 'Extension.extension:address.extension:city.value[x]'))
})
