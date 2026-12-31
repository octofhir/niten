import { type SD } from '../../../shared/fhir/index.ts'

export function resolveProfile(canonical: string, all: SD[]) {
  const [url, version] = String(canonical).split('|')
  return all.find((p) => p.url === url && (!version || p.version === version))
}
export function lineage(s: SD, all: SD[]) {
  const result: SD[] = []
  let current: SD | undefined = s
  const seen = new Set<string>()
  while (current) {
    if (seen.has(current.url)) throw Error('Circular profile inheritance')
    seen.add(current.url)
    result.unshift(current)
    current = resolveProfile(current.baseDefinition, all)
  }
  return result
}

// Called on a cloned workspace after editing one profile in place. A version
// change can disconnect a previously pinned child, so check both lineages.
export function expireSnapshots(before: SD, edited: SD, profiles: SD[], pins: SD = {}) {
  if (before.version === edited.version && same(before.differential, edited.differential)) {
    if (before.snapshot && !edited.snapshot) edited.snapshot = structuredClone(before.snapshot)
    return false
  }
  const previous = before.version === edited.version ? profiles : profiles.map((p) => p === edited ? before : p)
  for (const p of profiles) {
    if (!p.snapshot || pins[p.url]) continue
    if (lineage(p, profiles).includes(edited) || (previous !== profiles && lineage(p, previous).includes(before)))
      delete p.snapshot
  }
  return true
}
export function same(a: any, b: any): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b))
    return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]))
}
