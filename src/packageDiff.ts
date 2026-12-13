import { entries, lineage, model, problems, type SD } from './model.ts'
import type { Dependencies } from './persistence'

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
