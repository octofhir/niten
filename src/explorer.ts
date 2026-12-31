import { label, model, parent, type SD } from './model.ts'

type Tree = ReturnType<typeof model>

// Project a single additional layer from the current tree. Never walk the
// generated children recursively (e.g. Extension.extension, Questionnaire.item).
export function searchTree(tree: Tree, sd: SD, profiles: SD[], core: any) {
  return model(sd, profiles, core, tree.ids.filter(tree.canExpand))
}

export function explorerRows(tree: Tree, open: string[], query: string, changedOnly: boolean) {
  const q = query.trim().toLowerCase()
  const expanded = new Set(open)
  const visible = new Set<string>()
  let first = ''
  let exact = ''
  if (!q && !changedOnly) {
    // IDs are in parent-before-child order.
    for (const id of tree.ids) {
      const ancestor = parent(id)
      if (!ancestor || (visible.has(ancestor) && expanded.has(ancestor))) visible.add(id)
    }
    return { ids: [...visible], expanded, first: '' }
  }
  expanded.clear()
  for (const id of tree.ids) {
    if (changedOnly && !tree.local.has(id)) continue
    const path = id.toLowerCase()
    if (q && !path.includes(q) && !String(tree.elements.get(id)?.short ?? '').toLowerCase().includes(q)) continue
    if (!exact && (path === q || path.endsWith('.' + q) || label(id).toLowerCase() === q)) exact = id
    if (!first) first = id
    visible.add(id)
    for (let ancestor = parent(id); ancestor && !expanded.has(ancestor); ancestor = parent(ancestor)) {
      visible.add(ancestor)
      expanded.add(ancestor)
    }
  }
  return {
    ids: tree.ids.filter((id) => visible.has(id)),
    expanded,
    first: exact || first,
  }
}

export function visibleSelection(id: string, open: string[]) {
  let selected = id
  for (let ancestor = parent(id); ancestor; ancestor = parent(ancestor)) {
    if (!open.includes(ancestor)) selected = ancestor
  }
  return selected
}
