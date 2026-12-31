import { project, startup } from './folder.ts'
import { openWorkspace, status, drafts } from '../api/persistence.ts'
import { type Workspace } from './types.ts'
import { createSignal } from 'solid-js'
import { checkImport } from './checkImport.ts'

const start = await openWorkspace((profiles) => checkImport(profiles))
const [work, setWork] = createSignal<Workspace>(start)
export { work }

// Solid batches signal writes. Undo and folder synchronization must see
// the latest committed snapshot even before subscribers run.
export let current = start
export function publish(next: Workspace) {
  current = next
  setWork(next)
}

// Only a brand-new, connected workspace can start without the synthetic profiles.
// Never infer this from a profile name, URL or the content of a saved project.
const untouched = !project && !startup && status() === 'ready' && !drafts().length
export const canStartClean = () => untouched && status() === 'ready' && work() === start
export const all = () => work().profiles
export const authored = () => all().filter((p) => !work().dependencies?.[p.url])
export const [url, setUrl] = createSignal<string>(start.profiles[0].url)
export const sd = () => all().find((p) => p.url === url()) || all()[0]
