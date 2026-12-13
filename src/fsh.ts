import { label, parent as parentId, resolveProfile } from './model.ts'
import { releaseOf, type Release } from './releases.ts'

// Export only differential rules. Keep unsupported input visible in single-line
// comments so an editor can show exactly what still needs manual translation.
type Obj = Record<string, any>
const quote = (value: unknown) => JSON.stringify(String(value))
const list = (value: any) => (Array.isArray(value) ? value : [])
const token = (value: any): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9_.:/|%+$@~?&=-]+$/.test(value) && !value.startsWith('//')
const code = (value: string) => '#' + (/^[a-zA-Z0-9_.:+-]+$/.test(value) ? value : quote(value))
const nameOf = (sd: Obj) => {
  const name = String(sd.name || sd.id || 'UnnamedProfile').replace(/[^A-Za-z0-9_]+([a-zA-Z]?)/g, (_, c) =>
    c.toUpperCase()
  )
  return /^[A-Za-z]/.test(name) ? name : 'Profile' + name
}
const core = /^https?:\/\/hl7\.org\/fhir\/StructureDefinition\/([A-Za-z][A-Za-z0-9]*)$/

function literal(value: unknown, isCode = false) {
  if (typeof value === 'string') return isCode ? code(value) : quote(value)
  if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)))
    return String(value)
  return undefined
}

// FSH uses square brackets for named slices. A type slice such as
// value[x]:valueQuantity is accessed as valueQuantity.
function pathOf(id: string) {
  return (
    id
      .split('.')
      .slice(1)
      .map((segment) => {
        const [base, slice] = segment.split(':')
        if (!slice) return base
        if (base.endsWith('[x]') && slice.startsWith(base.slice(0, -3))) return slice
        return base + '[' + slice.split('/').join('][') + ']'
      })
      .join('.') || '.'
  )
}

export function toFSH(sd: any, profiles: any[], dependencies: Obj = {}): string {
  return serialize([sd], profiles, dependencies)
}

export function projectFSH(profiles: Obj[], dependencies: Obj = {}): string {
  return serialize(
    profiles.filter((p) => !Object.hasOwn(dependencies, p.url)),
    profiles,
    dependencies
  )
}

// Invariant declarations share a namespace across the whole FSH input.
function serialize(selected: Obj[], profiles: Obj[], dependencies: Obj) {
  const release = releaseOf([...selected, ...profiles])
  const invariants = new Map<string, string>()
  const definitions = selected.map((sd) => definition(sd, profiles, invariants, release, dependencies))
  return [...definitions, ...invariants.values()].join('\n\n') + '\n'
}

function definition(
  sd: Obj,
  profiles: Obj[],
  invariants: Map<string, string>,
  release: Release,
  dependencies: Obj
) {
  const lines: string[] = []
  const emit = (line: string) => lines.push(line)
  const unsupported = (key: string, value: unknown) =>
    emit('// Unsupported ' + key.replace(/[\r\n]/g, ' ') + ' = ' + JSON.stringify(value))
  function extras(obj: Obj, handled: string[], path: string) {
    for (const [key, value] of Object.entries(obj)) {
      if (value !== undefined && !handled.includes(key)) unsupported(path + '.' + key, value)
    }
  }
  function local(url: string) {
    if (typeof url !== 'string') return
    return resolveProfile(url, profiles)
  }
  function ref(url: string) {
    const known = local(url)
    // Retain the imported definition for inherited slice lookup, but refer
    // to package resources by their original canonical URL in FSH.
    if (known && Object.hasOwn(dependencies, known.url)) return known.url
    const canonical = url.endsWith('|' + release) ? url.split('|')[0] : url
    return known ? nameOf(known) : core.exec(canonical)?.[1] ?? url
  }

  const extension = sd.type === 'Extension'
  const name = nameOf(sd)
  emit((extension ? 'Extension: ' : 'Profile: ') + name)
  const parent = sd.baseDefinition || sd.type
  if (token(parent)) emit('Parent: ' + ref(parent))
  else unsupported('baseDefinition', parent)
  if (sd.id && /^[a-zA-Z0-9.-]+$/.test(sd.id)) emit('Id: ' + sd.id)
  else if (sd.id) unsupported('id', sd.id)
  if (sd.name && sd.name !== name) unsupported('name', sd.name)
  if (sd.title) emit('Title: ' + quote(sd.title))
  if (sd.description) emit('Description: ' + quote(sd.description))
  if (extension && sd.context) {
    const contexts: string[] = []
    for (const ctx of list(sd.context)) {
      if (ctx.type === 'element' && token(ctx.expression)) contexts.push(ctx.expression)
      else if (ctx.type === 'fhirpath' && ctx.expression) contexts.push(quote(ctx.expression))
      else {
        unsupported('context', ctx)
        continue
      }
      extras(ctx, ['type', 'expression'], 'context')
    }
    if (contexts.length) emit('Context: ' + contexts.join(', '))
  }
  if (release !== '4.0.1') emit('* ^fhirVersion = #' + release)
  if (token(parent) && parent.includes('|') && ref(parent) !== parent)
    emit('* ^baseDefinition = ' + quote(parent))
  const metadata = [
    'url',
    'version',
    'status',
    'publisher',
    'purpose',
    'copyright',
    'experimental',
    'abstract',
    'date',
  ]
  for (const key of metadata) {
    if (sd[key] == null) continue
    const value = literal(sd[key], key === 'status')
    if (value != null) emit('* ^' + key + ' = ' + value)
    else unsupported(key, sd[key])
  }
  // R5 and R6 extension profiles carry type characteristics on the SD itself.
  // Preserve simple code-valued metadata through an explicit caret assignment.
  if (
    release !== '4.0.1' &&
    Array.isArray(sd.extension) &&
    sd.extension.length &&
    sd.extension.every(
      (item) =>
        typeof item?.url === 'string' && typeof item.valueCode === 'string' && Object.keys(item).length === 2
    )
  ) {
    sd.extension.forEach((item, index) => {
      emit('* ^extension[' + index + '].url = ' + quote(item.url))
      emit('* ^extension[' + index + '].valueCode = ' + code(item.valueCode))
    })
    metadata.push('extension')
  }
  extras(
    sd,
    [
      'resourceType',
      'name',
      'type',
      'kind',
      'derivation',
      'id',
      'title',
      'description',
      'baseDefinition',
      'differential',
      'snapshot',
      'fhirVersion',
      ...(extension ? ['context'] : []),
      ...metadata,
    ],
    'StructureDefinition'
  )
  if (sd.derivation && sd.derivation !== 'constraint') unsupported('derivation', sd.derivation)
  if (sd.differential) extras(sd.differential, ['element'], 'differential')
  if (!sd.differential?.element)
    emit('// No differential elements supplied. Snapshot rules are not exported.')

  const inherited = new Set<string>()
  const visited = new Set([sd.url])
  let base = local(parent || '')
  while (base && !visited.has(base.url)) {
    visited.add(base.url)
    for (const e of list(base.differential?.element)) inherited.add(e.id)
    base = local(base.baseDefinition || '')
  }

  // Parent slicing declarations must precede contains and all rules below a slice.
  const elements: Obj[] = list(sd.differential?.element)
  const elementId = (e: Obj) => e.id || (e.path && e.path + (e.sliceName ? ':' + e.sliceName : ''))
  const depth = (e: Obj) => String(elementId(e)).split(/[.:/]/).length
  for (const e of [...elements].sort((a, b) => depth(a) - depth(b))) {
    const id = elementId(e)
    if (
      typeof id !== 'string' ||
      id.split('.')[0] !== sd.type ||
      !/^[a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_-]+(?:\[x\])?(?::[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*)?)*$/.test(id)
    ) {
      unsupported('element', e)
      continue
    }
    if (e.path && e.path !== id.replace(/:[^.]+/g, '')) unsupported(id + '.path', e.path)
    const path = pathOf(id)
    const rule = (text: string) => emit('* ' + path + ' ' + text)
    const last = id.split('.').at(-1)!
    const slice = last.split(':')[1]
    const declaration = slice && !last.includes('[x]') && !inherited.has(id)
    const types = list(e.type)
    const card = e.min != null || e.max != null
    const ms = e.mustSupport === true ? ' MS' : ''
    const validCard =
      (e.min == null || (Number.isInteger(e.min) && e.min >= 0)) &&
      (e.max == null || /^(\d+|\*)$/.test(e.max))
    if (!validCard) unsupported(id + '.cardinality', { min: e.min, max: e.max })
    if (e.sliceName && e.sliceName !== slice) unsupported(id + '.sliceName', e.sliceName)
    let namedExtension = false
    if (declaration) {
      const parentPath = pathOf(parentId(id))
      const profile =
        types.length === 1 && types[0].code === 'Extension' && types[0].profile?.length === 1
          ? types[0].profile[0]
          : null
      namedExtension = token(profile)
      const entry = (namedExtension ? ref(profile) + ' named ' : '') + label(id)
      if (validCard)
        emit('* ' + parentPath + ' contains ' + entry + ' ' + (e.min ?? 0) + '..' + (e.max ?? '*') + ms)
    } else if (validCard && card) rule((e.min ?? '') + '..' + (e.max ?? '') + ms)
    else if (ms) rule('MS')
    if (e.mustSupport === false) rule('^mustSupport = false')

    if (e.slicing) {
      const s = e.slicing
      list(s.discriminator).forEach((d, i) => {
        const key = '^slicing.discriminator[' + i + ']'
        if (d.type) rule(key + '.type = ' + code(d.type))
        if (d.path) rule(key + '.path = ' + quote(d.path))
        extras(d, ['type', 'path'], id + '.slicing.discriminator[' + i + ']')
      })
      if (s.ordered != null) rule('^slicing.ordered = ' + Boolean(s.ordered))
      if (s.description) rule('^slicing.description = ' + quote(s.description))
      if (s.rules) rule('^slicing.rules = ' + code(s.rules))
      extras(s, ['discriminator', 'rules', 'ordered', 'description'], id + '.slicing')
    }

    const options: string[] = []
    for (const t of types) {
      const profiles = list(t.profile)
      const targets = list(t.targetProfile)
      extras(t, ['code', 'profile', 'targetProfile'], id + '.type')
      if (namedExtension) {
        if (targets.length) unsupported(id + '.type.targetProfile', targets)
        continue
      }
      if (!token(t.code) || ![...profiles, ...targets].every(token)) {
        unsupported(id + '.type', t)
      } else if (targets.length && ['Reference', 'canonical', 'CodeableReference'].includes(t.code)) {
        options.push(t.code + '(' + targets.map(ref).join(' or ') + ')')
        if (profiles.length) unsupported(id + '.type.profile', profiles)
      } else if (targets.length) unsupported(id + '.type', t)
      else options.push(...(profiles.length ? profiles.map(ref) : [t.code]))
    }
    if (options.length) rule('only ' + options.join(' or '))
    // SUSHI resolves a named profile to its bare canonical. Retain explicit
    // version pins after the type selection, including named extensions.
    types.forEach((t, i) => {
      for (const field of ['profile', 'targetProfile']) {
        list(t[field]).forEach((url, j) => {
          if (token(url) && url.includes('|') && ref(url) !== url)
            rule('^type[' + i + '].' + field + '[' + j + '] = ' + quote(url))
        })
      }
    })

    if (e.binding) {
      const b = e.binding
      if (token(b.valueSet) && ['required', 'extensible', 'preferred', 'example'].includes(b.strength)) {
        rule('from ' + b.valueSet + ' (' + b.strength + ')')
        if (b.description) rule('^binding.description = ' + quote(b.description))
        extras(b, ['valueSet', 'strength', 'description'], id + '.binding')
      } else unsupported(id + '.binding', b)
    }
    for (const key of [
      'short',
      'definition',
      'comment',
      'requirements',
      'maxLength',
      'isSummary',
      'isModifier',
      'isModifierReason',
    ]) {
      if (e[key] == null) continue
      const value = literal(e[key])
      if (value != null) rule('^' + key + ' = ' + value)
      else unsupported(id + '.' + key, e[key])
    }
    for (const c of list(e.constraint)) {
      if (!/^[a-zA-Z0-9.-]+$/.test(c.key || '') || !c.human || !['error', 'warning'].includes(c.severity)) {
        unsupported(id + '.constraint', c)
        continue
      }
      const declaration = [
        'Invariant: ' + c.key,
        'Description: ' + quote(c.human),
        'Severity: ' + code(c.severity),
      ]
      if (c.expression) declaration.push('Expression: ' + quote(c.expression))
      if (c.xpath) declaration.push('XPath: ' + quote(c.xpath))
      const text = declaration.join('\n')
      if (invariants.has(c.key) && invariants.get(c.key) !== text) {
        unsupported(id + '.constraint', c)
        continue
      }
      invariants.set(c.key, text)
      emit('* ' + (path === '.' ? '' : path + ' ') + 'obeys ' + c.key)
      extras(
        c,
        ['key', 'human', 'severity', 'expression', 'xpath', ...(c.source === sd.url ? ['source'] : [])],
        id + '.constraint'
      )
    }
    const handled = [
      'id',
      'path',
      'sliceName',
      'min',
      'max',
      'mustSupport',
      'type',
      'slicing',
      'constraint',
      'binding',
      'short',
      'definition',
      'comment',
      'requirements',
      'maxLength',
      'isSummary',
      'isModifier',
      'isModifierReason',
    ]
    for (const [key, value] of Object.entries(e)) {
      if (handled.includes(key)) continue
      if (!/^(fixed|pattern)[A-Z]\w*$/.test(key)) {
        unsupported(id + '.' + key, value)
        continue
      }
      const simple = literal(value, key.endsWith('Code'))
      if (
        simple != null &&
        /^(fixed|pattern)(Base64Binary|Boolean|Canonical|Code|Date|DateTime|Decimal|Id|Instant|Integer|Markdown|Oid|PositiveInt|String|Time|UnsignedInt|Uri|Url|Uuid)$/.test(
          key
        )
      ) {
        const choice = path.endsWith('[x]')
        if (choice) rule('^' + key + ' = ' + simple)
        else rule('= ' + simple + (key.startsWith('fixed') ? ' (exactly)' : ''))
      } else if (
        /^(fixed|pattern)(Coding|CodeableConcept|CodeableReference|Quantity|Identifier|Reference)$/.test(key)
      ) {
        const rules = complexValue(key, value)
        if (rules) rules.forEach(rule)
        else unsupported(id + '.' + key, value)
      } else unsupported(id + '.' + key, value)
    }
  }

  return lines.join('\n')
}

// Caret rules retain the type, repeats and display/text of complex fixed values.
function complexValue(key: string, value: any): string[] | undefined {
  if (value && typeof value === 'object') {
    const rules: string[] = []
    for (const [field, child] of Object.entries(value)) {
      if (!Array.isArray(value) && !/^[a-zA-Z][a-zA-Z0-9]*$/.test(field)) return
      const nested = complexValue(key + (Array.isArray(value) ? '[' + field + ']' : '.' + field), child)
      if (!nested) return
      rules.push(...nested)
    }
    return rules.length ? rules : undefined
  }
  const text = literal(value, /\.(code|use|comparator)$/.test(key))
  return text == null ? undefined : ['^' + key + ' = ' + text]
}
