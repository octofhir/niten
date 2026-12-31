// Offline projection of the HL7 FHIR core package. See docs/core.md.
import { gzipSync, gunzipSync } from 'node:zlib'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [directory, option] = process.argv.slice(2)
if (!directory || (option && option !== '--check') || process.argv.length > 4) {
  throw new Error('Usage: node scripts/generate-core.mjs <path-to-package-directory> [--check]')
}
const load = (name) => JSON.parse(readFileSync(join(directory, name), 'utf8'))
const manifest = load('package.json')
const release = manifest.name.split('.')[2]
assert(['r4', 'r5', 'r6'].includes(release))
assert.equal(manifest.name, 'hl7.fhir.' + release + '.core')
assert.equal(manifest.version, { r4: '4.0.1', r5: '5.0.0', r6: '6.0.0-ballot5' }[release])
const previous = new Set([
  'InsurancePlan',
  'EnrollmentRequest',
  'EnrollmentResponse',
  'Invoice',
  'Contract',
  'InsuranceProduct',
  'StructureMap',
])
assert.equal(manifest.canonical, 'http://hl7.org/fhir')
assert.equal(manifest.license, 'CC0-1.0')

const fields = [
  'id',
  'path',
  'min',
  'max',
  'type',
  'contentReference',
  'short',
  'definition',
  'binding',
  'isModifier',
  'mustSupport',
]
const byType = new Map()
const full = {}
const counts = { resource: 0, 'complex-type': 0, 'primitive-type': 0 }
let elementCount = 0
for (const file of readdirSync(directory).sort()) {
  if (!/^StructureDefinition-.*\.json$/.test(file)) continue
  const sd = load(file)
  if (sd.resourceType !== 'StructureDefinition' || !Object.hasOwn(counts, sd.kind)) continue
  // Base became the common root in newer releases.
  const root = release === 'r4' ? ['Element', 'Resource'].includes(sd.type) : sd.type === 'Base'
  if (sd.derivation !== (root ? undefined : 'specialization')) continue
  if (sd.id !== sd.type || sd.url !== `${manifest.canonical}/StructureDefinition/${sd.type}`) continue
  const expected = release === 'r6' && previous.has(sd.type) ? '6.0.0-ballot4' : manifest.version
  assert.equal(sd.fhirVersion, expected, file)
  assert.equal(sd.version, expected, file)
  assert(!byType.has(sd.type), `Duplicate base definition: ${sd.type}`)
  const snapshot = sd.snapshot.element
  assert.equal(snapshot[0].path, sd.type, file)
  const ids = new Set(snapshot.map((e) => e.id))
  assert.equal(ids.size, snapshot.length, file)
  const elements = snapshot.map((e) => {
    assert(e.id && e.path && Number.isInteger(e.min) && typeof e.max === 'string', file)
    if (e.contentReference) {
      assert(e.contentReference.startsWith('#') && ids.has(e.contentReference.slice(1)), e.id)
    }
    // Keep absent and false distinct. Retain nested FHIR type and binding metadata.
    return Object.fromEntries(fields.filter((k) => Object.hasOwn(e, k)).map((k) => [k, e[k]]))
  })
  full[sd.type] = { url: sd.url, kind: sd.kind, elements: snapshot }
  byType.set(sd.type, { url: sd.url, kind: sd.kind, elements })
  counts[sd.kind]++
  elementCount += elements.length
}

// A partial cache must never silently replace the complete catalogue.
assert.deepEqual(
  [...Object.values(counts), elementCount],
  { r4: [148, 41, 20, 7675], r5: [162, 48, 21, 9555], r6: [131, 51, 21, 8250] }[release]
)

// One row per element keeps changes reviewable.
const rows = Array.from(byType.keys())
  .sort()
  .map((name) => {
    const { url, kind, elements } = byType.get(name)
    const lines = elements.map((e) => '    ' + JSON.stringify(e))
    return `  ${JSON.stringify(name)}: {"url":${JSON.stringify(url)},"kind":${JSON.stringify(
      kind
    )},"elements":[\n${lines.join(',\n')}\n  ]}`
  })
const data = `{\n${rows.join(',\n')}\n}\n`
const target = new URL('../src/entities/workspace/config/core' + (release === 'r4' ? '' : '-' + release) + '.json', import.meta.url)
if (option === '--check') {
  if (readFileSync(target, 'utf8') !== data) throw new Error('src/entities/workspace/config/core.json differs from HL7 FHIR core')
} else {
  writeFileSync(target, data)
}
console.log(`${byType.size} definitions, ${elementCount} elements, ${Buffer.byteLength(data)} bytes`)

// Full elements stay server-side for snapshot generation. Compare the decoded
// data so zlib implementations do not affect reproducibility checks.
const complete = new URL('../catalogs/' + release + '.json.gz', import.meta.url)
const json = JSON.stringify(full)
if (option === '--check') {
  if (gunzipSync(readFileSync(complete)).toString() !== json)
    throw Error('Full catalogue differs from package')
} else writeFileSync(complete, gzipSync(json, { level: 9 }))
