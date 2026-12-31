import { project, startup, fromFolder, setFolder, type Folder } from './folderSession'
import { type FshSource, validateSources } from './fshSource'
import { validateGuide } from './guideSettings.mjs'
import { type Guide, openWorkspace, queue, status, drafts, type Workspace, type Dependencies } from './persistence'
import { createSignal, createMemo, createEffect } from 'solid-js'
import { fhirVersion, release } from './activeRelease'
import { validDependencies } from './dependencies.mjs'
import { releaseOf } from './releases'
import { visibleSelection, diagnosticTarget, ancestors, type Findings, type Filter } from './explorer'
import {
  model,
  problems,
  defaults,
  ordered,
  orderByTree,
  entries,
  expireSnapshots,
  profile,
  extension,
  setRule,
  slice,
  sliceId,
  parent,
  HL7,
  type SD,
} from './model'
// Only fetch the selected catalogue. Each workspace has one immutable model.
export const core: any = (
  await (release === 'R4'
    ? import('./core.json')
    : release === 'R5'
    ? import('./core-r5.json')
    : import('./core-r6.json'))
).default
export const kinds = Object.keys(core)
  .filter((k) => core[k].kind === 'resource' && !['Resource', 'DomainResource'].includes(k))
  .sort()
export const types = Object.keys(core)
  .filter((k) => core[k].kind !== 'resource' && !['Element', 'BackboneElement'].includes(k))
  .sort()
const start = await openWorkspace((profiles) => validateLoad(profiles, true))
export const [work, setWork] = createSignal<Workspace>(start)
// Only a brand-new, connected workspace can start without the synthetic profiles.
// Never infer this from a profile name, URL or the content of a saved project.
const untouched = !project && !startup && status() === 'ready' && !drafts().length
export const canStartClean = () => untouched && status() === 'ready' && work() === start
export const all = () => work().profiles
export const authored = () => all().filter((p) => !work().dependencies?.[p.url])
export const [url, setUrl] = createSignal<string>(start.profiles[0].url)
export const sd = () => all().find((p) => p.url === url()) || all()[0]
export const [tabs, setTabs] = createSignal<string[]>(
  authored()
    .slice(0, 2)
    .map((p) => p.url)
)
export const [key, setKey] = createSignal<string>(
  start.profiles[0].type === 'Patient' ? 'Patient.name' : start.profiles[0].type
)
export const [open, setOpen] = createSignal<string[]>(
  start.profiles[0].type === 'Patient' ? ['Patient', 'Patient.name'] : [start.profiles[0].type]
)
export const [view, setView] = createSignal(key() === start.profiles[0].type ? 'Profile' : 'Rules'),
  [bottom, setBottom] = createSignal('Changes'),
  [format, setFormat] = createSignal('FSH')
export const [dialog, show] = createSignal(startup ? 'Open IG folder' : ''),
  [query, setQuery] = createSignal(''),
  [filters, setFilters] = createSignal<Filter[]>([])
export function clearSearch() {
  setQuery('')
  setFilters([])
}
const [trail, setTrail] = createSignal<string[]>([]), [ahead, setAhead] = createSignal<string[]>([])
export const previousElement = () => trail().at(-1)
export const nextElement = () => ahead().at(-1)
export function retrace(forward = false) {
  const history = (forward ? ahead : trail)().slice()
  let target = history.pop()
  while (target && !tree().elements.has(target) &&
    !model(sd(), all(), core, ancestors(target)).elements.has(target)) target = history.pop()
  if (forward) setAhead(history)
  else setTrail(history)
  if (!target) return toast('This element is no longer in the profile.')
  if (forward) setTrail(paths => [...paths, key()])
  else setAhead(paths => [...paths, key()])
  choose(target, sd(), 'history')
}
export const [left, setLeft] = createSignal(true),
  [right, setRight] = createSignal(true),
  [dock, setDock] = createSignal(true)
export const [message, notify] = createSignal(''),
  [mobile, setMobile] = createSignal('Design')
let timeout: number
export function toast(s: string) {
  notify(s)
  clearTimeout(timeout)
  timeout = window.setTimeout(() => notify(''), 3700)
}
const past: any[] = [],
  future: any[] = []
export const [counts, setCounts] = createSignal([0, 0])
function update() {
  setCounts([past.length, future.length])
  queue(current)
}
let current = work()
// Keep verdicts only. This comparison is local to a single rule edit and
// never needs another validation request or a change to workspace storage.
type Verdict = { valid: boolean; incomplete?: boolean }
const [priorCheck, setPriorCheck] = createSignal<{ url: string; passed: (boolean | null)[] } | null>(null)
export function installSnapshot(next: Workspace) {
  setPriorCheck(null)
  past.push(current)
  if (past.length > 80) past.shift()
  future.length = 0
  current = next
  setWork(current)
  setCounts([past.length, 0])
  const selected = current.profiles.find((p) => p.url === url()) ?? current.profiles[0]
  const id = model(selected, current.profiles, core, open()).elements.has(key()) ? key() : selected.type
  setTabs([selected.url])
  focusProfile(selected, id)
  setTxServer('')
}
export function commit(fn: (w: typeof current, p: SD) => void) {
  const next = structuredClone(current)
  const profiles = next.profiles
  const before = current.profiles.find((p) => p.url === sd().url)!
  const edited = profiles.find((p) => p.url === before.url)!
  fn(next, edited)
  // Imports and agent responses replace the array with a complete workspace.
  const changed = profiles === next.profiles && expireSnapshots(before, edited, profiles, next.dependencies)
  if (JSON.stringify(current) === JSON.stringify(next)) return
  const rows: Verdict[] | undefined = results()?.results
  setPriorCheck(
    changed && before.version === edited.version && !txServer() && !issues().length && rows?.length &&
    JSON.stringify(current.samples[before.url]) === JSON.stringify(next.samples[before.url])
      ? { url: before.url, passed: rows.map((r) => r.incomplete ? null : r.valid) }
      : null
  )
  past.push(current)
  if (past.length > 80) past.shift()
  future.length = 0
  current = next
  setWork(next)
  update()
}
export function historyEdit(redo = false) {
  const src = redo ? future : past,
    dst = redo ? past : future
  if (!src.length) return
  setPriorCheck(null)
  dst.push(current)
  current = src.pop()
  setWork(current)
  update()
  const selected = current.profiles.find((p) => p.url === url()) || current.profiles[0]
  if (!model(selected, current.profiles, core, open()).elements.has(key()) || selected.url !== url())
    focusProfile(selected)
  setTabs((t) =>
    Array.from(new Set([...t.filter((x) => current.profiles.some((p) => p.url === x)), selected.url]))
  )
  show('')
}
export function focusProfile(p: SD, id = p.type) {
  if (current.dependencies?.[p.url]) return
  setUrl(p.url)
  setTabs((t) => (t.includes(p.url) ? t : [...t, p.url]))
  setTrail([])
  setAhead([])
  setOpen([p.type])
  choose(id, p, 'history')
}
export function choose(id: string, p = sd(), source: 'link' | 'tree' | 'history' | 'enter' = 'link') {
  if (!id) return
  const parents = ancestors(id)
  if (source !== 'history' && id !== key() && sd().url === p.url) {
    setTrail(paths => [...paths.slice(-39), key()])
    setAhead([])
  }
  setOpen(list => parents.every(id => list.includes(id)) ? list : [...new Set([...list, ...parents])])
  if (source === 'enter') setQuery('')
  else if (source !== 'tree') clearSearch()
  setKey(id)
  setView(id === p.type ? 'Profile' : 'Rules')
  setMobile('Design')
}
// Closing a branch can remove lazy datatype children from the model. Keep
// the inspector's ID and effective definition on the same visible element.
export function collapse(id?: string) {
  const next = id ? open().filter((x) => x !== id) : [sd().type]
  const selected = visibleSelection(key(), next)
  if (selected !== key()) {
    setKey(selected)
    setView(selected === sd().type ? 'Profile' : 'Rules')
  }
  setOpen(next)
}
export function toggle(id: string) {
  if (open().includes(id)) collapse(id)
  else setOpen((xs) => [...xs, id])
}
// Reuse the unexpanded model for sorting, checks and navigation through
// branches that are already materialized by the differential.
const definition = createMemo(() => model(sd(), all(), core, []))
export const tree = createMemo(() => {
  const known = definition()
  if (open().every(id => id === sd().type || known.expanded.has(id))) return known
  return model(sd(), all(), core, open())
})
export const element = () => tree().elements.get(key()) || tree().elements.get(sd().type)!
export const base = () => tree().base(key()) || element()
export const own = () => tree().local.get(key()) || {}
export const active = createMemo(() => orderByTree(sd(), definition()))
export const issues = createMemo(() => problems(sd(), tree()))
export const samples = () => work().samples[sd().url] || defaults(sd().type)
export function edit(delta: SD, id = key()) {
  commit((_, p) => setRule(p, id, delta))
}
export function remove(id = key()) {
  const sliced = !!tree().elements.get(id)?.sliceName && !tree().base(id)?.sliceName
  commit((_, p) => {
    const retainGroup =
      entries(p).some((e) => e.sliceName && parent(e.id) === id) && !sliced && tree().local.get(id)?.slicing
    p.differential.element = entries(p).filter(
      (e) => e.id !== id && (!sliced || (!e.id.startsWith(id + '.') && !e.id.startsWith(id + '/')))
    )
    if (retainGroup) setRule(p, id, { slicing: retainGroup })
    delete p.snapshot
    if (sliced && !entries(p).some((e) => e.sliceName && parent(e.id) === parent(id)))
      setRule(p, parent(id), { slicing: null })
  })
  if (sliced) choose(parent(id))
}
const [response, setResponse] = createSignal<any>(null)
export const [request, setRequest] = createSignal(0)
export const [txServer, setTxServer] = createSignal('')
const input = createMemo(() => ({ txServer: txServer(), work: work(), url: sd().url, request: request() }))
export const results = createMemo(() => (response()?.token === input() ? response().value : null))
export const findings = createMemo(() => {
  const map: Findings = new Map()
  function add(id: string, text: string) {
    if (!id) return
    if (!map.has(id)) map.set(id, new Set())
    map.get(id)!.add(text)
  }
  for (const issue of issues()) add(issue.id, issue.message)
  for (const [i, row] of (results()?.results || []).entries()) {
    for (const issue of [...(row.errors || []), ...(row.warnings || [])])
      add(diagnosticTarget(tree(), issue).id, 'Example ' + (i + 1) + ' · ' + (issue.message || issue.type))
  }
  return map
})
export const editImpact = createMemo(() => {
  const prior = priorCheck()
  const rows: Verdict[] | undefined = results()?.results
  if (!prior || prior.url !== sd().url || txServer() || issues().length || rows?.length !== prior.passed.length)
    return []
  return rows.map((row, i) => {
    const passed = prior.passed[i]
    if (passed == null || row.incomplete) return ''
    if (!row.valid) return passed ? 'New failure' : 'Already failing'
    return passed ? '' : 'Now passes'
  })
})
export async function api(path: string, data: any) {
  const res = await fetch('/api/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(project && path.startsWith('workspace/') ? { ...data, project } : data),
  })
  const json = await res.json()
  if (json.error) throw Error(json.error)
  return json
}
export function validation() {
  createEffect(
    input,
    (token) => {
      let obsolete = false
      const t = setTimeout(async () => {
        try {
          // Order profiles only for the revision that survives the debounce.
          const { work, url, txServer } = token
          const selected = work.profiles.find((p) => p.url === url)!
          const value = await api('check', {
            fhirVersion,
            profiles: work.profiles
              .filter((p) => !work.dependencies?.[p.url]?.core)
              .map((p) => p === sd() ? active() : ordered(p, work.profiles, core)),
            url,
            terminology: work.terminology.filter((r) => r.resourceType !== 'ConceptMap'),
            txServer,
            examples: selected.type === 'Extension' ? [] : work.samples[url] || defaults(selected.type),
          })
          if (!obsolete) setResponse({ token, value })
        } catch (e: any) {
          if (!obsolete) setResponse({ token, value: { error: e.message } })
        }
      }, 250)
      return () => {
        obsolete = true
        clearTimeout(t)
      }
    }
  )
}
export function validate() {
  setRequest((n) => n + 1)
  setDock(true)
  setBottom('Checks')
  setMobile('Design')
}
export function checkName(n: string) {
  if (!/^[A-Z][a-zA-Z0-9_]{0,253}$/.test(n))
    throw Error('Start with a capital letter. Use letters, digits or underscores.')
}
export function checkUrl(v: string) {
  if (!/^https?:\/\/[^\s|#]+$/.test(v)) throw Error('Enter an absolute canonical URL.')
}
export function validateLoad(
  ps: SD[],
  replace = false,
  examples: any = {},
  terminology: SD[] = [],
  pins?: Dependencies
) {
  if (
    !Array.isArray(ps) ||
    !examples ||
    typeof examples !== 'object' ||
    Object.values(examples).some((v) => !Array.isArray(v) || v.length > 50)
  )
    throw Error('Invalid project file.')
  const next = replace ? ps : [...all(), ...ps]
  if (!next.length || !Array.isArray(terminology)) throw Error('Invalid project resources.')
  if (!ps.length && !terminology.length) throw Error('No profiles or terminology found.')
  if (!validDependencies(ps, pins)) throw Error('Invalid package dependencies.')
  const dependencies = replace ? pins : { ...work().dependencies, ...pins }
  if (releaseOf(next) !== fhirVersion)
    throw Error(
      'This project targets a different FHIR release. Open its workspace from the release selector before importing.'
    )
  const terms = replace ? terminology : [...work().terminology, ...terminology]
  const identities = new Set<string>()
  for (const t of terms) {
    if (!t || !['ValueSet', 'CodeSystem', 'ConceptMap'].includes(t.resourceType) || typeof t.url !== 'string')
      throw Error('Expected a ValueSet, CodeSystem or ConceptMap with a URL.')
    checkUrl(t.url)
    const id = t.resourceType + ' ' + t.url
    if (identities.has(id)) throw Error('Duplicate ' + id)
    identities.add(id)
  }
  const seen = new Set()
  for (const p of next) {
    if (
      !p ||
      p.resourceType !== 'StructureDefinition' ||
      !Object.hasOwn(core, p.type) ||
      !p.differential ||
      !Array.isArray(p.differential.element) ||
      p.derivation !== 'constraint'
    )
      throw Error('Use a constraint profile with a differential.')
    if (p.type !== 'Extension' && core[p.type].kind !== 'resource')
      throw Error('Only resource profiles and extensions are supported.')
    if (!p.name || !p.url || !p.id || !p.status) throw Error('Missing required name, URL, ID or status.')
    if (typeof p.name !== 'string' || !p.name.trim()) throw Error('Invalid profile name.')
    if (!dependencies?.[p.url]) checkName(p.name)
    checkUrl(p.url)
    if (
      seen.has(p.url) ||
      next.some((x) => x !== p && x.name === p.name) ||
      Object.values(core).some((x: any) => x.url === p.url)
    )
      throw Error('Duplicate name or canonical URL: ' + p.name)
    seen.add(p.url)
    const [baseUrl, baseVersion] = String(p.baseDefinition).split('|')
    const parentSD = next.find((s) => s.url === baseUrl && (!baseVersion || baseVersion === s.version))
    if (
      !(baseUrl === HL7 + p.type && (!baseVersion || baseVersion === fhirVersion)) &&
      parentSD?.type !== p.type
    )
      throw Error('Load a matching parent first: ' + p.baseDefinition)
    if (
      entries(p).some(
        (e) =>
          !e ||
          ['type', 'constraint', 'mapping'].some((k) => e[k] && !Array.isArray(e[k])) ||
          e.type?.some(
            (t) =>
              !t ||
              typeof t.code !== 'string' ||
              ['profile', 'targetProfile'].some((k) => t[k] && !Array.isArray(t[k]))
          ) ||
          (e.slicing?.discriminator && !Array.isArray(e.slicing.discriminator))
      )
    )
      throw Error('Malformed differential.')
    if (
      !entries(p).every(
        (e) =>
          typeof e.id === 'string' &&
          typeof e.path === 'string' &&
          (e.id === p.type || e.id.startsWith(p.type + '.')) &&
          e.id.length < 600 &&
          e.id.split('.').length < 45
      )
    )
      throw Error('Invalid differential element ID or path.')
    if (new Set(entries(p).map((e) => e.id)).size !== entries(p).length) throw Error('Duplicate element ID.')
  }
  for (const p of ps) {
    const m = model(p, next, core, [])
    problems(p, m)
  }
  return { dependencies, next, terms }
}
export function load(
  ps: SD[],
  replace = false,
  examples: any = {},
  terminology: SD[] = [],
  pins?: Dependencies,
  guide?: Guide,
  originals?: FshSource[]
) {
  const sources = replace ? originals : originals ? [...(work().fshSources ?? []), ...originals] : work().fshSources
  validateSources(sources)
  if (replace && guide !== undefined) validateGuide(guide)
  const { dependencies, next, terms } = validateLoad(ps, replace, examples, terminology, pins)
  commit((w) => {
    if (dependencies && Object.keys(dependencies).length) w.dependencies = dependencies
    else delete w.dependencies
    if (sources?.length) w.fshSources = sources
    else delete w.fshSources
    w.profiles = next
    w.terminology = terms
    if (replace) {
      delete w.folderFingerprint
      w.samples = examples
      if (guide) w.guide = guide
      else delete w.guide
    }
  })
  if (replace) setTabs([])
  if (ps.length) focusProfile(ps[0])
  show('')
}
export function syncFolder(info: Folder, reload = false) {
  const disk = fromFolder(info)
  if (reload) {
    validateLoad(disk.profiles, true)
    installSnapshot(disk)
  } else {
    // Undoing an editor action must never restore obsolete file hashes.
    const previous = current.folderFingerprint
    const rebase = (w: Workspace) => {
      if (w.folderFingerprint !== previous) return w
      const groups = w.fshSources?.map(group =>
        group.urls.some(url => disk.fshSources![0].urls.includes(url))
          ? { ...group, files: disk.fshSources![0].files } : group)
      return { ...w, fshSources: groups, folderFingerprint: info.fingerprint }
    }
    for (const list of [past, future]) list.forEach((w, i) => { list[i] = rebase(w) })
    current = rebase(current)
    setWork(current)
  }
  setFolder(info)
  queue(current)
  show('')
}
export function download(file: string, body: any) {
  const a = document.createElement('a')
  a.download = file
  a.href = URL.createObjectURL(
    body instanceof Blob ? body : new Blob([typeof body === 'string' ? body : JSON.stringify(body, null, 2)], {
      type: file.endsWith('.fsh') ? 'text/plain' : 'application/json',
    })
  )
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 3000)
}
export function addSlice(
  id: string,
  name: string,
  kind: string,
  path: string,
  rules: string,
  min: number,
  max: string,
  ex?: SD,
  fixed?: string,
  extra: { type: string; path: string; fixed?: string }[] = [],
  orderedGroup = false
) {
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(name)) throw Error('Use a short slice name without spaces.')
  const el = tree().elements.get(id)!
  if (tree().elements.has(sliceId(id, name))) throw Error('This slice already exists.')

  if (!path.trim()) throw Error('Set a discriminator path.')
  if (el.max !== '*' && (Number(el.max) <= 1 || max === '*' || Number(max) > Number(el.max)))
    throw Error('Slice maximum must fit the repeating element.')
  if (tree().base(id)?.slicing?.rules === 'closed') throw Error('The inherited slice group is closed.')
  if (!Number.isInteger(min) || min < 0 || !/^([0-9]+|\*)$/.test(max) || (max !== '*' && min > Number(max)))
    throw Error('Invalid slice cardinality.')
  const existing = el.slicing
  if (max !== '*' && Number(max) === 0) throw Error('A new slice must allow at least one value.')
  if (
    existing &&
    (existing.discriminator?.length !== 1 + extra.length ||
      extra.some(
        (d, i) =>
          d.path !== existing.discriminator[i + 1].path || d.type !== existing.discriminator[i + 1].type
      ) ||
      existing.discriminator[0].type !== kind ||
      existing.discriminator[0].path !== path)
  )
    throw Error('Use the existing discriminator for this group.')
  let next = ''
  commit((_, p) => {
    next = slice(p, id, name, kind, path, rules, min, max, ex, extra, orderedGroup)
    if (existing) setRule(p, id, { slicing: tree().local.get(id)?.slicing || null })
    const fields = [{ path, fixed }, ...extra]
    for (const { path, fixed } of fields) {
      if (!fixed) continue
      const target = next + (path === '$this' ? '' : '.' + path)
      const child = model(
        p,
        all().map((s) => (s.url === p.url ? p : s)),
        core,
        [
          next,
          ...path.split('.').map(
            (_, i) =>
              next +
              '.' +
              path
                .split('.')
                .slice(0, i + 1)
                .join('.')
          ),
        ]
      ).elements.get(target)
      const code = child?.type?.[0]?.code
      if (!code || !/^(uri|url|string|code|id|oid|canonical|markdown)$/.test(code))
        throw Error('Use a string, code or URI field for this fixed discriminator.')
      setRule(p, target, { ['fixed' + code[0].toUpperCase() + code.slice(1)]: fixed })
    }
  })
  choose(next)
  show('')
}
