import { entries, lineage, resolveProfile, model, parent, sliceName, problems } from '../../profile/@x/package.ts'
import { type SD, HL7 } from '../../../shared/fhir/index.ts'
import { type Dependencies } from './types.ts'
import { type Workspace } from '../../workspace/@x/package.ts'

const stable = (value: unknown) =>
  JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]])
        )
      : v
  )
export const sameDefinition = (a: SD, b: SD) => stable(a) === stable(b)
const reference = (p: SD) => p.url + (p.version ? '|' + p.version : '')
export function ruleChanges(before: SD, after: SD) {
  const left = new Map(entries(before).map((e) => [e.id, e]))
  const right = new Map(entries(after).map((e) => [e.id, e]))
  const changes: { id: string; field: string; before: unknown; after: unknown }[] = []
  const compare = (id: string, field: string, a: unknown, b: unknown) => {
    if (stable(a) !== stable(b)) changes.push({ id, field, before: a, after: b })
  }
  compare(before.type, 'baseDefinition', before.baseDefinition, after.baseDefinition)
  compare(before.type, 'type', before.type, after.type)
  // ID-based comparison loses the relative order of sibling slices. Compare
  // shared members only, since additions/removals already appear as elements.
  const sequences = (ids: Iterable<string>) => {
    const groups = new Map<string, string[]>()
    for (const id of ids) {
      if (!sliceName(id) || !left.has(id) || !right.has(id)) continue
      const group = parent(id)
      if (!left.get(group)?.slicing?.ordered && !right.get(group)?.slicing?.ordered) continue
      if (!groups.has(group)) groups.set(group, [])
      groups.get(group)!.push(id)
    }
    return groups
  }
  const proposed = sequences(right.keys())
  for (const [group, ids] of sequences(left.keys())) compare(group, 'sliceOrder', ids, proposed.get(group))
  for (const id of new Set([...left.keys(), ...right.keys()])) {
    const a = left.get(id),
      b = right.get(id)
    if (!a || !b) compare(id, 'element', a, b)
    else for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) compare(id, k, a[k], b[k])
  }
  return changes
}

// Simulate the incoming chain in memory. Do not retarget unrelated profiles or
// update saved pins. A second package referring to an old version stays pinned.
export function packageImpact(
  current: { profiles: SD[]; dependencies?: Dependencies },
  incoming: { profiles: SD[]; dependencies: Dependencies },
  core: any
) {
  const updates = incoming.profiles.flatMap((p) => {
    const old = current.profiles.find((x) => x.url === p.url)
    const pin = current.dependencies?.[p.url]
    const next = incoming.dependencies[p.url]
    if (!old || !pin || !next || (stable(pin) === stable(next) && sameDefinition(old, p))) return []
    return [{ url: p.url, name: p.name, from: pin, to: next, changes: ruleChanges(old, p) }]
  })
  if (!updates.length) return
  const changed = new Set(updates.map((u) => u.url))
  const proposed = new Map(incoming.profiles.map((p) => [p.url, p]))
  const simulation = current.profiles
    .filter((p) => !proposed.has(p.url))
    .map((p) => {
      if (current.dependencies?.[p.url]) return p
      const parent = proposed.get(p.baseDefinition.split('|')[0])
      return parent ? { ...p, baseDefinition: reference(parent) } : p
    })
    .concat(incoming.profiles)
  const affected = current.profiles.flatMap((p) => {
    if (current.dependencies?.[p.url] || !lineage(p, current.profiles).some((x) => changed.has(x.url)))
      return []
    const candidate = simulation.find((x) => x.url === p.url)
    if (!candidate) return []
    const issues = (sd: SD, profiles: SD[]) => problems(sd, model(sd, profiles, core, []))
    const known = new Set(issues(p, current.profiles).map(stable))
    return [{ name: p.name, issues: issues(candidate, simulation).filter((i) => !known.has(stable(i))) }]
  })
  return { updates, affected }
}

// Migrate only the resolved parent chain. Other installed versions stay on disk.
export function migration(
  current: Workspace,
  incoming: { profiles: SD[]; dependencies: Dependencies; terminology: SD[] },
  core: any
): Workspace {
  const impact = packageImpact(current, incoming, core)
  if (!impact?.affected.length || !current.dependencies) throw Error('No local profiles to migrate.')
  if (impact.affected.some((p) => p.issues.length)) throw Error('Resolve new authoring issues first.')
  const next = structuredClone(current)
  const pins = next.dependencies!
  const changed = new Set(impact.updates.map((u) => u.url))
  const replacements = new Map(incoming.profiles.map((p) => [p.url, p]))
  for (const p of incoming.profiles) {
    const old = current.profiles.find((q) => q.url === p.url)
    const pin = incoming.dependencies[p.url]
    if (
      !pin ||
      !Array.isArray(p.differential?.element) ||
      !core[p.type] ||
      p.fhirVersion !== current.profiles[0].fhirVersion
    )
      throw Error('Incompatible package definition ' + p.url)
    if (old && (!pins[p.url] || old.type !== p.type || pins[p.url].name !== pin.name))
      throw Error('Cannot replace ' + p.url + ' across package IDs, types or local definitions.')
    pins[p.url] = structuredClone(pin)
  }
  next.profiles = next.profiles
    .filter((p) => !replacements.has(p.url))
    .concat(structuredClone(incoming.profiles))
  for (const p of next.profiles) {
    const parent = p.baseDefinition.split('|')[0]
    if (!pins[p.url] && changed.has(parent)) p.baseDefinition = reference(replacements.get(parent)!)
    if (parent !== HL7 + p.type && resolveProfile(p.baseDefinition, next.profiles)?.type !== p.type)
      throw Error('Another definition needs a different parent version: ' + p.name)
    if (lineage(p, next.profiles).some((q) => changed.has(q.url))) {
      if (pins[p.url] && !replacements.has(p.url))
        throw Error('Also migrate the dependent package profile ' + p.name + ' from its own guide.')
      delete p.snapshot
    }
  }
  for (const t of incoming.terminology) {
    const prior = next.terminology.find((x) => x.url === t.url && x.resourceType === t.resourceType)
    if (prior && !sameDefinition(prior, t))
      throw Error('Conflicting terminology. Review ' + t.url + ' before migrating.')
    if (!prior) next.terminology.push(structuredClone(t))
  }
  return next
}
