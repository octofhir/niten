import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual as equal } from 'node:util'
import { defaults, lineage, model, ordered, problems } from '../src/model.ts'
import { ruleChanges } from '../src/packageDiff.ts'

const binary = process.env.NITEN_DIFF || fileURLToPath(
  new URL('../engine/target/debug/niten-diff' + (process.platform === 'win32' ? '.exe' : ''), import.meta.url)
)

function semanticDiff(input, timeout) {
  const proc = spawnSync(binary, [], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    timeout,
    killSignal: 'SIGKILL',
    maxBuffer: 12 * 1024 * 1024,
  })
  if (proc.error?.code === 'ENOENT')
    throw Error('Build niten-diff with cargo build --locked --manifest-path engine/Cargo.toml.')
  if (proc.status !== 0) throw Error('FHIR Diff failed or exceeded its limits.')
  const report = JSON.parse(proc.stdout)
  if (report.error) throw Error(report.error)
  if (!Array.isArray(report.changes) || !Array.isArray(report.notes))
    throw Error('Invalid FHIR Diff response.')
  return report
}

function side(workspace, url, core) {
  const profiles = workspace.profiles.map((p) => ordered(p, workspace.profiles, core))
  const profile = profiles.find((p) => p.url === url)
  const chain = profile ? lineage(profile, profiles) : []
  const issues = chain.flatMap((p) =>
    workspace.dependencies?.[p.url]
      ? []
      : problems(p, model(p, profiles, core, [])).map((issue) => ({ profile: p.name, ...issue }))
  )
  const saved = workspace.samples[url]
  const generated = !!profile && saved == null && profile.type !== 'Extension'
  const examples = !profile ? [] : generated ? defaults(profile.type) : saved ?? []
  const summary = profile
    ? {
        name: profile.name,
        type: profile.type,
        version: profile.version,
        sampleCount: examples.length,
        generated,
        issues,
        lineage: chain.map((p) => ({
          name: p.name,
          url: p.url,
          version: p.version,
          pin: workspace.dependencies?.[p.url],
        })),
      }
    : null
  return { workspace, profiles, profile, chain, summary, examples, issues }
}

// Keep one row for each occurrence. Align identical JSON regardless of object
// key order or sample position. A changed resource with the same ID is a new input.
function corpus(before, after, source, hash) {
  const rows = []
  const available = new Map()
  if (source !== 'after')
    before.examples.forEach((sample, index) => {
      const key = hash(sample)
      const row = { sample, beforeIndex: index }
      rows.push(row)
      if (!available.has(key)) available.set(key, [])
      available.get(key).push(row)
    })
  if (source !== 'before')
    after.examples.forEach((sample, index) => {
      const match = available.get(hash(sample))?.shift()
      if (match) match.afterIndex = index
      else rows.push({ sample, afterIndex: index })
    })
  return rows
}

function validateSide(side, inputs, validate) {
  if (!side.profile || !inputs.length) return { rows: [] }
  try {
    const rows = []
    for (let i = 0; i < inputs.length; i += 50) {
      const { results, baseValidity } = validate(side.workspace, side.profile.url, inputs.slice(i, i + 50))
      results.forEach((r, j) => {
        if (typeof r.valid !== 'boolean' || !Array.isArray(r.errors)) throw Error('Invalid example verdict.')
        const status = r.incomplete
          ? 'incomplete'
          : !r.valid || r.errors.length
          ? 'failed'
          : r.warnings?.length
          ? 'warnings'
          : 'passed'
        const diagnostics = ['errors', 'warnings'].flatMap((field) =>
          (r[field] ?? []).map((d) => ({
            severity: field === 'errors' ? 'error' : 'warning',
            code: d.type,
            path: d.path?.join('.'),
            key: d['constraint-key'],
            message: d.message,
          }))
        )
        // The validator can report missing fields in a different order on
        // each invocation. Compare a multiset, preserving duplicate findings.
        diagnostics.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
        rows.push({ status, baseValid: baseValidity[j], diagnostics })
      })
    }
    return { rows }
  } catch (error) {
    // Keep the semantic report available even when a profile cannot compile.
    return { rows: [], error: error.message }
  }
}

function markChanges(before, after) {
  const matches = new Map()
  for (const d of before.diagnostics) {
    const key = JSON.stringify(d)
    if (!matches.has(key)) matches.set(key, [])
    matches.get(key).push(d)
  }
  for (const d of after.diagnostics) if (!matches.get(JSON.stringify(d))?.pop()) d.delta = 'added'
  for (const group of matches.values()) for (const d of group) d.delta = 'removed'
}

function outcome(a, b, blocked) {
  if (!a || !b) return 'unavailable'
  if (blocked || a.status === 'incomplete' || b.status === 'incomplete') return 'incomplete'
  if (a.status !== 'failed' && b.status === 'failed') return 'regression'
  if (a.status === 'failed' && b.status !== 'failed') return 'fixed'
  if (a.status !== b.status || !equal(a.diagnostics, b.diagnostics) || a.baseValid !== b.baseValid)
    return 'changed'
  return a.status === 'failed' ? 'still-failing' : 'unchanged'
}

function declarations(before, after) {
  const left = new Map(before.chain.map((p) => [p.url, p]))
  const right = new Map(after.chain.map((p) => [p.url, p]))
  return [...new Set([...left.keys(), ...right.keys()])].flatMap((url) => {
    const a = left.get(url),
      b = right.get(url),
      p = b ?? a
    const fields = []
    const add = (field, before, after) => {
      if (!equal(before, after)) fields.push({ id: p.type, field, before, after })
    }
    add('package', before.workspace.dependencies?.[url], after.workspace.dependencies?.[url])
    if (!a || !b) add('definition', a?.name, b?.name)
    for (const key of new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])) {
      if (!['differential', 'snapshot', 'baseDefinition', 'type', 'url'].includes(key))
        add(key, a?.[key], b?.[key])
    }
    const empty = { type: p.type, differential: { element: [] } }
    return [...fields, ...ruleChanges(a ?? empty, b ?? empty)].map((change) => ({
      profile: p.name,
      url,
      ...change,
    }))
  })
}

function terminologyChanges(before, after) {
  const index = (w) => new Map((w.terminology ?? []).map((t) => [t.resourceType + ' ' + t.url, t]))
  const left = index(before),
    right = index(after)
  return [...new Set([...left.keys(), ...right.keys()])].flatMap((key) => {
    const a = left.get(key),
      b = right.get(key)
    if (equal(a, b)) return []
    const { resourceType, url } = b ?? a
    return [
      {
        resourceType,
        url,
        status: !a ? 'added' : !b ? 'removed' : 'changed',
        before: a?.version,
        after: b?.version,
      },
    ]
  })
}

export function compare(
  { workspace, other, url, examplesFrom = 'both' },
  core,
  fhirVersion,
  hash,
  validate,
  timeout
) {
  if (!['before', 'after', 'both'].includes(examplesFrom))
    throw Error('Choose before, after or both example sets.')
  const before = side(workspace, url, core)
  const after = side(other, url, core)
  if (!before.profile && !after.profile) throw Error('Profile not found in either revision.')
  if (before.profile && after.profile && before.profile.type !== after.profile.type)
    throw Error('This canonical URL changed resource type. Compare profiles of the same type.')
  const semantic = semanticDiff(
    { fhirVersion, url, before: before.profiles, after: after.profiles },
    timeout()
  )
  const rows = corpus(before, after, examplesFrom, hash)
  const inputs = rows.map((r) => r.sample)
  const a = validateSide(before, inputs, validate)
  const b = validateSide(after, inputs, validate)
  const blocked = before.issues.length > 0 || after.issues.length > 0
  const counts = {
    regression: 0,
    fixed: 0,
    changed: 0,
    'still-failing': 0,
    unchanged: 0,
    incomplete: 0,
    unavailable: 0,
  }
  const examples = rows.map(({ beforeIndex, afterIndex }, i) => {
    const left = a.rows[i] ?? null,
      right = b.rows[i] ?? null
    const change = outcome(left, right, blocked)
    if (left && right && change !== 'incomplete') markChanges(left, right)
    counts[change]++
    return { beforeIndex, afterIndex, change, before: left, after: right }
  })
  return {
    url,
    fhirVersion,
    before: before.summary,
    after: after.summary,
    semantic,
    declarations: declarations(before, after),
    terminology: terminologyChanges(workspace, other),
    impact: { examplesFrom, counts, examples, beforeError: a.error, afterError: b.error },
  }
}
