import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import core from '../src/core.json' with { type: 'json' }
import { entries, lineage, model, ordered, parent, problems, rule, setRule } from '../src/model.ts'
import { toFSH } from '../src/fsh.ts'
import { checkChanges, fields } from '../src/agentFields.ts'

export const inputLimit = 8 * 1024 * 1024
const enginePath = fileURLToPath(
  new URL(
    '../engine/target/debug/niten-engine' + (process.platform === 'win32' ? '.exe' : ''),
    import.meta.url
  )
)
const workspace = {
  type: 'object',
  description: 'Inline Niten v1 workspace. Supply all parent profiles.',
  required: ['niten', 'profiles', 'samples'],
  properties: {
    niten: { const: 1 },
    profiles: { type: 'array', items: { type: 'object' }, minItems: 1 },
    samples: { type: 'object', description: 'Map of canonical URLs to example arrays.' },
    terminology: { type: 'array', items: { type: 'object' } },
  },
}
const target = { workspace, url: { type: 'string', description: 'Unversioned canonical profile URL.' } }
const id = { type: 'string', description: 'ElementDefinition.id, e.g. Patient.name.family.' }

function tool(name, description, properties, required = Object.keys(properties)) {
  return {
    name: 'niten_' + name,
    description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }
}

export const tools = [
  tool('describe', 'Describe Niten commands, limits and input schemas.', {}),
  tool('list', 'List profiles, rule counts and workspace revision without returning examples.', {
    workspace,
  }),
  tool(
    'inspect',
    'Inspect a profile or one element, including inherited and local rules.',
    { ...target, id },
    ['workspace', 'url']
  ),
  tool(
    'diff',
    'Compare local rules to inheritance, or compare the differential to another workspace.',
    { ...target, other: workspace },
    ['workspace', 'url']
  ),
  tool(
    'edit',
    'Preview one differential edit. Apply returns a new workspace only with the expected source revision. No files are written.',
    {
      ...target,
      id,
      changes: {
        type: 'object',
        description: 'Use null to clear a local field.',
        properties: fields,
        additionalProperties: false,
        minProperties: 1,
      },
      apply: { type: 'boolean', default: false },
      expectedRevision: {
        type: 'string',
        description: 'Source workspace SHA-256 from preview. Required for apply.',
      },
    },
    ['workspace', 'url', 'id', 'changes']
  ),
  tool('export', 'Return a StructureDefinition, FSH text or a FHIRSchema for a profile.', {
    ...target,
    format: { type: 'string', enum: ['sd', 'fsh', 'fhirschema'] },
  }),
  tool(
    'validate',
    'Check examples against the profile and its parent offline. Inspect incomplete and warnings even when valid is true.',
    {
      ...target,
      examples: {
        type: 'array',
        items: { type: 'object' },
        maxItems: 50,
        description: 'Overrides workspace samples for this profile.',
      },
    },
    ['workspace', 'url']
  ),
]

function check(ok, message, code = 'invalid_input') {
  if (!ok) throw Object.assign(new Error(message), { code })
}
const object = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)
const canonical = (url) => typeof url === 'string' && /^https?:\/\/[^\s|#]+$/.test(url)
const coreUrls = new Set(Object.values(core).map((sd) => sd.url))
const examplesOK = (xs) => Array.isArray(xs) && xs.length <= 50 && xs.every(object)
const validId = (sd, id) =>
  typeof id === 'string' &&
  id.length < 600 &&
  (id === sd.type || id.startsWith(sd.type + '.')) &&
  id.split('.').length < 45

// Include the entire source, even parent definitions, examples and terminology.
// Changing JSON indentation or object key order should not invalidate a preview.
function revision(value) {
  const text = JSON.stringify(value, (_, obj) =>
    object(obj)
      ? Object.fromEntries(
          Object.keys(obj)
            .sort()
            .map((k) => [k, obj[k]])
        )
      : obj
  )
  return createHash('sha256').update(text).digest('hex')
}

function readWorkspace(w) {
  check(
    object(w) &&
      w.niten === 1 &&
      Array.isArray(w.profiles) &&
      w.profiles.length > 0 &&
      object(w.samples) &&
      Object.values(w.samples).every(examplesOK),
    'Expected a Niten v1 workspace with profiles and samples.'
  )
  check(w.terminology === undefined || Array.isArray(w.terminology), 'terminology must be an array.')
  const terms = new Set()
  for (const t of w.terminology ?? []) {
    check(
      ['ValueSet', 'CodeSystem'].includes(t?.resourceType) && canonical(t.url),
      'Expected a ValueSet or CodeSystem with a canonical URL.'
    )
    const key = t.resourceType + ' ' + t.url
    check(!terms.has(key), 'Duplicate terminology resource.')
    terms.add(key)
  }
  const profiles = new Map()
  const names = new Set()
  for (const p of w.profiles) {
    check(
      p?.resourceType === 'StructureDefinition' &&
        p.derivation === 'constraint' &&
        (!p.fhirVersion || /^4\.0\./.test(p.fhirVersion)) &&
        typeof p.type === 'string' &&
        Object.hasOwn(core, p.type) &&
        (core[p.type].kind === 'resource' || p.type === 'Extension') &&
        typeof p.baseDefinition === 'string' &&
        canonical(p.url) &&
        typeof p.name === 'string' &&
        /^[A-Z][a-zA-Z0-9_]{0,253}$/.test(p.name) &&
        p.id &&
        p.status &&
        Array.isArray(p.differential?.element),
      'Expected an R4 resource or extension constraint with a differential.'
    )
    check(
      !profiles.has(p.url) && !names.has(p.name) && !coreUrls.has(p.url),
      'Duplicate profile name or URL.'
    )
    profiles.set(p.url, p)
    names.add(p.name)
    const ids = new Set()
    for (const e of entries(p)) {
      check(
        validId(p, e?.id) && typeof e.path === 'string' && !ids.has(e.id),
        'Invalid or duplicate element ID.'
      )
      check(
        (e.binding === undefined || object(e.binding)) &&
          (e.constraint === undefined || (Array.isArray(e.constraint) && e.constraint.every(object))),
        'Expected an element binding object and an array of constraint objects when present.'
      )
      ids.add(e.id)
    }
  }
  const verified = new Set()
  for (let p of w.profiles) {
    const chain = new Set()
    while (!verified.has(p.url)) {
      check(!chain.has(p.url), 'Circular profile inheritance.')
      chain.add(p.url)
      const [base, version] = p.baseDefinition.split('|')
      if (base === core[p.type].url && (!version || version === '4.0.1')) break
      const q = profiles.get(base)
      check(
        q?.type === p.type && (!version || q.version === version),
        'Missing or incompatible base profile.'
      )
      p = q
    }
    for (const url of chain) verified.add(url)
  }
  return w
}

function selected(w, url) {
  const p = w.profiles.find((x) => x.url === url)
  check(p, 'Profile URL not found.', 'not_found')
  return p
}

function inspect(w, sd, id) {
  const open = []
  check(validId(sd, id), 'Expected a qualified element ID for the selected profile.')
  for (let k = id; k && k !== sd.type; k = parent(k)) open.push(k)
  const m = model(sd, w.profiles, core, open)
  check(m.elements.has(id), 'Unknown element ID.', 'not_found')
  return {
    id,
    inherited: m.base(id),
    local: m.local.get(id) ?? null,
    effective: m.elements.get(id),
    children: m.children.get(id) ?? [],
    lineage: m.chain.map((p) => p.url),
    issues: problems(sd, m),
  }
}

function diff(w, sd, other) {
  if (other === undefined) {
    const m = model(sd, w.profiles, core, [])
    const changes = entries(sd).map((e) => {
      const fields = Object.keys(e).filter((k) => k !== 'id' && k !== 'path')
      return {
        id: e.id,
        fields: fields.map((k) => ({ field: k, inherited: m.base(e.id)[k] ?? null, local: e[k] })),
      }
    })
    return { comparison: 'inherited', changes }
  }
  const next = selected(readWorkspace(other), sd.url)
  const before = new Map(entries(sd).map((e) => [e.id, e]))
  const after = new Map(entries(next).map((e) => [e.id, e]))
  const ids = new Set([...before.keys(), ...after.keys()])
  return {
    comparison: 'differentials',
    otherRevision: revision(other),
    changes: [...ids]
      .filter((id) => !isDeepStrictEqual(before.get(id), after.get(id)))
      .map((id) => ({ id, before: before.get(id) ?? null, after: after.get(id) ?? null })),
  }
}

function edit(w, sd, source, { id, changes, apply = false, expectedRevision }) {
  check(typeof apply === 'boolean', 'apply must be a boolean.')
  check(!apply || expectedRevision !== undefined, 'An expectedRevision from preview is required to apply.')
  check(
    expectedRevision === undefined || expectedRevision === source,
    'The source workspace has changed. Preview again.',
    'revision_conflict'
  )
  checkChanges(changes, sd.url)
  const before = inspect(w, sd, id)
  const next = structuredClone(w)
  const target = selected(next, sd.url)
  setRule(target, id, structuredClone(changes))
  const after = rule(target, id) ?? null
  const changed = !isDeepStrictEqual(before.local, after)
  const issues = []
  const droppedSnapshots = []
  for (const p of next.profiles) {
    if (!lineage(p, next.profiles).includes(target)) continue
    if (changed && selected(w, p.url).snapshot) {
      delete p.snapshot
      droppedSnapshots.push(p.url)
    }
    for (const issue of problems(p, model(p, next.profiles, core, []))) {
      issues.push({ url: p.url, ...issue })
    }
  }
  check(
    !apply || !issues.length,
    'Resolve the profile issues shown by preview before applying.',
    'invalid_edit'
  )
  const result = changed ? next : w
  return {
    id,
    before: before.local,
    after,
    changed,
    issues,
    droppedSnapshots,
    applied: apply,
    nextRevision: revision(result),
    ...(apply ? { workspace: result } : {}),
  }
}

// Keep browser-only settings (particularly txServer) out of the engine request.
export function engineRequest(w, url, examples) {
  check(examplesOK(examples), 'Expected up to 50 example objects.')
  const profiles = w.profiles.map((p) => ordered(p, w.profiles, core))
  return { profiles, url, examples, terminology: w.terminology ?? [] }
}

function engine(w, url, examples) {
  const proc = spawnSync(enginePath, [], {
    input: JSON.stringify(engineRequest(w, url, examples)),
    timeout: 12000,
    killSignal: 'SIGKILL',
    maxBuffer: 12 * 1024 * 1024,
    encoding: 'utf8',
  })
  check(
    proc.error?.code !== 'ENOENT',
    'Build the local Rust engine first. See docs/agents.md.',
    'engine_missing'
  )
  check(proc.status === 0, 'The local engine failed or exceeded its limits.', 'engine_failed')
  const data = JSON.parse(proc.stdout)
  check(!data.error, data.error, 'engine_error')
  check(
    object(data.schema) &&
      data.results?.length === examples.length &&
      data.baseValidity?.length === examples.length,
    'Incomplete response from the local engine.',
    'engine_failed'
  )
  return data
}

export function run(command, args) {
  const descriptor = tools.find((t) => t.name === 'niten_' + command)
  check(descriptor, 'Unknown command. Use describe.', 'unknown_command')
  const { required, properties } = descriptor.inputSchema
  check(
    object(args) &&
      required.every((k) => Object.hasOwn(args, k)) &&
      Object.keys(args).every((k) => Object.hasOwn(properties, k)),
    'Unexpected or missing arguments for ' + command + '.'
  )
  if (command === 'describe')
    return { fhirVersion: '4.0.1', transport: 'stdio', offline: true, writes: false, inputLimit, tools }
  const w = readWorkspace(args.workspace)
  const source = revision(w)
  if (command === 'list')
    return {
      revision: source,
      profiles: w.profiles.map((p) => ({
        name: p.name,
        url: p.url,
        type: p.type,
        baseDefinition: p.baseDefinition,
        rules: entries(p).length,
        samples: w.samples[p.url]?.length ?? 0,
      })),
      terminologyCount: w.terminology?.length ?? 0,
    }
  const sd = selected(w, args.url)
  const meta = { revision: source, url: sd.url }
  if (command === 'inspect') return { ...meta, ...inspect(w, sd, args.id === undefined ? sd.type : args.id) }
  if (command === 'diff') return { ...meta, ...diff(w, sd, args.other) }
  if (command === 'edit') return { ...meta, ...edit(w, sd, source, args) }
  if (command === 'validate') {
    const examples = args.examples === undefined ? (w.samples[sd.url] ?? []) : args.examples
    return { ...meta, ...engine(w, sd.url, examples) }
  }
  const { format } = args
  check(properties.format.enum.includes(format), 'Choose sd, fsh or fhirschema.')
  const profile = ordered(sd, w.profiles, core)
  const content =
    format === 'sd' ? profile : format === 'fsh' ? toFSH(profile, w.profiles) : engine(w, sd.url, []).schema
  return { ...meta, format, content }
}
