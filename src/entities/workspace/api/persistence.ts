import { postJson } from '../../../shared/api/index.ts'
import { project, folder, fromFolder, disconnected } from '../model/folder.ts'
import { release, fhirVersion } from '../config/release.ts'
import { createSignal } from 'solid-js'
import { starter } from '../../profile/@x/workspace.ts'
import { type SD } from '../../../shared/fhir/index.ts'
import { type Workspace } from '../model/types.ts'

type Snapshot = { revision: number; updatedAt: number; workspace: Workspace | null }
type Draft = { baseRevision: number; workspace: Workspace; time: number }
export type Version = {
  beforeUpdate?: string[]
  revision: number
  updatedAt: number
  profiles: number
  bytes: number
}
type Status = 'ready' | 'saving' | 'saved' | 'conflict' | 'offline' | 'unsaved'
export const storage = 'niten.workspace.v1' + (release === 'R4' ? '' : '.' + release) + (project ? '.ig.' + project : '')
const prefix = storage + '.draft.'
const sessionKey = storage + '.pending'
const [status, setStatus] = createSignal<Status>('ready')
const [revision, setRevision] = createSignal(0)
const [problem, setProblem] = createSignal('')
export { status, revision, problem }
let base = 0
let pending: Workspace | undefined
let busy = false
let blocked = false
let timer = 0
let draftKey = prefix + crypto.randomUUID()
let backedUp = true

function parse<T>(key: string): T | undefined {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null') ?? undefined
  } catch {
    return undefined
  }
}
function normalize(w: Workspace): Workspace {
  return {
    profiles: w.profiles,
    ...(project && w.folderFingerprint && { folderFingerprint: w.folderFingerprint }),
    ...(w.fshSources && { fshSources: w.fshSources }),
    ...(w.guide && { guide: w.guide }),
    samples: w.samples ?? {},
    terminology: w.terminology ?? [],
    ...(w.dependencies && { dependencies: w.dependencies }),
  }
}
function mark(snapshot: Snapshot) {
  base = snapshot.revision
  setRevision(base)
}
function mirror(w: Workspace) {
  try {
    localStorage.setItem(storage, JSON.stringify({ ...normalize(w), sqliteRevision: base }))
  } catch {}
}
function checkpoint(workspace: Workspace) {
  backedUp = false
  try {
    localStorage.setItem(draftKey, JSON.stringify({ workspace, baseRevision: base, time: Date.now() }))
    backedUp = true
    sessionStorage.setItem(sessionKey, draftKey)
  } catch {}
  mirror(workspace)
}
function clearDraft() {
  try {
    localStorage.removeItem(draftKey)
    sessionStorage.removeItem(sessionKey)
  } catch {}
  backedUp = true
}
export function drafts() {
  const items: { key: string; draft: Draft }[] = []
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix) || key === draftKey) continue
      const draft = parse<Draft>(key)
      if (draft?.workspace?.profiles?.length) items.push({ key, draft })
    }
  } catch {}
  return items.sort((a, b) => b.draft.time - a.draft.time)
}
function workspaceData(data: object) {
  return { ...data, fhirVersion, ...(project && { project }) }
}

function call<T>(op: string, data: object = {}) {
  return postJson<T>('workspace/' + op, workspaceData(data), {
    signal: AbortSignal.timeout(6000),
    fallback: 'Save failed',
  })
}

export const compareVersions = (options: object) => postJson('workspace/compare', workspaceData(options))
export const versions = () => call<Version[]>('history')
function pause(e: any) {
  blocked = true
  if (e.code === 'conflict') {
    setStatus('conflict')
    setProblem('Another tab saved a different version. Your edits are still here.')
  } else {
    setStatus(backedUp ? 'offline' : 'unsaved')
    setProblem(
      backedUp
        ? 'SQLite is unavailable. Edits are kept in this browser.'
        : 'Could not save. Export your workspace before leaving.'
    )
  }
}
export async function openWorkspace(check: (profiles: SD[]) => void): Promise<Workspace> {
  const cache = parse<Workspace & { sqliteRevision?: number }>(storage)
  const local = cache?.profiles?.length ? normalize(cache) : undefined
  let draft: Draft | undefined
  try {
    const key = sessionStorage.getItem(sessionKey)
    if (key?.startsWith(prefix)) {
      draft = parse<Draft>(key)
      if (draft) draftKey = key
    }
  } catch {}
  const fallback = draft?.workspace ||
    local || { profiles: starter(fhirVersion), samples: {}, terminology: [] }
  try {
    const remote = await call<Snapshot>('read')
    mark(remote)
    const legacy = local && cache?.sqliteRevision === undefined
    if (remote.workspace) {
      const current = normalize(remote.workspace)
      if ((draft || legacy) && JSON.stringify(current) !== JSON.stringify(fallback)) {
        if (draft?.baseRevision === base) queue(fallback)
        else {
          // Never rebase an unacknowledged draft implicitly on reload.
          base = draft?.baseRevision ?? 0
          setRevision(base)
          pending = fallback
          checkpoint(fallback)
          pause({ code: 'conflict' })
        }
        return fallback
      }
      clearDraft()
      mirror(current)
      setStatus('saved')
      return current
    }
    if (local || draft) queue(fallback)
  } catch (e) {
    base = draft?.baseRevision ?? cache?.sqliteRevision ?? 0
    setRevision(base)
    pause(e)
  }
  if (project && !draft && !local) {
    try {
      const initial = fromFolder(folder()!)
      check(initial.profiles)
      queue(initial)
      return initial
    } catch (e) { disconnected(e) }
  }
  return fallback
}
export function queue(w: Workspace) {
  pending = w
  checkpoint(w)
  if (blocked) {
    if (!backedUp) setStatus('unsaved')
    return
  }
  setStatus('saving')
  clearTimeout(timer)
  timer = window.setTimeout(flush, 180)
}
async function flush() {
  if (busy || blocked || !pending) return
  busy = true
  const sent = pending
  try {
    const snapshot = await call<Snapshot>('save', {
      baseRevision: base,
      workspace: { niten: 1, ...normalize(sent) },
    })
    mark(snapshot)
    if (pending === sent) {
      pending = undefined
      clearDraft()
      mirror(sent)
      setProblem('')
      setStatus('saved')
    } else checkpoint(pending)
  } catch (e) {
    pause(e)
  } finally {
    busy = false
    if (!blocked && pending) void flush()
  }
}
export async function draftRevision() {
  // Allow Review immediately after a rule edit, including during the debounce.
  if (pending && !busy) await flush()
  while (busy && !blocked) await new Promise(resolve => setTimeout(resolve, 30))
  if (pending || blocked || !base) throw Error('Check version history to finish saving your draft first.')
  return base
}
export async function recover(
  op: 'retry' | 'latest' | 'restore' | 'keep',
  version?: number
): Promise<Workspace | undefined> {
  if (busy || (pending && !blocked)) throw Error('Wait for saving to finish.')
  if (op === 'keep') {
    if (!pending || !blocked || !version) throw Error('Reload the version list before saving.')
    // Use the version displayed at confirmation. A concurrent save still wins.
    base = version
    blocked = false
    setStatus('saving')
    await flush()
    return
  }
  const latest = await call<Snapshot>('read')
  if (op === 'retry') {
    if (!pending) {
      if (!latest.workspace) {
        blocked = false
        setProblem('')
        setStatus('ready')
        return
      }
    } else if (latest.revision === base) {
      blocked = false
      setProblem('')
      setStatus('saving')
      await flush()
      return
    } else if (!latest.workspace || JSON.stringify(normalize(latest.workspace)) !== JSON.stringify(pending)) {
      pause({ code: 'conflict' })
      return
    }
  }
  const next =
    op === 'restore' ? await call<Snapshot>('restore', { baseRevision: base, revision: version }) : latest
  if (!next.workspace) throw Error('No saved workspace found.')
  mark(next)
  const w = normalize(next.workspace)
  pending = undefined
  blocked = false
  clearDraft()
  mirror(w)
  setProblem('')
  setStatus('saved')
  return w
}
window.addEventListener('pagehide', () => {
  if (pending && !busy && !blocked) void flush()
})
window.addEventListener('beforeunload', (e) => {
  if (pending && !backedUp) {
    e.preventDefault()
    e.returnValue = true
  }
})

// A migration never enters the offline autosave queue. Both revisions must fit
// in SQLite in the same transaction before the editor changes its live model.
export async function saveMigration(workspace: Workspace, expected: number) {
  if (busy || pending || blocked || !base || expected !== base)
    throw Error('Wait for SQLite to synchronize before migrating.')
  busy = true
  setStatus('saving')
  try {
    const snapshot = await call<Snapshot>('save', {
      baseRevision: expected,
      requireRollback: true,
      workspace: { niten: 1, ...normalize(workspace) },
    })
    mark(snapshot)
    mirror(workspace)
    setStatus('saved')
  } catch (e: any) {
    if (e.code === 'conflict') pause(e)
    else setStatus('saved')
    throw e
  } finally {
    busy = false
  }
}
