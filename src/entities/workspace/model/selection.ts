import { createSignal, createMemo } from 'solid-js'
import {
  visibleSelection,
  ancestors,
  type Filter,
  model,
  orderByTree,
  problems,
  defaults,
} from '../../profile/@x/workspace.ts'
import { type SD } from '../../../shared/fhir/index.ts'
import { core } from '../config/catalog.ts'
import { work, current, all, authored, setUrl, sd } from './session.ts'
import { setMobile, toast } from './layout.ts'

const initialType = sd().type
export const [tabs, setTabs] = createSignal<string[]>(
  authored()
    .slice(0, 2)
    .map((p) => p.url)
)
export const [key, setKey] = createSignal<string>(
  initialType === 'Patient' ? 'Patient.name' : initialType
)
export const [open, setOpen] = createSignal<string[]>(
  initialType === 'Patient' ? ['Patient', 'Patient.name'] : [initialType]
)
export const [view, setView] = createSignal(key() === initialType ? 'Profile' : 'Rules')
export const [query, setQuery] = createSignal(''),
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
