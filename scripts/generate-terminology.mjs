// Compact, offline subset of HL7 FHIR core (CC0-1.0). Keep finite required bindings.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const [dir, mode] = process.argv.slice(2)
const load = (file) => JSON.parse(readFileSync(join(dir, file), 'utf8'))
const pkg = load('package.json')
const release = pkg.name.split('.')[2]
assert(['r4', 'r5', 'r6'].includes(release))
assert.equal(pkg.name, 'hl7.fhir.' + release + '.core')
assert.equal(pkg.version, { r4: '4.0.1', r5: '5.0.0', r6: '6.0.0-ballot5' }[release])
assert.equal(pkg.license, 'CC0-1.0')
const core = JSON.parse(
  readFileSync(new URL('../src/entities/workspace/config/core' + (release === 'r4' ? '' : '-' + release) + '.json', import.meta.url))
)
const required = new Set(
  Object.values(core).flatMap((s) =>
    s.elements.filter((e) => e.binding?.strength === 'required').map((e) => e.binding.valueSet?.split('|')[0])
  )
)
const files = readdirSync(dir).sort()
const systems = new Set()
const resources = []
for (const file of files.filter((x) => /^ValueSet-.*\.json$/.test(x))) {
  const { resourceType, url, version, compose } = load(file)
  if (
    !required.has(url) ||
    !compose?.include?.every((i) => i.system && !i.filter && !i.valueSet) ||
    compose.exclude
  )
    continue
  const include = compose.include.map(({ system, version, concept }) => ({
    system,
    version,
    concept: concept?.map(({ code }) => ({ code })),
  }))
  if (JSON.stringify(include).length > 30000) continue
  include.forEach((i) => systems.add(i.system))
  resources.push({ resourceType, url, version, compose: { include } })
}
const compact = (list) => list?.map(({ code, concept }) => ({ code, concept: compact(concept) }))
for (const file of files.filter((x) => /^CodeSystem-.*\.json$/.test(x))) {
  const { resourceType, url, version, caseSensitive, content, concept } = load(file)
  if (!systems.has(url) || content !== 'complete' || !concept) continue
  const item = { resourceType, url, version, caseSensitive, content, concept: compact(concept) }
  if (JSON.stringify(item).length <= 60000) resources.push(item)
}
const out = new URL('../engine/src/' + release + '-terms.json', import.meta.url)
const data = JSON.stringify(resources) + '\n'
if (mode === '--check') assert.equal(readFileSync(out, 'utf8'), data)
else writeFileSync(out, data)
console.log(resources.length, 'resources for', required.size, 'required bindings')
