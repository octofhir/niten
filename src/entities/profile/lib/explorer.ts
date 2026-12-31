import { entries } from '../model/definition.ts'
import { label, parent } from './paths.ts'
import { model } from '../model/tree.ts'
import { type SD } from '../../../shared/fhir/index.ts'

type Tree = ReturnType<typeof model>
export const filterOptions = [
  ['local', 'Overrides', 'Changed in this profile', 'SquarePen'],
  ['inherited', 'Inherited', 'Rules from parent profiles', 'GitBranch'],
  ['support', 'Must Support', 'Local and inherited flags', 'SquareCheck'],
  ['required', 'Required', 'Minimum of one or more', 'CheckCircle2'],
  ['slices', 'Slices', 'Named slices and reslices', 'Split'],
  ['bindings', 'Bindings', 'Elements with a value set binding', 'Link2'],
  ['issues', 'Issues', 'Rule issues and linked example findings', 'TriangleAlert'],
] as const
export type Filter = (typeof filterOptions)[number][0]
export type Findings = Map<string, Set<string>>

export function ancestors(id: string) {
  const path: string[] = []
  for (let up = parent(id); up; up = parent(up)) path.push(up)
  return path.reverse()
}

// A general query projects one more layer, even for recursive references.
export function searchTree(tree: Tree, sd: SD, profiles: SD[], core: any) {
  return model(sd, profiles, core, tree.ids.filter(tree.canExpand))
}

// Accept element IDs, example array offsets, and FSH slice paths. Preserve
// [x] on choices and distinguish subsequent reslices from child slices.
export function searchPath(text: string) {
  return text.trim().replace(/\[([\w/-]+)\]/g, (token, name, index, path) => {
    if (name === 'x') return token
    if (/^\d+$/.test(name)) return ''
    return (path[index - 1] === ']' && !path.slice(0, index).endsWith('[x]') ? '/' : ':') + name
  })
}

// A pasted deep path should open its own ancestors only. Do not expand the
// entire datatype graph based on the depth of an arbitrary search string.
export function pathTree(tree: Tree, sd: SD, profiles: SD[], core: any, open: string[], text: string) {
  const path = searchPath(text)
  if (!path.includes('.') || path.length > 600) return tree
  const id = path.toLowerCase().startsWith(sd.type.toLowerCase() + '.')
    ? sd.type + path.slice(sd.type.length)
    : sd.type + '.' + path
  if (tree.elements.has(id)) return tree
  const parents = ancestors(id)
  if (parents.length > 44 || !tree.elements.has(parents[1])) return tree
  return model(sd, profiles, core, [...open, ...parents])
}

export function filterIndex(tree: Tree, findings: Findings) {
  const inherited = new Set<string>()
  for (const profile of tree.chain.slice(0, -1))
    for (const rule of entries(profile))
      if (Object.keys(rule).some((k) => k !== 'id' && k !== 'path')) inherited.add(rule.id)
  const sets: Record<Filter, Set<string>> = {
    local: new Set(tree.local.keys()),
    inherited,
    support: new Set(),
    required: new Set(),
    slices: new Set(),
    bindings: new Set(),
    issues: new Set(findings.keys()),
  }
  for (const [id, e] of tree.elements) {
    if (e.mustSupport) sets.support.add(id)
    if (e.min > 0) sets.required.add(id)
    if (e.sliceName) sets.slices.add(id)
    if (e.binding) sets.bindings.add(id)
  }
  return sets
}

const searchKeys = new WeakMap<Tree, { id: string; path: string; description: string }[]>()
function keys(tree: Tree) {
  let rows = searchKeys.get(tree)
  if (!rows) {
    rows = tree.ids.map((id) => {
      const e = tree.elements.get(id)!
      return { id, path: id.toLowerCase(), description: String(e.short ?? '').toLowerCase() }
    })
    searchKeys.set(tree, rows)
  }
  return rows
}

export function explorerRows(
  tree: Tree,
  open: string[],
  query: string,
  selected: Filter[],
  index?: ReturnType<typeof filterIndex>
) {
  const requested = searchPath(query)
  const q = requested.toLowerCase()
  const expanded = new Set(open)
  const visible = new Set<string>()
  const matches: string[] = []
  if (!q && !selected.length) {
    function visit(id: string) {
      visible.add(id)
      if (expanded.has(id)) for (const child of tree.children.get(id) || []) visit(child)
    }
    visit(tree.ids[0])
    return { ids: [...visible], expanded, first: '', matches, hits: new Set<string>() }
  }
  const sets = selected.length ? index ?? filterIndex(tree, new Map()) : undefined
  let exact = '',
    suffix = '',
    name = ''
  expanded.clear()
  const terms = q.split(/\s+/)
  const hits = new Set<string>()
  for (const { id, path, description } of keys(tree)) {
    if (sets && selected.some((f) => !sets[f].has(id))) continue
    if (q && terms.some((t) => !path.includes(t) && !description.includes(t))) continue
    if (q) {
      if (path === q || path.slice(path.indexOf('.') + 1) === q) {
        // Slice names are case sensitive even though the general search is not.
        if (!exact || id === requested || id.slice(id.indexOf('.') + 1) === requested) exact = id
      }
      if (!suffix && path.endsWith('.' + q)) suffix = id
      if (!name && label(id).toLowerCase() === q) name = id
    }
    visible.add(id)
    matches.push(id)
    hits.add(id)
    for (let ancestor = parent(id); ancestor && !expanded.has(ancestor); ancestor = parent(ancestor)) {
      visible.add(ancestor)
      expanded.add(ancestor)
    }
  }
  return {
    ids: tree.ids.filter((id) => visible.has(id)),
    expanded,
    first: exact || suffix || name || matches[0] || '',
    matches,
    hits,
  }
}

export function visibleSelection(id: string, open: string[]) {
  let selected = id
  for (let ancestor = parent(id); ancestor; ancestor = parent(ancestor)) {
    if (!open.includes(ancestor)) selected = ancestor
  }
  return selected
}

export function diagnosticTarget(tree: Tree, issue: any) {
  const path = Array.isArray(issue.path) ? issue.path.join('.') : ''
  const normalized = path.replace(/\[\d+\]/g, '')
  const constraint = issue['constraint-key']
  if (constraint) {
    const matches = [...tree.local.values()].filter((e) => e.constraint?.some((c) => c.key === constraint))
    if (matches.length === 1) return { id: matches[0].id as string, path: path || matches[0].id }
  }
  if (issue.type === 'FS1011') {
    const field = /^Required element '([a-zA-Z0-9]+(?:\[x\])?)' is missing$/.exec(issue.message)?.[1]
    const id = normalized + '.' + field
    if (field && tree.elements.get(id)?.min > 0) return { id, path: path + '.' + field }
  }
  if (tree.elements.has(normalized)) return { id: normalized, path }
  for (const [id, el] of tree.elements) {
    if (
      id.endsWith('[x]') &&
      el.type?.some((t) => id.slice(0, -3) + t.code[0]?.toUpperCase() + t.code.slice(1) === normalized)
    )
      return { id, path }
  }
  return { id: '', path }
}
