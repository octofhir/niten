import { label, parent as parentId, resolveProfile } from '../../profile/@x/fsh.ts'
import { releaseOf, type Release } from '../../../shared/fhir/index.ts'

// Export only differential rules. Keep unsupported input visible in single-line
// comments so an editor can show exactly what still needs manual translation.
type Obj = Record<string, any>
export type FSHIssue = { url: string; id: string; field: string; value: unknown }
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
const referenceTypes = ['Reference', 'canonical', 'CodeableReference']
const elementFields = [
  'short',
  'definition',
  'comment',
  'requirements',
  'meaningWhenMissing',
  'orderMeaning',
  'label',
  'sliceIsConstraining',
  'maxLength',
  'isSummary',
  'isModifier',
  'isModifierReason',
]

function literal(value: unknown, isCode = false) {
  if (typeof value === 'string') return isCode ? code(value) : quote(value)
  if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)))
    return String(value)
  return undefined
}

// FSH uses square brackets for named slices. A type slice such as
// value[x]:valueQuantity is accessed as valueQuantity.
export function pathOf(id: string) {
  return (
    id
      .split('.')
      .slice(1)
      .map((segment) => {
        const [base, slice] = segment.split(':')
        if (!slice) return base
        if (base.endsWith('[x]') && slice.startsWith(base.slice(0, -3))) {
          const [choice, ...rest] = slice.split('/')
          return choice + rest.map((part) => '[' + part + ']').join('')
        }
        return base + '[' + slice.split('/').join('][') + ']'
      })
      .join('.') || '.'
  )
}

export function toFSH(sd: any, profiles: any[], dependencies: Obj = {}): string {
  return serialize([sd], profiles, dependencies).text
}

export function projectFSH(profiles: Obj[], dependencies: Obj = {}): string {
  return reviewFSH(profiles, dependencies).text
}

export function reviewFSH(profiles: Obj[], dependencies: Obj = {}, url?: string) {
  const selected = profiles.filter((p) =>
    url === undefined ? !Object.hasOwn(dependencies, p.url) : p.url === url
  )
  if (url !== undefined && !selected.length) throw Error('Profile not found: ' + url)
  return serialize(selected, profiles, dependencies)
}

// Invariant declarations share a namespace across the whole FSH input.
function serialize(selected: Obj[], profiles: Obj[], dependencies: Obj) {
  const release = releaseOf([...selected, ...profiles])
  const invariants = new Map<string, string>()
  const issues: FSHIssue[] = []
  const definitions = selected.map((sd) =>
    definition(sd, profiles, invariants, release, dependencies, issues)
  )
  return { text: [...definitions, ...invariants.values()].join('\n\n') + '\n', issues }
}

function definition(
  sd: Obj,
  profiles: Obj[],
  invariants: Map<string, string>,
  release: Release,
  dependencies: Obj,
  issues: FSHIssue[]
) {
  const lines: string[] = []
  const emit = (line: string) => lines.push(line)
  let currentId = sd.type
  function unsupported(key: string, value: unknown) {
    const field = key.startsWith(currentId + '.')
      ? key.slice(currentId.length + 1)
      : key.replace(/^StructureDefinition\./, '')
    issues.push({ url: sd.url, id: currentId, field, value })
    emit('// Unsupported ' + key.replace(/[\r\n]/g, ' ') + ' = ' + JSON.stringify(value))
  }
  function caret(key: string, value: unknown, prefix = '') {
    const rules = complexValue(key, value)
    if (!rules) unsupported((prefix ? currentId : 'StructureDefinition') + '.' + key, value)
    else for (const rule of rules) emit('* ' + prefix + rule)
  }
  function extras(obj: Obj, handled: string[], path: string) {
    for (const [key, value] of Object.entries(obj)) {
      if (value !== undefined && !handled.includes(key)) unsupported(path + '.' + key, value)
    }
  }
  function records(key: string, value: unknown): Obj[] {
    if (value === undefined) return []
    if (
      !Array.isArray(value) ||
      value.some((item) => !item || typeof item !== 'object' || Array.isArray(item))
    ) {
      unsupported(key, value)
      return []
    }
    return value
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
  const contexts = extension ? records('context', sd.context) : []
  const contextCaret = contexts.some(
    (ctx) => ctx.type === 'extension' || (ctx.type === 'element' && !token(ctx.expression))
  )
  if (!contextCaret) {
    const expressions: string[] = []
    for (const ctx of contexts) {
      if (ctx.type === 'element' && token(ctx.expression)) expressions.push(ctx.expression)
      else if (ctx.type === 'fhirpath' && ctx.expression) expressions.push(quote(ctx.expression))
      else {
        unsupported('context', ctx)
        continue
      }
      extras(ctx, ['type', 'expression'], 'context')
    }
    if (expressions.length) emit('Context: ' + expressions.join(', '))
  }
  if (contextCaret) caret('context', sd.context)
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
  // Some SUSHI versions accept newer fields such as copyrightLabel and
  // mustHaveValue but omits them from JSON. Keep them visible as issues.
  for (const key of [
    'language',
    'extension',
    'identifier',
    'contact',
    'useContext',
    'jurisdiction',
    'keyword',
    'mapping',
    ...(extension ? ['contextInvariant'] : []),
  ]) {
    if (sd[key] == null) continue
    caret(key, sd[key])
    metadata.push(key)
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
  if (sd.kind && sd.kind !== (extension ? 'complex-type' : 'resource')) unsupported('kind', sd.kind)
  if (sd.differential) extras(sd.differential, ['element'], 'differential')
  if (!sd.differential?.element) {
    emit('// No differential elements supplied. Snapshot rules are not exported.')
    if (sd.snapshot) unsupported('snapshot', sd.snapshot)
  }

  const inherited = new Set<string>()
  const visited = new Set([sd.url])
  let base = local(parent || '')
  while (base && !visited.has(base.url)) {
    visited.add(base.url)
    for (const e of list(base.differential?.element)) if (e?.id) inherited.add(e.id)
    base = local(base.baseDefinition || '')
  }

  // Parent slicing declarations must precede contains and all rules below a slice.
  const elements = records('differential.element', sd.differential?.element)
  const elementId = (e: Obj) => e.id || (e.path && e.path + (e.sliceName ? ':' + e.sliceName : ''))
  const depth = (e: Obj) => String(elementId(e)).split(/[.:/]/).length
  // SUSHI captures the shared child's flags when it materializes a slice
  // child. Set the slice-specific MS first to retain both explicit rules.
  const slicedMS = new Set<string>()
  const deferredMS: string[] = []
  for (const e of elements) {
    if (e.mustSupport !== true) continue
    let id = String(elementId(e))
    while (id.includes(':')) {
      const start = Math.max(id.lastIndexOf(':'), id.lastIndexOf('/'))
      const end = id.indexOf('.', start)
      id = id.slice(0, start) + (end < 0 ? '' : id.slice(end))
      slicedMS.add(id)
    }
  }
  for (const e of [...elements].sort((a, b) => depth(a) - depth(b))) {
    const id = elementId(e)
    currentId = typeof id === 'string' && id.length ? id : sd.type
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
    const declaration = slice && (!last.includes('[x]') || slice.includes('/')) && !inherited.has(id)
    const types = records(id + '.type', e.type)
    const card = e.min != null || e.max != null
    const defer = e.mustSupport === true && slicedMS.has(id)
    const ms = e.mustSupport === true && !defer ? ' MS' : ''
    if (defer) deferredMS.push('* ' + path + ' MS')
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
    if (e.mustSupport != null && typeof e.mustSupport !== 'boolean')
      unsupported(id + '.mustSupport', e.mustSupport)

    if (e.slicing && typeof e.slicing === 'object' && !Array.isArray(e.slicing)) {
      const s = e.slicing
      records(id + '.slicing.discriminator', s.discriminator).forEach((d, i) => {
        const key = '^slicing.discriminator[' + i + ']'
        if (!d.type || !d.path) return unsupported(id + '.slicing.discriminator[' + i + ']', d)
        rule(key + '.type = ' + code(d.type))
        rule(key + '.path = ' + quote(d.path))
        extras(d, ['type', 'path'], id + '.slicing.discriminator[' + i + ']')
      })
      if (typeof s.ordered === 'boolean') rule('^slicing.ordered = ' + s.ordered)
      else if (s.ordered != null) unsupported(id + '.slicing.ordered', s.ordered)
      if (s.description) rule('^slicing.description = ' + quote(s.description))
      if (s.rules) rule('^slicing.rules = ' + code(s.rules))
      extras(s, ['discriminator', 'rules', 'ordered', 'description'], id + '.slicing')
    } else if (e.slicing !== undefined) unsupported(id + '.slicing', e.slicing)

    const options: string[] = []
    for (const t of types) {
      const profiles = list(t.profile)
      const targets = list(t.targetProfile)
      const fields = ['extension']
      if (referenceTypes.includes(t.code)) fields.push('aggregation', 'versioning')
      for (const key of ['profile', 'targetProfile'])
        if (t[key] != null && !Array.isArray(t[key])) unsupported(id + '.type.' + key, t[key])
      extras(t, ['code', 'profile', 'targetProfile', ...fields], id + '.type')
      if (namedExtension) {
        if (targets.length) unsupported(id + '.type.targetProfile', targets)
        continue
      }
      if (!token(t.code) || ![...profiles, ...targets].every(token)) {
        unsupported(id + '.type', t)
      } else if (targets.length && referenceTypes.includes(t.code)) {
        options.push(t.code + '(' + targets.map(ref).join(' or ') + ')')
        if (profiles.length) unsupported(id + '.type.profile', profiles)
      } else if (targets.length) unsupported(id + '.type', t)
      else options.push(...(profiles.length ? profiles.map(ref) : [t.code]))
    }
    if (options.length) rule('only ' + options.join(' or '))
    // SUSHI resolves a named profile to its bare canonical. Retain explicit
    // version pins after the type selection, including named extensions.
    types.forEach((t, i) => {
      for (const key of ['extension', 'aggregation', 'versioning']) {
        if (t[key] === undefined) continue
        if (key !== 'extension' && !referenceTypes.includes(t.code)) continue
        caret('type[' + i + '].' + key, t[key], path + ' ')
      }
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
        const fields = release === '4.0.1' ? ['extension'] : ['extension', 'additional']
        for (const key of fields) if (b[key] != null) caret('binding.' + key, b[key], path + ' ')
        extras(b, ['valueSet', 'strength', 'description', ...fields], id + '.binding')
      } else unsupported(id + '.binding', b)
    }
    for (const key of elementFields) {
      if (e[key] == null) continue
      const value = literal(e[key])
      if (value != null) rule('^' + key + ' = ' + value)
      else unsupported(id + '.' + key, e[key])
    }
    for (const c of records(id + '.constraint', e.constraint)) {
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
      ...elementFields,
    ]
    for (const [key, value] of Object.entries(e)) {
      if (handled.includes(key)) continue
      if (
        ['extension', 'mapping', 'example', 'code', 'condition'].includes(key) ||
        (key === 'alias' &&
          Array.isArray(value) &&
          value.every((a) => typeof a === 'string' && !/[\r\n]/.test(a))) ||
        /^(minValue|maxValue)(Date|DateTime|Instant|Time|Decimal|Integer|PositiveInt|UnsignedInt|Quantity)$/.test(
          key
        ) ||
        (release !== '4.0.1' && ['minValueInteger64', 'maxValueInteger64'].includes(key))
      ) {
        caret(key, value, path + ' ')
        continue
      }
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

  return [...lines, ...deferredMS.reverse()].join('\n')
}

// Caret rules retain repeats and nested values. A code requires # syntax,
// including code-valued properties of common metadata and extensions.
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
  const isCode =
    /(^|\.)(code|use|comparator|language|valueCode|versioning)$/.test(key) ||
    /\.aggregation\[\d+\]$/.test(key) ||
    /\.telecom\[\d+\]\.system$/.test(key) ||
    /^context\[\d+\]\.type$/.test(key) ||
    /^binding\.additional\[\d+\]\.purpose$/.test(key)
  const text = literal(value, isCode)
  return text == null ? undefined : ['^' + key + ' = ' + text]
}
