export type SD = Record<string, any>
export type Element = Record<string, any>
export const HL7 = 'http://hl7.org/fhir/StructureDefinition/'
export const canonical = 'https://example.org/fhir/StructureDefinition/'
export const slug = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
export function profile(
  name: string,
  type: string,
  base = HL7 + type,
  url = canonical + slug(name),
  fhirVersion = '4.0.1'
): SD {
  return {
    resourceType: 'StructureDefinition',
    id: slug(name),
    url,
    name,
    status: 'draft',
    fhirVersion,
    kind: type === 'Extension' ? 'complex-type' : 'resource',
    abstract: false,
    type,
    baseDefinition: base,
    derivation: 'constraint',
    differential: { element: [] },
  }
}
export const pathOf = (id: string) => id.replace(/:[^.]+/g, '')
export const entries = (s: SD): Element[] => s.differential.element
export const rule = (sd: SD, id: string) => entries(sd).find((x) => x.id === id)
export function setRule(sd: SD, id: string, delta: Element) {
  const previous = rule(sd, id)
  const el = previous ?? { id, path: pathOf(id) }
  for (const [k, v] of Object.entries(delta)) {
    if (k === 'id' || k === 'path') continue
    if (v == null || v === '') delete el[k]
    else el[k] = v
  }
  if (Object.keys(el).length <= 2) {
    if (!previous) return
    sd.differential.element = entries(sd).filter((e) => e !== el)
  } else if (!previous) entries(sd).push(el)
  delete sd.snapshot
}
export function extension(name: string, code: string, context: string, url?: string, fhirVersion = '4.0.1') {
  const ex = profile(name, 'Extension', undefined, url, fhirVersion)
  ex.context = [{ type: 'element', expression: context }]
  setRule(ex, 'Extension.extension', { max: '0' })
  setRule(ex, 'Extension.url', { fixedUri: ex.url })
  setRule(ex, 'Extension.value[x]', { min: 1, type: [{ code }] })
  return ex
}
export function slice(
  sd: SD,
  id: string,
  name: string,
  kind: string,
  path: string,
  rules: string,
  min: number,
  max: string,
  ex?: SD,
  extra: { type: string; path: string }[] = [],
  ordered = false
) {
  const key = sliceId(id, name)
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(name)) throw Error('Invalid slice name.')
  if (rule(sd, key)) throw Error('This slice already exists.')
  const discriminator = [{ type: kind, path }, ...extra.map(({ type, path }) => ({ type, path }))]
  if (
    discriminator.some((d) => !d.path.trim()) ||
    new Set(discriminator.map((d) => d.type + '|' + d.path)).size !== discriminator.length
  )
    throw Error('Use distinct discriminators with non-empty paths.')
  const existing = rule(sd, id)?.slicing
  if (existing) {
    const d = existing.discriminator
    if (
      d?.length !== discriminator.length ||
      discriminator.some((v, i) => d[i].type !== v.type || d[i].path !== v.path)
    )
      throw Error('Use the existing discriminator for this group.')
  } else {
    setRule(sd, id, { slicing: { discriminator, ordered, rules } })
  }
  setRule(sd, key, {
    sliceName: sliceName(key),
    min,
    max,
    ...(ex ? { type: [{ code: 'Extension', profile: [ex.url] }] } : {}),
  })
  return key
}
export function starter(fhirVersion = '4.0.1') {
  const p = profile('CorePatient', 'Patient', undefined, undefined, fhirVersion)
  p.title = 'Core Patient'
  p.description = 'Core demographics for clinical exchange.'
  setRule(p, 'Patient.identifier', { min: 1, mustSupport: true })
  setRule(p, 'Patient.name', { min: 1, mustSupport: true, short: 'Patient’s legal or preferred name' })
  setRule(p, 'Patient.birthDate', { mustSupport: true })
  setRule(p, 'Patient.gender', { mustSupport: true })
  const o = profile('VitalSigns', 'Observation', undefined, undefined, fhirVersion)
  setRule(o, 'Observation.subject', {
    min: 1,
    mustSupport: true,
    type: [{ code: 'Reference', targetProfile: [p.url] }],
  })
  setRule(o, 'Observation.effective[x]', { min: 1, type: [{ code: 'dateTime' }] })
  return [p, o, extension('PatientAlias', 'string', 'Patient', undefined, fhirVersion)]
}
export function defaults(type: string) {
  const sample =
    type === 'Patient'
      ? {
          identifier: [{ system: 'https://example.org/mrn', value: 'P001' }],
          name: [{ family: 'Chen', given: ['Alex'] }],
          birthDate: '1990-05-14',
          gender: 'female',
        }
      : type === 'Observation'
      ? {
          status: 'final',
          code: { text: 'Heart rate' },
          subject: { reference: 'Patient/p1' },
          effectiveDateTime: '2025-01-01',
        }
      : {}
  return [{ resourceType: type, ...sample }, { resourceType: type }]
}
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
export const last = (id: string) => id.split('.').pop()!
export const sliceName = (id: string) => {
  const start = id.indexOf(':', id.lastIndexOf('.') + 1)
  if (start === -1) return undefined
  const end = id.indexOf(':', start + 1)
  return id.slice(start + 1, end === -1 ? undefined : end)
}
export const sliceId = (id: string, name: string) => id + (sliceName(id) ? '/' : ':') + name
export const parent = (id: string) =>
  id.slice(0, Math.max(0, id.lastIndexOf('.'), id.lastIndexOf(':'), id.lastIndexOf('/')))
export const label = (id: string) => last(id).split(/[:/]/).pop()!
const fixedKey = /^(fixed|pattern)[A-Z]/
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
const typeName = (type: Element) => {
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
const num = (x: string) => (x === '*' ? Infinity : Number(x))
const strength = ['example', 'preferred', 'extensible', 'required']
function same(a: any, b: any): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b))
    return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]))
}
function targetAllowed(target: string, allowed: string[], profiles: SD[]) {
  const matches = (url: string) =>
    allowed.some((a) => a === url || a === url.split('|')[0] || a === HL7 + 'Resource')
  if (matches(target)) return true
  const known = resolveProfile(target, profiles)
  // An external canonical may narrow an allowed type. Only report conflicts
  // we can establish from the loaded profiles and resource names.
  if (!known) return !target.startsWith(HL7)
  return lineage(known, profiles).some((p) => matches(p.url) || matches(p.baseDefinition))
}

export function problems(sd: SD, m: ReturnType<typeof model>) {
  const issues: { id: string; message: string }[] = []
  const report = (id: string, message: string) => issues.push({ id, message })
  const root = m.chain[0]
  if (![HL7 + sd.type, HL7 + sd.type + '|' + (root.fhirVersion ?? '4.0.1')].includes(root.baseDefinition))
    report(sd.type, 'Missing parent profile or version: ' + root.baseDefinition)
  if (m.chain.some((p) => p.type !== sd.type))
    report(sd.type, 'Parent profile has a different resource type.')
  const checked = new Set<string>()
  const groups = new Set<string>()
  const inheritedClosed = new Map<string, boolean>()
  for (const e of entries(sd)) {
    const id = e.id,
      b = m.base(id),
      full = m.elements.get(id)!
    const issue = (message: string) => report(id, message)
    if (checked.has(id)) issue('Duplicate element ID.')
    checked.add(id)
    if (!full || !b || m.unavailable.has(id)) {
      issue('Element path is unavailable in this base.')
      continue
    }
    if (e.path !== pathOf(id)) issue('Path does not match the element ID.')
    if (e.sliceName && e.sliceName !== sliceName(id)) issue('Slice name does not match the element ID.')
    if (full.min < b.min || num(full.max) > num(b.max)) issue('Cannot loosen inherited cardinality.')
    if (
      full.min > num(full.max) ||
      !Number.isInteger(full.min) ||
      full.min < 0 ||
      !/^([0-9]+|\*)$/.test(full.max)
    )
      issue('Invalid cardinality.')
    if (b.mustSupport && e.mustSupport === false) issue('Must Support is inherited.')
    if (e.type && (!e.type.length || (b.type && e.type.some((t) => !b.type.some((x) => x.code === t.code)))))
      issue('Type is not allowed by the base.')
    for (const t of e.type || []) {
      const base = b.type?.find((x) => x.code === t.code)
      for (const key of ['profile', 'targetProfile']) {
        if (base?.[key]?.length && t[key]?.some((url) => !targetAllowed(url, base[key], m.profiles)))
          issue('The ' + key + ' is outside the inherited type restriction.')
      }
    }
    if (
      e.binding &&
      !full.type?.some((t) =>
        ['code', 'Coding', 'CodeableConcept', 'CodeableReference', 'Quantity', 'string', 'uri'].includes(
          t.code
        )
      )
    )
      issue('Select a coded element for the value set binding.')
    if (e.binding && strength.indexOf(full.binding.strength) < strength.indexOf(b.binding?.strength))
      issue('Cannot weaken the inherited binding strength.')
    if (e.maxLength != null && b.maxLength != null && e.maxLength > b.maxLength)
      issue('Cannot increase the inherited maximum length.')
    const values = Object.keys(full).filter((k) => fixedKey.test(k))
    if (values.length > 1) issue('Only one fixed or pattern value is allowed.')
    for (const key of values) {
      if (b[key] !== undefined && !same(full[key], b[key]))
        issue('Value conflicts with the inherited ' + key + '.')
      const suffix = key.replace(/^(fixed|pattern)/, '')
      if (
        full.type?.length &&
        !full.type.some((t) => t.code.charAt(0).toUpperCase() + t.code.slice(1) === suffix)
      )
        issue(key + ' does not match the selected type.')
    }
    const keys = new Set<string>()
    for (const c of e.constraint || []) {
      if (keys.has(c.key)) issue('Duplicate invariant key ' + c.key + '.')
      keys.add(c.key)
      const prior = b.constraint?.find((x) => x.key === c.key)
      if (prior && (prior.expression !== c.expression || prior.severity !== c.severity))
        issue('Invariant ' + c.key + ' conflicts with the inherited definition.')
      else if (
        m.profiles.some((p) =>
          entries(p).some((el) =>
            el.constraint?.some(
              (other) =>
                other.key === c.key &&
                ['severity', 'human', 'expression', 'xpath'].some((k) => other[k] !== c[k])
            )
          )
        )
      )
        issue('Invariant ' + c.key + ' has conflicting FSH definitions in this project.')
    }
    if (full.slicing) {
      groups.add(id)
      if (e.slicing && b.slicing) {
        if (!same(full.slicing.discriminator, b.slicing.discriminator))
          issue('Cannot change inherited slicing discriminators.')
        if (
          (b.slicing.rules === 'closed' && full.slicing.rules !== 'closed') ||
          (b.slicing.rules === 'openAtEnd' && full.slicing.rules === 'open')
        )
          issue('Cannot reopen an inherited slice group.')
        if (b.slicing.ordered && !full.slicing.ordered) issue('Inherited slicing order must be preserved.')
      }
    }
    if (sliceName(id)) {
      const pid = parent(id)
      groups.add(pid)
      if (!m.elements.get(pid)?.slicing) issue('Missing slicing definition.')
      if (!inheritedClosed.has(pid))
        inheritedClosed.set(pid, m.chain.slice(0, -1).some((p) => rule(p, pid)?.slicing?.rules === 'closed'))
      if (!b.sliceName && inheritedClosed.get(pid)) issue('Cannot add a slice to a closed inherited group.')
    }
    for (let k = parent(id); k; k = parent(k)) if (m.elements.get(k)?.slicing) groups.add(k)
  }
  for (const id of groups) {
    const group = m.elements.get(id)
    if (!group?.slicing) continue
    const slices = (m.children.get(id) || []).filter((k) => sliceName(k)).map((k) => m.elements.get(k)!)
    if (slices.reduce((n, s) => n + (s.min || 0), 0) > num(group.max))
      report(id, 'Slice minima exceed the maximum.')
    if (group.slicing.rules === 'closed' && slices.reduce((n, s) => n + num(s.max), 0) < group.min)
      report(id, 'Closed slices cannot meet the minimum.')
    const ds = group.slicing.discriminator || []
    if (ds.length && ds.every((d) => d.type === 'value')) {
      const seen = new Map<string, string>()
      for (const s of slices) {
        const values = ds.map((d) => {
          const discriminator = d.path
          const field = discriminator === '$this' ? s : m.elements.get(s.id + '.' + discriminator)
          const key = field && Object.keys(field).find((k) => fixedKey.test(k))
          const value = key
            ? field![key]
            : discriminator === 'url' && s.type?.[0]?.code === 'Extension'
            ? s.type[0].profile?.[0]
            : undefined
          return value
        })
        if (values.some((v) => v == null || typeof v === 'object')) continue
        const token = JSON.stringify(values)
        if (seen.has(token)) report(s.id, 'Duplicate discriminator value with ' + seen.get(token) + '.')
        else seen.set(token, s.id)
      }
    }
  }
  return issues
}
