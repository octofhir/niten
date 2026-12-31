import { type SD, HL7 } from '../../../shared/fhir/index.ts'
import { pathOf, sliceName, parent } from '../lib/paths.ts'
import { entries, rule } from './definition.ts'
import { resolveProfile, lineage, same } from './inheritance.ts'
import { fixedKey, model } from './tree.ts'

const num = (x: string) => (x === '*' ? Infinity : Number(x))
const strength = ['example', 'preferred', 'extensible', 'required']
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
