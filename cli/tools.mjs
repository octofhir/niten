import { compare } from './compare.mjs'
import { validateMap, translateMap } from '../src/conceptMap.ts'
import { buildGuide } from './guide.mjs'
import { snapshot } from './snapshot.mjs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { entries, lineage, model, ordered, parent, problems, rule, setRule } from '../src/model.ts'
import { reviewFSH } from '../src/fsh.ts'
import { checkChanges, fields } from '../src/agentFields.ts'
import { releaseOf, releases } from '../src/releases.ts'
import { validDependencies } from '../src/dependencies.mjs'

// Load only the selected bundled catalogue. The CLI and MCP share the
// module cache, while the selected release belongs to each request.
const require = createRequire(import.meta.url)
const catalogues = {
  '4.0.1': () => require('../src/core.json'),
  '5.0.0': () => require('../src/core-r5.json'),
  '6.0.0-ballot5': () => require('../src/core-r6.json'),
}

function catalogue(profiles) {
  let fhirVersion
  try {
    fhirVersion = releaseOf(profiles)
  } catch (error) {
    check(false, error.message)
  }
  return { fhirVersion, core: catalogues[fhirVersion]() }
}

export const inputLimit = 8 * 1024 * 1024
const projectLimits = { profiles: 50, examples: 250, timeoutMs: 30000, workerTimeoutMs: 12000 }
const enginePath = process.env.NITEN_ENGINE || fileURLToPath(
  new URL(
    '../engine/target/debug/niten-engine' + (process.platform === 'win32' ? '.exe' : ''),
    import.meta.url
  )
)
const guideSchema = {
  type: 'object',
  required: ['packageId', 'version', 'canonical', 'title'],
  properties: {
    packageId: { type: 'string' },
    version: { type: 'string' },
    canonical: { type: 'string' },
    title: { type: 'string' },
    description: { type: 'string' },
    pages: {
      type: 'array',
      maxItems: 100,
      description:
        'Preorder. Start with index at depth 0. Nested pages have depth 1–5 and unique lowercase slugs.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['slug', 'title', 'depth', 'body'],
        properties: {
          slug: { type: 'string' },
          title: { type: 'string' },
          depth: { type: 'integer', minimum: 0, maximum: 5 },
          body: { type: 'string' },
        },
      },
    },
    packages: { type: 'object', additionalProperties: { type: 'string' } },
    publisher: { type: 'string' },
    terminology: { type: 'array', items: { type: 'string' } },
  },
}
const workspace = {
  type: 'object',
  description:
    'Inline Niten v1 workspace. Include all parents and use one FHIR release. Missing fhirVersion means R4.',
  required: ['niten', 'profiles', 'samples'],
  properties: {
    niten: { const: 1 },
    guide: guideSchema,
    profiles: { type: 'array', items: { type: 'object' }, minItems: 1 },
    samples: { type: 'object', description: 'Map of canonical URLs to example arrays.' },
    terminology: { type: 'array', items: { type: 'object' } },
    dependencies: {
      type: 'object',
      description: 'Read-only profiles keyed by their canonical URLs. Include these definitions in profiles.',
      additionalProperties: {
        type: 'object',
        required: ['name', 'version', 'core'],
        properties: {
          name: { type: 'string', minLength: 1 },
          version: { type: 'string', minLength: 1 },
          core: { type: 'boolean' },
        },
      },
    },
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
  tool(
    'translate',
    'Look up explicit ConceptMap rows offline. Includes negative and unmapped assertions. Inspect each relationship before using a target.',
    {
      workspace,
      url: { type: 'string' },
      system: { type: 'string' },
      code: { type: 'string' },
      target: { type: 'string' },
      language: { type: 'string' },
    },
    ['workspace', 'url', 'system', 'code']
  ),
  tool(
    'expand',
    'Preview an offline ValueSet composition. Returns total and up to 500 members. Requires local or embedded complete code systems.',
    { workspace, url: { type: 'string', description: 'ValueSet canonical URL with optional |version.' } }
  ),
  tool(
    'package',
    'Build an offline IG archive with snapshots and explicitly selected terminology. Use workspace.guide or pass guide. Use check for a dry run with resource counts and example verdicts. Use [[page:slug]] or [[resource:canonical]] in page bodies. site (static ZIP), tgz and html return contentBase64 and sha256.',
    {
      workspace,
      guide: guideSchema,
      examples: {
        type: 'array',
        maxItems: projectLimits.examples,
        description: 'Opt in to exporting these synthetic samples for this build only. Index is zero-based.',
        items: {
          type: 'object',
          required: ['url', 'index'],
          additionalProperties: false,
          properties: { url: { type: 'string' }, index: { type: 'integer', minimum: 0 } },
        },
      },
      format: { type: 'string', enum: ['tgz', 'html', 'site', 'check'] },
    },
    ['workspace']
  ),
  tool('describe', 'Describe Niten commands, limits and input schemas.', {}),
  tool('list', 'List profiles, rule counts and workspace revision without returning examples.', {
    workspace,
  }),
  tool(
    'check-project',
    'Check all workspace profiles and saved examples offline. Returns counts and statuses without examples or schemas. Inspect ok before accepting the project.',
    { workspace }
  ),
  tool(
    'inspect',
    'Inspect a profile or one element, including inherited and local rules.',
    { ...target, id },
    ['workspace', 'url']
  ),
  tool(
    'compare',
    'Compare effective rules and declarations for one canonical URL from workspace to other. Recheck identical examples offline on both sides. Diagnostics may contain sensitive text.',
    { ...target, other: workspace, examplesFrom: { type: 'string', enum: ['both', 'before', 'after'] } },
    ['workspace', 'other', 'url']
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
    format: { type: 'string', enum: ['sd', 'fsh', 'fhirschema', 'snapshot'] },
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
  check(
    validDependencies(w.profiles, w.dependencies),
    'Invalid package dependencies. Put a local profile first and supply each pinned profile, package name, version and core flag.'
  )
  const { core, fhirVersion } = catalogue(w.profiles)
  const coreUrls = new Set(Object.values(core).map((sd) => sd.url))
  const terms = new Set()
  for (const t of w.terminology ?? []) {
    check(
      ['ValueSet', 'CodeSystem', 'ConceptMap'].includes(t?.resourceType) && canonical(t.url),
      'Expected a ValueSet, CodeSystem or ConceptMap with a canonical URL.'
    )
    if (t.resourceType === 'ConceptMap') validateMap(t, fhirVersion === '4.0.1')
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
        typeof p.type === 'string' &&
        Object.hasOwn(core, p.type) &&
        (core[p.type].kind === 'resource' || p.type === 'Extension') &&
        typeof p.baseDefinition === 'string' &&
        canonical(p.url) &&
        typeof p.name === 'string' &&
        (w.dependencies?.[p.url] ? p.name.trim() : /^[A-Z][a-zA-Z0-9_]{0,253}$/.test(p.name)) &&
        p.id &&
        p.status &&
        Array.isArray(p.differential?.element),
      'Expected a FHIR ' + fhirVersion + ' resource or extension constraint with a differential.'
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
      if (base === core[p.type].url && (!version || version === fhirVersion)) break
      const q = profiles.get(base)
      check(
        q?.type === p.type && (!version || q.version === version),
        'Missing or incompatible base profile.'
      )
      p = q
    }
    for (const url of chain) verified.add(url)
  }
  return { w, core, fhirVersion }
}

function selected(w, url) {
  const p = w.profiles.find((x) => x.url === url)
  check(p, 'Profile URL not found.', 'not_found')
  return p
}

function packageInfo(w, url) {
  const dependency = w.dependencies?.[url]
  if (!dependency) return {}
  const { name, version, core } = dependency
  return { readOnly: true, dependency: { name, version, core } }
}

function inspect(w, sd, id, core) {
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

function diff(w, sd, other, core) {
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
  const comparison = readWorkspace(other)
  check(comparison.fhirVersion === releaseOf(w.profiles), 'Compare workspaces from the same FHIR release.')
  const next = selected(comparison.w, sd.url)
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

function edit(w, sd, source, { id, changes, apply = false, expectedRevision }, core) {
  check(!w.dependencies?.[sd.url], 'Package profiles are read-only. Edit a local child profile.', 'read_only')
  check(typeof apply === 'boolean', 'apply must be a boolean.')
  check(!apply || expectedRevision !== undefined, 'An expectedRevision from preview is required to apply.')
  check(
    expectedRevision === undefined || expectedRevision === source,
    'The source workspace has changed. Preview again.',
    'revision_conflict'
  )
  checkChanges(changes, sd.url)
  const before = inspect(w, sd, id, core)
  const next = structuredClone(w)
  const target = selected(next, sd.url)
  setRule(target, id, structuredClone(changes))
  const after = rule(target, id) ?? null
  const changed = !isDeepStrictEqual(before.local, after)
  const issues = []
  const droppedSnapshots = []
  for (const p of next.profiles) {
    if (next.dependencies?.[p.url]) continue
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
  const { core, fhirVersion } = catalogue(w.profiles)
  const profiles = w.profiles
    .filter((p) => w.dependencies?.[p.url]?.core !== true)
    .map((p) => {
      const sd = ordered(p, w.profiles, core)
      sd.fhirVersion ??= fhirVersion
      return sd
    })
  return {
    profiles,
    url,
    examples,
    terminology: (w.terminology ?? []).filter((r) => r.resourceType !== 'ConceptMap'),
  }
}

function engine(w, url, examples) {
  return runEngine(engineRequest(w, url, examples))
}

function runEngine(request, deadline) {
  const input = JSON.stringify(request)
  const timeout = deadline === undefined ? projectLimits.workerTimeoutMs : remaining(deadline)
  const proc = spawnSync(enginePath, [], {
    input,
    timeout,
    killSignal: 'SIGKILL',
    maxBuffer: 12 * 1024 * 1024,
    encoding: 'utf8',
  })
  check(
    proc.error?.code !== 'ENOENT',
    'Build the local Rust engine first. See docs/agents.md.',
    'engine_missing'
  )
  check(proc.error?.code !== 'ETIMEDOUT', 'The validation worker timed out.', 'engine_timeout')
  check(proc.status === 0, 'The local engine failed or exceeded its limits.', 'engine_failed')
  const data = JSON.parse(proc.stdout)
  check(
    !data.error,
    deadline === undefined ? data.error : 'Project validation failed. Use validate for details.',
    'engine_error'
  )
  if (request.expand) {
    check(
      Number.isSafeInteger(data.total) &&
        data.total >= 0 &&
        Array.isArray(data.members) &&
        data.members.length === Math.min(data.total, 500),
      'Incomplete local expansion. Rebuild the engine.',
      'engine_failed'
    )
    return { total: data.total, members: data.members }
  }
  check(
    object(data.schema) &&
      Array.isArray(data.results) &&
      data.results.length === request.examples.length &&
      data.baseValidity?.length === request.examples.length,
    'Incomplete response from the local engine.',
    'engine_failed'
  )
  return data
}

function remaining(deadline) {
  const ms = Math.floor(deadline - performance.now())
  check(ms > 0, 'Project validation timed out.', 'project_timeout')
  return Math.min(ms, projectLimits.workerTimeoutMs)
}

function projectStatus(counts) {
  if (counts.errors || counts.failed) return 'errors'
  if (counts.incomplete) return 'incomplete'
  if (counts.unchecked) return 'unchecked'
  if (counts.examples === 0) return 'dependency'
  return counts.warnings ? 'warnings' : 'passed'
}

function checkProject(w, source, deadline, core) {
  const urls = new Set(w.profiles.map((p) => p.url))
  let count = 0
  for (const [url, samples] of Object.entries(w.samples)) {
    check(urls.has(url) || !samples.length, 'Examples refer to a missing profile.')
    count += samples.length
  }
  check(count <= projectLimits.examples, 'Too many project examples. See describe.', 'project_limit')
  const totals = {
    examples: 0,
    passed: 0,
    failed: 0,
    incomplete: 0,
    unchecked: 0,
    errors: 0,
    warnings: 0,
    issues: 0,
  }
  // Order the registry once. Only the current profile's examples enter each worker.
  const registry = count ? engineRequest(w, w.profiles[0].url, []) : null
  const profiles = w.profiles.map((p) => {
    remaining(deadline)
    const examples = w.samples[p.url] ?? []
    const dependency = w.dependencies?.[p.url]
    const issues = dependency ? 0 : problems(p, model(p, w.profiles, core, [])).length
    const counts = {
      examples: examples.length,
      passed: 0,
      failed: 0,
      incomplete: 0,
      unchecked: Number(!examples.length && !dependency),
      errors: issues,
      warnings: 0,
      issues,
    }
    const rows = examples.length ? runEngine({ ...registry, url: p.url, examples }, deadline).results : []
    const results = rows.map((row, index) => {
      check(
        typeof row?.valid === 'boolean' &&
          Array.isArray(row.errors) &&
          (row.warnings === undefined || Array.isArray(row.warnings)) &&
          (row.incomplete === undefined || typeof row.incomplete === 'boolean'),
        'Invalid validation result.',
        'engine_failed'
      )
      const errors = row.errors.length
      const warnings = row.warnings?.length ?? 0
      const incomplete = !!row.incomplete
      const failed = !row.valid || errors > 0
      counts.errors += errors
      counts.warnings += warnings
      counts.incomplete += Number(incomplete)
      counts.failed += Number(failed)
      counts.passed += Number(!failed && !incomplete)
      // Diagnostics can include actual values, expressions and resource paths.
      return { index, status: projectStatus({ failed, incomplete, warnings }), errors, warnings, incomplete }
    })
    for (const key of Object.keys(totals)) totals[key] += counts[key]
    return {
      name: p.name,
      url: p.url,
      ...packageInfo(w, p.url),
      status: projectStatus(counts),
      ...counts,
      results,
    }
  })
  remaining(deadline)
  const status = projectStatus(totals)
  return {
    revision: source,
    ok: status === 'passed' || status === 'warnings',
    status,
    totals: { profiles: profiles.length, ...totals },
    profiles,
  }
}

// Explicit per-build selection only. Never infer a selection from saved guide metadata.
function guideExamples(w, selection = [], deadline) {
  check(
    Array.isArray(selection) && selection.length <= projectLimits.examples,
    'Expected up to 250 example selections.'
  )
  if (!selection.length) return []
  const groups = new Map()
  const selected = []
  const ids = new Set()
  const registry = engineRequest(w, w.profiles[0].url, [])
  for (const item of selection) {
    check(
      object(item) &&
        Object.keys(item).length === 2 &&
        typeof item.url === 'string' &&
        Number.isSafeInteger(item.index) &&
        item.index >= 0,
      'Choose an example by profile URL and zero-based index.'
    )
    const { url, index } = item
    const p = w.profiles.find((p) => p.url === url)
    const sample = w.samples[url]?.[index]
    check(
      p && !w.dependencies?.[url] && p.type !== 'Extension' && sample && sample.resourceType === p.type,
      'Choose an existing example of a local resource profile.'
    )
    const id = sample.id === undefined ? 'example-' + revision({ url, sample }).slice(0, 16) : sample.id
    check(typeof id === 'string' && /^[A-Za-z0-9.-]{1,64}$/.test(id), 'Invalid example resource ID.')
    const key = (p.type + '/' + id).toLowerCase()
    check(!ids.has(key), 'Duplicate example resource ID. Give each example a unique ID.')
    ids.add(key)
    const resource = { ...sample, id }
    if (!groups.has(url)) groups.set(url, [])
    const entry = { url, index, resource, name: p.name }
    groups.get(url).push(entry)
    selected.push(entry)
  }
  for (const [url, group] of groups) {
    const { results } = runEngine({ ...registry, url, examples: group.map((e) => e.resource) }, deadline)
    results.forEach((row, i) => {
      const e = group[i]
      check(
        typeof row?.valid === 'boolean' && Array.isArray(row.errors),
        'Invalid example validation response.'
      )
      e.status =
        !row.valid || row.errors.length
          ? 'failed'
          : row.incomplete
          ? 'incomplete'
          : row.warnings?.length
          ? 'warnings'
          : 'passed'
      e.warnings = row.warnings?.length ?? 0
      e.errors = row.errors.length
    })
  }
  return selected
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
    return {
      fhirVersion: '4.0.1',
      fhirVersions: Object.keys(releases),
      transport: 'stdio',
      offline: true,
      writes: false,
      inputLimit,
      projectLimits,
      tools,
    }
  const deadline = performance.now() + projectLimits.timeoutMs
  if (command === 'check-project' && Array.isArray(args.workspace?.profiles))
    check(
      args.workspace.profiles.length <= projectLimits.profiles,
      'Too many project profiles. See describe.',
      'project_limit'
    )
  const { w, core, fhirVersion } = readWorkspace(args.workspace)
  const source = revision(w)
  if (command === 'translate') {
    for (const key of ['url', 'system', 'code', 'target', 'language'])
      if (key in args) check(typeof args[key] === 'string' && args[key].trim(), 'Invalid ' + key)
    const map = w.terminology?.find(
      (r) =>
        r.resourceType === 'ConceptMap' &&
        (r.url === args.url || (r.version && r.url + '|' + r.version === args.url))
    )
    check(map, 'Unknown ConceptMap or version.')
    return {
      revision: source,
      fhirVersion,
      mappings: translateMap(map, w.terminology, args.system, args.code, args.language, args.target),
    }
  }
  if (command === 'expand') {
    check(typeof args.url === 'string' && args.url.trim().length > 0, 'Specify a ValueSet canonical URL.')
    return {
      revision: source,
      fhirVersion,
      ...runEngine({
        expand: true,
        fhirVersion,
        url: args.url,
        profiles: [],
        examples: [],
        terminology: (w.terminology ?? []).filter((r) => r.resourceType !== 'ConceptMap'),
      }),
    }
  }
  if (command === 'package')
    return {
      ...buildGuide(
        w,
        core,
        fhirVersion,
        args.guide === undefined ? w.guide : args.guide,
        args.format,
        guideExamples(w, args.examples, deadline)
      ),
      revision: source,
    }
  if (command === 'check-project') return { fhirVersion, ...checkProject(w, source, deadline, core) }
  if (command === 'list')
    return {
      revision: source,
      fhirVersion,
      profiles: w.profiles.map((p) => ({
        name: p.name,
        url: p.url,
        ...packageInfo(w, p.url),
        type: p.type,
        baseDefinition: p.baseDefinition,
        rules: entries(p).length,
        samples: w.samples[p.url]?.length ?? 0,
      })),
      terminologyCount: w.terminology?.length ?? 0,
    }
  if (command === 'compare') {
    const other = readWorkspace(args.other)
    check(other.fhirVersion === fhirVersion, 'Compare workspaces from the same FHIR release.')
    check(canonical(args.url), 'Select an unversioned profile URL.')
    const validate = (workspace, url, examples) =>
      runEngine(engineRequest(workspace, url, examples), deadline)
    return {
      revision: source,
      otherRevision: revision(other.w),
      ...compare(args, core, fhirVersion, revision, validate, () => remaining(deadline)),
    }
  }
  const sd = selected(w, args.url)
  const meta = { revision: source, url: sd.url, fhirVersion, ...packageInfo(w, sd.url) }
  if (command === 'inspect')
    return { ...meta, ...inspect(w, sd, args.id === undefined ? sd.type : args.id, core) }
  if (command === 'diff') return { ...meta, ...diff(w, sd, args.other, core) }
  if (command === 'edit') return { ...meta, ...edit(w, sd, source, args, core) }
  if (command === 'validate') {
    const examples = args.examples === undefined ? w.samples[sd.url] ?? [] : args.examples
    return { ...meta, ...engine(w, sd.url, examples) }
  }
  const { format } = args
  check(properties.format.enum.includes(format), 'Choose sd, fsh, fhirschema or snapshot.')
  const profile = ordered(sd, w.profiles, core)
  const content =
    format === 'snapshot'
      ? snapshot(profile, w.profiles, w.dependencies)
      : format === 'sd'
      ? profile
      : format === 'fsh'
      ? reviewFSH(w.profiles.map(p => p.url === sd.url ? profile : p), w.dependencies, sd.url)
      : engine(w, sd.url, []).schema
  if (format === 'fsh') return { ...meta, format, content: content.text, issues: content.issues, verified: false }
  return { ...meta, format, content }
}
