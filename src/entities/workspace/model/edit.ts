import { model, entries, setRule, slice, sliceId, parent } from '../../profile/@x/workspace.ts'
import { type SD } from '../../../shared/fhir/index.ts'
import { core } from '../config/catalog.ts'
import { all } from './session.ts'
import { key, choose, tree } from './selection.ts'
import { show } from './layout.ts'
import { commit } from './history.ts'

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
