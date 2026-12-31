import { type SD, type Element, HL7 } from '../../../shared/fhir/index.ts'
import { pathOf, sliceName, parent } from '../lib/paths.ts'
import { entries, rule } from './definition.ts'
import { resolveProfile, lineage } from './inheritance.ts'

export const fixedKey = /^(fixed|pattern)[A-Z]/
// A stable depth pass puts every shared rule before its slices. Compute
// depth once per path, including for unsorted imported differentials.
function byDepth(ids: Iterable<string>) {
  const levels: string[][] = []
  for (const id of ids) {
    const depth = id.split(/[.:/]/).length
    if (!levels[depth]) levels[depth] = []
    levels[depth].push(id)
  }
  return levels
}
export const typeName = (type: Element) => {
  if (!type.code?.startsWith('http://hl7.org/fhirpath/System.')) return type.code
  return type.extension?.find((e) => e.url === HL7 + 'structuredefinition-fhir-type')?.valueUrl ?? type.code
}

// Merge one differential layer. Missing parts of compound constraints remain
// in force. An invariant key denotes one constraint throughout the chain.
function overlay(base: Element, delta: Element) {
  const result: Element = { ...base, ...delta }
  for (const key of ['binding', 'slicing']) {
    if (delta[key] && base[key]) result[key] = { ...base[key], ...delta[key] }
  }
  if (delta.constraint && base.constraint) {
    const byKey = new Map([...base.constraint, ...delta.constraint].map((c) => [c.key, c]))
    result.constraint = [...byKey.values()]
  }
  if (delta.type && base.type) {
    result.type = delta.type.map((t) => {
      const allowed = base.type.filter((b) => b.code === t.code)
      return allowed.length === 1 ? { ...allowed[0], ...t } : t
    })
  }
  return result
}

export function model(sd: SD, profiles: SD[], core: any, open: string[], fullSnapshot = false) {
  const chain = lineage(sd, profiles)
  const elements = new Map<string, Element>()
  const inherited = new Map<string, Element>()
  const local = new Map(entries(sd).map((e) => [e.id as string, e]))
  const children = new Map<string, string[]>()
  const slices = new Map<string, string[]>()
  const unavailable = new Set<string>()
  const layers = new Map<string, Element[]>()
  const origins = new Map<string, string>()
  const expanded = new Set<string>()
  for (const p of chain)
    for (const e of entries(p)) {
      if (!layers.has(e.id)) layers.set(e.id, [])
      layers.get(e.id)!.push(e)
    }

  const constrainedParents = new Set<string>()
  if (fullSnapshot) {
    for (const id of layers.keys()) {
      for (let i = id.indexOf('.'); i >= 0; i = id.indexOf('.', i + 1))
        constrainedParents.add(id.slice(0, i))
    }
  }

  // Compute the effective element as soon as its parent is available. This
  // also handles a differential that puts a slice child before its root.
  function add(id: string, base: Element, source?: string) {
    if (elements.has(id)) return
    if (source) origins.set(id, source)
    const pid = parent(id)
    const name = sliceName(id)
    if (id !== sd.type) {
      // Only fields project onto a slice. Keep sibling slices separate
      // during expansion so a large ordered group is never scanned per slice.
      const group = name ? slices : children
      if (!group.has(pid)) group.set(pid, [])
      group.get(pid)!.push(id)
    }
    let effective: Element = { ...base, id, path: pathOf(id) }
    if (!fullSnapshot && base.type?.some((t) => typeName(t) !== t.code)) {
      effective.type = base.type.map((t) => (typeName(t) === t.code ? t : { code: typeName(t) }))
    }
    for (const delta of layers.get(id) || []) {
      if (local.get(id) === delta) inherited.set(id, effective)
      effective = overlay(effective, delta)
    }
    if (name && !effective.sliceName) effective.sliceName = name
    elements.set(id, effective)
  }
  for (const e of core[sd.type].elements) add(e.id, e)

  function expand(id: string) {
    if (expanded.has(id)) return
    expanded.add(id)
    const e = elements.get(id)
    if (!e) return
    const type = e.type?.length === 1 ? e.type[0] : undefined
    const code = type ? typeName(type) : undefined
    const source = e.contentReference?.slice(1) || origins.get(id)
    const definition =
      code === 'Extension' && type.profile?.length === 1
        ? resolveProfile(type.profile[0], profiles)
        : undefined
    const overlays = definition?.type === 'Extension' ? lineage(definition, profiles) : []
    function project(item: Element, suffix: string, original?: string) {
      const key = id + suffix
      if (elements.has(key)) return
      let base = item
      for (const p of overlays) {
        const patch = rule(p, 'Extension' + suffix)
        if (patch) base = overlay(base, patch)
      }
      add(key, base, original)
    }
    if (source && source !== id) {
      // Expanding the unsliced Extension here emits synthetic children before
      // the first slice. Those choices can shadow the slice's narrower value[x].
      // Only materialise shared fields when a differential constrains them.
      if (
        !fullSnapshot ||
        code !== 'Extension' ||
        !sliceName(id) ||
        constrainedParents.has(source)
      )
        expand(source)
      for (const child of children.get(source) || []) {
        // A slice inherits the element's fields, never its sibling slices.
        if (child.startsWith(source + '.')) project(elements.get(child)!, child.slice(source.length), child)
      }
    }
    // A choice may have just been narrowed to one complex type, even if
    // there were no children on the original choice.
    const shape = core[code]
    if (!Array.isArray(shape?.elements) || code === 'BackboneElement') return
    for (const item of shape.elements) {
      if (item.id === code || (shape.kind === 'primitive-type' && item.id !== code + '.extension')) continue
      if (shape.kind === 'complex-type' || shape.kind === 'primitive-type')
        project(item, item.id.slice(code.length))
    }
  }
  function ensure(id: string) {
    if (!id || elements.has(id)) return
    const pid = parent(id)
    ensure(pid)
    if (sliceName(id) && elements.has(pid)) {
      const base: Element = { ...elements.get(pid), min: 0 }
      delete base.slicing
      delete base.sliceName
      add(id, base, pid)
    } else {
      expand(pid)
      if (!elements.has(id)) {
        unavailable.add(id)
        add(id, { min: 0, max: '*' })
      }
    }
  }

  // A child can depend on an unsliced sibling's restrictions. Materialise
  // general paths first and expand recursive contentReference only on demand.
  for (const level of byDepth(layers.keys())) level?.forEach(ensure)
  if (fullSnapshot) {
    // Copy all inline backbone descendants into a slice, even when the
    // differential constrains none of them. Never unfold recursive references.
    for (const [id, origin] of origins) {
      const e = elements.get(origin)
      if (!e?.contentReference && e?.type?.[0]?.code === 'BackboneElement') expand(id)
    }
  }
  for (const level of byDepth(open)) {
    if (level) for (const id of level) if (elements.has(id)) expand(id)
  }

  // Fields precede all slices. Preserve declaration order within each group.
  for (const [id, group] of slices) {
    const fields = children.get(id)
    children.set(id, fields ? fields.concat(group) : group)
  }
  const ids: string[] = []
  function walk(id: string) {
    ids.push(id)
    const fields = children.get(id)
    if (!fields) return
    for (const k of fields) walk(k)
  }
  walk(sd.type)
  const base = (id: string) => inherited.get(id) || elements.get(id)!
  const canExpand = (id: string) => {
    const el = elements.get(id)
    const type = el?.type?.length === 1 ? el.type[0].code : ''
    return !!(
      children.get(id)?.length ||
      el?.contentReference ||
      ['complex-type', 'primitive-type'].includes(core[type]?.kind) ||
      (origins.has(id) && children.get(origins.get(id)!)?.length)
    )
  }
  return { ids, elements, base, children, local, canExpand, chain, unavailable, profiles, expanded }
}
export function ordered(sd: SD, profiles: SD[], core: any) {
  return orderByTree(sd, model(sd, profiles, core, []))
}
export function orderByTree(sd: SD, m: ReturnType<typeof model>) {
  const rank = new Map<string, number>()
  for (const id of m.ids) if (m.local.has(id)) rank.set(id, rank.size)
  const sorted = [...entries(sd)]
    .sort((a, b) => (rank.get(a.id) ?? 1e6) - (rank.get(b.id) ?? 1e6))
    .map((e) => (sliceName(e.id) && !e.sliceName ? { ...e, sliceName: sliceName(e.id) } : e))
  return { ...sd, differential: { ...sd.differential, element: sorted } }
}
