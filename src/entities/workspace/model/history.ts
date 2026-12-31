import { fromFolder, setFolder, type Folder } from './folder.ts'
import { queue } from '../api/persistence.ts'
import { type Workspace } from './types.ts'
import { createSignal } from 'solid-js'
import { model, expireSnapshots } from '../../profile/@x/workspace.ts'
import { type SD } from '../../../shared/fhir/index.ts'
import { core } from '../config/catalog.ts'
import { current, publish, url, sd } from './session.ts'
import { setTabs, key, open, focusProfile, issues } from './selection.ts'
import { show } from './layout.ts'
import { type Verdict, setPriorCheck, txServer, setTxServer, results } from './validation.ts'
import { checkImport } from './checkImport.ts'

const past: Workspace[] = [], future: Workspace[] = []
export const [counts, setCounts] = createSignal([0, 0])
function update() {
  setCounts([past.length, future.length])
  queue(current)
}

export function installSnapshot(next: Workspace) {
  setPriorCheck(null)
  past.push(current)
  if (past.length > 80) past.shift()
  future.length = 0
  publish(next)
  setCounts([past.length, 0])
  const selected = current.profiles.find((p) => p.url === url()) ?? current.profiles[0]
  const id = model(selected, current.profiles, core, open()).elements.has(key()) ? key() : selected.type
  setTabs([selected.url])
  focusProfile(selected, id)
  setTxServer('')
}
export function commit(fn: (w: Workspace, p: SD) => void) {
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
  publish(next)
  update()
}
export function historyEdit(redo = false) {
  const src = redo ? future : past,
    dst = redo ? past : future
  if (!src.length) return
  setPriorCheck(null)
  dst.push(current)
  publish(src.pop()!)
  update()
  const selected = current.profiles.find((p) => p.url === url()) || current.profiles[0]
  if (!model(selected, current.profiles, core, open()).elements.has(key()) || selected.url !== url())
    focusProfile(selected)
  setTabs((t) =>
    Array.from(new Set([...t.filter((x) => current.profiles.some((p) => p.url === x)), selected.url]))
  )
  show('')
}

export function syncFolder(info: Folder, reload = false) {
  const disk = fromFolder(info)
  if (reload) {
    checkImport(disk.profiles)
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
    publish(rebase(current))
  }
  setFolder(info)
  queue(current)
  show('')
}
