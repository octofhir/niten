// Offline projection of the HL7 R4 core package. See docs/core.md.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [directory, option] = process.argv.slice(2);
if (!directory || (option && option !== '--check') || process.argv.length > 4) {
  throw new Error('Usage: node scripts/generate-core.mjs <path-to-package-directory> [--check]');
}
const load = name => JSON.parse(readFileSync(join(directory, name), 'utf8'));
const manifest = load('package.json');
assert.equal(manifest.name, 'hl7.fhir.r4.core');
assert.equal(manifest.version, '4.0.1');
assert.equal(manifest.canonical, 'http://hl7.org/fhir');
assert.equal(manifest.license, 'CC0-1.0');

const fields = [
  'id', 'path', 'min', 'max', 'type', 'contentReference', 'short', 'definition',
  'binding', 'isModifier', 'mustSupport',
];
const byType = new Map();
const counts = { resource: 0, 'complex-type': 0, 'primitive-type': 0 };
let elementCount = 0;
for (const file of readdirSync(directory).sort()) {
  if (!/^StructureDefinition-.*\.json$/.test(file)) continue;
  const sd = load(file);
  if (sd.resourceType !== 'StructureDefinition' || !Object.hasOwn(counts, sd.kind)) continue;
  // The two roots, unlike all other base definitions, have no parent.
  const root = sd.type === 'Element' || sd.type === 'Resource';
  if (sd.derivation !== (root ? undefined : 'specialization')) continue;
  if (sd.id !== sd.type || sd.url !== `${manifest.canonical}/StructureDefinition/${sd.type}`) continue;
  assert.equal(sd.fhirVersion, manifest.version, file);
  assert.equal(sd.version, manifest.version, file);
  assert(!byType.has(sd.type), `Duplicate base definition: ${sd.type}`);
  const snapshot = sd.snapshot.element;
  assert.equal(snapshot[0].path, sd.type, file);
  const ids = new Set(snapshot.map(e => e.id));
  assert.equal(ids.size, snapshot.length, file);
  const elements = snapshot.map(e => {
    assert(e.id && e.path && Number.isInteger(e.min) && typeof e.max === 'string', file);
    if (e.contentReference) {
      assert(e.contentReference.startsWith('#') && ids.has(e.contentReference.slice(1)), e.id);
    }
    // Keep absent and false distinct. Retain nested FHIR type and binding metadata.
    return Object.fromEntries(fields.filter(k => Object.hasOwn(e, k)).map(k => [k, e[k]]));
  });
  byType.set(sd.type, { url: sd.url, kind: sd.kind, elements });
  counts[sd.kind]++;
  elementCount += elements.length;
}

// A partial cache must never silently replace the complete R4 catalogue.
assert.deepEqual(counts, { resource: 148, 'complex-type': 41, 'primitive-type': 20 });
assert.equal(elementCount, 7675);

// One row per element keeps changes reviewable while staying below 4 MB.
const rows = Array.from(byType.keys()).sort().map(name => {
  const { url, kind, elements } = byType.get(name);
  const lines = elements.map(e => '    ' + JSON.stringify(e));
  return `  ${JSON.stringify(name)}: {"url":${JSON.stringify(url)},"kind":${JSON.stringify(kind)},"elements":[\n${lines.join(',\n')}\n  ]}`;
});
const data = `{\n${rows.join(',\n')}\n}\n`;
const target = new URL('../src/core.json', import.meta.url);
if (option === '--check') {
  if (readFileSync(target, 'utf8') !== data) throw new Error('src/core.json differs from HL7 R4 core');
} else {
  writeFileSync(target, data);
}
console.log(`${byType.size} definitions, ${elementCount} elements, ${Buffer.byteLength(data)} bytes`);
