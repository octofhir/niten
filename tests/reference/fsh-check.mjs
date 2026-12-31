import { isDeepStrictEqual as equal } from 'node:util'
import { entries, lineage, pathOf, sliceName } from '../../src/entities/profile/index.ts'
import { ruleChanges } from '../../src/entities/package/index.ts'
import { releaseOf } from '../../src/shared/fhir/index.ts'
import { snapshot } from './snapshot.mjs'

const canBind = [
  {
    url: 'http://hl7.org/fhir/StructureDefinition/structuredefinition-type-characteristics',
    valueCode: 'can-bind',
  },
]

// Normalize only known compiler conventions. In particular, a fixed value
// can cause SUSHI to raise min to 1. That changes validation and must show up.
function element(row, owners, original) {
  const e = { ...row }
  if (original && original.sliceName === undefined && e.sliceName === sliceName(e.id)) delete e.sliceName
  if (original?.slicing && e.slicing) {
    e.slicing = { ...e.slicing }
    if (original.slicing.ordered === undefined && e.slicing.ordered === false) delete e.slicing.ordered
    if (
      original.slicing.description === undefined &&
      e.path?.endsWith('.extension') &&
      e.slicing.description === 'Extensions are always sliced by (at least) url'
    )
      delete e.slicing.description
  }
  if (Array.isArray(e.type)) {
    e.type = e.type
      .map((t) => {
        const type = { ...t }
        for (const key of ['profile', 'targetProfile']) {
          if (Array.isArray(type[key])) type[key] = [...type[key]].sort()
        }
        return type
      })
      .sort((a, b) => String(a.code).localeCompare(String(b.code)))
  }
  if (Array.isArray(e.constraint)) {
    e.constraint = e.constraint
      .map((rule) => {
        const { source, ...rest } = rule
        const expected = original?.constraint?.find((c) => c.key === rule.key)
        return expected &&
          expected.source === undefined &&
          source &&
          source === owners.get(e.id)?.get(rule.key)
          ? rest
          : rule
      })
      .sort((a, b) => String(a.key).localeCompare(String(b.key)))
  }
  return e
}

function normalized(rows, layers = [], reference = []) {
  const original = new Map(reference.map((e) => [e.id, e]))
  const owners = new Map()
  for (const p of layers) {
    for (const e of entries(p)) {
      if (!Array.isArray(e.constraint)) continue
      if (!owners.has(e.id)) owners.set(e.id, new Map())
      for (const c of e.constraint) owners.get(e.id).set(c.key, p.url)
    }
  }
  return {
    differential: {
      element: rows
        .map((e) => element(e, owners, original.get(e.id)))
        // Empty profiles and intermediate paths can have scaffolding with no rule.
        .filter((e) => e.path !== pathOf(e.id) || Object.keys(e).some((k) => k !== 'id' && k !== 'path')),
    },
  }
}

function metadata(a, b, version) {
  const changes = []
  const compare = (left, right, prefix, excluded) => {
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
      if (excluded.includes(key)) continue
      const before = left[key]
      const after = right[key]
      if (equal(before, after)) continue
      if (!prefix && before === undefined) {
        if (key === 'fhirVersion' && after === version) continue
        if (key === 'abstract' && after === false) continue
        if (key === 'extension' && a.type === 'Extension' && version !== '4.0.1' && equal(after, canBind))
          continue
      }
      changes.push({ id: a.type, field: prefix + key, before, after })
    }
  }
  compare(a, b, '', ['snapshot', 'differential'])
  compare(a.differential ?? {}, b.differential ?? {}, 'differential.', ['element'])
  return changes
}

function index(profiles, label, notes) {
  const map = new Map()
  for (const p of profiles) {
    if (typeof p?.url !== 'string' || !p.url || typeof p.type !== 'string' || !p.type) {
      notes.push('A ' + label + ' definition has no canonical URL or type and could not be compared.')
      continue
    }
    if (map.has(p.url)) {
      notes.push('Duplicate ' + label + ' canonical URL ' + p.url + '. The comparison is incomplete.')
      continue
    }
    map.set(p.url, p)
  }
  return map
}

function effective(profile, profiles, version, label, notes) {
  try {
    if (releaseOf(profiles) !== version)
      throw Error('The workspace release differs from the selected release.')
    const rows = snapshot(profile, profiles).snapshot.element
    const layers = lineage(profile, profiles)
    return {
      rows,
      layers,
      authored: new Set(layers.flatMap(entries).map((e) => e.id)),
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const reason =
      /^(Resolve |Cannot expand |Unresolved |Incomplete base |Missing slice |Circular |The workspace |Profiles from |Unsupported FHIR )/.test(
        message
      )
        ? message.split('\n')[0].slice(0, 300)
        : 'Check the profile and its parent definitions.'
    notes.push('Could not compare the ' + label + ' snapshot for ' + profile.url + '. ' + reason)
  }
}

// The two sides must resolve their own parents. Never reuse an imported
// snapshot, which may predate the most recent edit to an ancestor.
export function checkFSH(profiles, compiled, fhirVersion) {
  const changes = []
  const notes = []
  if (!Array.isArray(profiles) || !Array.isArray(compiled) || (!profiles.length && !compiled.length))
    return { changes, notes: ['No StructureDefinitions were available for comparison.'] }
  const left = index(profiles, 'original', notes)
  const right = index(compiled, 'compiled', notes)
  for (const url of new Set([...left.keys(), ...right.keys()])) {
    const a = left.get(url)
    const b = right.get(url)
    const add = (layer, row) => changes.push({ url, layer, ...row })
    if (!a || !b) {
      add('definition', { id: (a ?? b).type, field: 'definition', before: a?.name, after: b?.name })
      continue
    }
    for (const row of metadata(a, b, fhirVersion)) add('definition', row)
    if (
      [a, b].some(
        (p) =>
          !Array.isArray(p.differential?.element) ||
          entries(p).some((e) => typeof e?.id !== 'string' || !e.id) ||
          new Set(entries(p).map((e) => e.id)).size !== entries(p).length
      )
    ) {
      notes.push('Cannot compare ' + url + '. Both differentials need unique element IDs.')
      continue
    }
    try {
      const before = normalized(entries(a))
      const after = normalized(entries(b), [b], entries(a))
      for (const row of ruleChanges(before, after)) add('definition', row)
    } catch {
      notes.push('Cannot compare ' + url + '. Check the fields in both differentials.')
      continue
    }

    const old = effective(a, profiles, fhirVersion, 'original', notes)
    const next = effective(b, compiled, fhirVersion, 'compiled', notes)
    if (!old || !next) continue
    const original = normalized(old.rows)
    const compiledRules = normalized(next.rows, next.layers, old.rows)
    for (const row of ruleChanges(original, compiledRules)) {
      // A constrained path expands all its datatype siblings. Their presence
      // alone says nothing about a change to their inherited restrictions.
      if (row.field === 'element' && !old.authored.has(row.id) && !next.authored.has(row.id)) continue
      add('effective', row)
    }
  }
  return { changes, notes }
}
