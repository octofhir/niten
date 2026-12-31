import { type SD } from '../../../shared/fhir/index.ts'

export const equivalences = [
  'equivalent',
  'relatedto',
  'equal',
  'wider',
  'subsumes',
  'narrower',
  'specializes',
  'inexact',
  'disjoint',
]
export const relationships = [
  'equivalent',
  'related-to',
  'source-is-narrower-than-target',
  'source-is-broader-than-target',
  'not-related-to',
]
export function targetRow(r4: boolean) {
  return { code: '', [r4 ? 'equivalence' : 'relationship']: 'equivalent' }
}
export function sourceRow(r4: boolean) {
  return { code: '', target: [targetRow(r4)] }
}
export function mapGroup(r4: boolean) {
  return { source: '', target: '', element: [sourceRow(r4)] }
}
export function unmatched(row: SD) {
  return row.noMap === true || row.target?.[0]?.equivalence === 'unmatched'
}

export function checkLanguage(language: string) {
  if (typeof language !== 'string' || !language.trim())
    throw Error('Enter a language tag such as en, fr or pt-BR.')
  try {
    return Intl.getCanonicalLocales(language)[0]
  } catch {
    throw Error('Invalid language tag: ' + language)
  }
}
export function validateLabels(c: SD) {
  if (c.designation === undefined) return
  if (!Array.isArray(c.designation) || !c.designation.length) throw Error('Expected a list of designations.')
  const seen = new Set()
  for (const d of c.designation) {
    if (!d || typeof d.value !== 'string' || !d.value.trim())
      throw Error('Enter a designation for ' + c.code + '.')
    const language = d.language === undefined ? '' : checkLanguage(d.language)
    const key = JSON.stringify([language, d.use?.system, d.use?.code, d.value])
    if (seen.has(key)) throw Error('Duplicate designation for ' + c.code + '.')
    seen.add(key)
  }
}
export function localized(c: SD | undefined, language: string) {
  if (!c || !language) return undefined
  const tag = checkLanguage(language).toLowerCase()
  for (const candidate of new Set([tag, tag.split('-')[0]])) {
    const found = c.designation?.find(
      (d) => d?.language && checkLanguage(d.language).toLowerCase() === candidate
    )
    if (found) return found.value
  }
}
export function systemFor(resources: SD[], ref: string, version?: string) {
  const [url, pin] = ref.split('|')
  return resources.find(
    (t) =>
      t.resourceType === 'CodeSystem' &&
      t.url === url &&
      (!(version || pin) || t.version === (version || pin))
  )
}
export function codeIndex(system?: SD) {
  const entries = new Map<string, SD>()
  const key = (value: string) => (system?.caseSensitive === false ? value.toLowerCase() : value)
  function walk(list: SD[]) {
    for (const c of list) {
      entries.set(key(c.code), c)
      if (c.concept) walk(c.concept)
    }
  }
  walk(system?.concept ?? [])
  return { get: (code: string) => entries.get(key(code)), key, entries }
}
export function editableMap(map: SD) {
  return (
    Array.isArray(map.group) &&
    map.group.every(
      (g) =>
        g &&
        g.unmapped === undefined &&
        Array.isArray(g.element) &&
        g.element.every(
          (e) =>
            e &&
            e.valueSet === undefined &&
            (!e.target ||
              (Array.isArray(e.target) &&
                e.target.every(
                  (t) => t && t.valueSet === undefined && t.dependsOn === undefined && t.product === undefined
                )))
        )
    )
  )
}
export function validateMap(map: SD, r4: boolean, resources: SD[] = []) {
  if (!editableMap(map) || !map.group.length) throw Error('Add a mapping group with explicit codes.')
  const pairs = new Set()
  const relation = r4 ? 'equivalence' : 'relationship'
  for (const g of map.group) {
    const indexes = ['source', 'target'].map((side) => {
      const ref = g[side],
        version = g[side + 'Version']
      if (typeof ref !== 'string' || !/^(?:https?:\/\/|urn:)[^\s|#]+(?:\|[^\s|#]+)?$/.test(ref))
        throw Error('Enter a valid ' + side + ' system URL.')
      if ((r4 && ref.includes('|')) || (!r4 && version !== undefined))
        throw Error('Use the system version format for this FHIR release.')
      if (version !== undefined && (typeof version !== 'string' || !version || /[\s|#]/.test(version)))
        throw Error('Invalid system version.')
      const system = systemFor(resources, ref, version)
      const idx = codeIndex(system)
      return (code: string) => {
        if (typeof code !== 'string' || !/^\S+(?: \S+)*$/.test(code))
          throw Error('Enter a valid ' + side + ' code.')
        if (system?.content === 'complete' && !idx.get(code))
          throw Error('Unknown ' + side + ' code: ' + code)
        return idx.key(code)
      }
    })
    if (!g.element.length) throw Error('Each mapping group needs a source code.')
    for (const e of g.element) {
      const source = indexes[0](e.code)
      const key = JSON.stringify([g.source, g.sourceVersion, g.target, g.targetVersion, source])
      if (pairs.has(key)) throw Error('Duplicate source code. Add another target to the same row.')
      pairs.add(key)
      if (
        e.noMap !== undefined &&
        (r4 || typeof e.noMap !== 'boolean' || (e.noMap && e.target !== undefined))
      )
        throw Error('Invalid noMap for this release or target.')
      if (e.noMap) continue
      if (!e.target?.length) throw Error('Add a target or mark the source unmapped.')
      const codes = new Set()
      for (const t of e.target) {
        if (t[r4 ? 'relationship' : 'equivalence'] !== undefined)
          throw Error('Unexpected mapping field for this FHIR release.')
        const rel = t[relation]
        if (r4 && rel === 'unmatched') {
          if (e.target.length !== 1 || t.code !== undefined)
            throw Error('Unmatched must be the only target and have no code.')
          continue
        }
        if (!(r4 ? equivalences : relationships).includes(rel))
          throw Error('Unknown mapping ' + relation + '.')
        const code = indexes[1](t.code)
        if (codes.has(code)) throw Error('Duplicate target code: ' + t.code)
        codes.add(code)
        if (
          (r4
            ? ['narrower', 'inexact'].includes(rel)
            : map.status !== 'draft' && ['source-is-broader-than-target', 'not-related-to'].includes(rel)) &&
          !t.comment?.trim()
        )
          throw Error('Explain the ' + rel + ' mapping in a comment.')
      }
    }
  }
}

// Report explicit assertions only. Never infer a reverse mapping or a transitive match.
export function translateMap(
  map: SD,
  resources: SD[],
  system: string,
  code: string,
  language = '',
  target = ''
) {
  if (language) checkLanguage(language)
  if (!editableMap(map)) throw Error('Only direct code mappings are supported.')
  const result: SD[] = []
  for (const g of map.group) {
    const source = g.sourceVersion ? g.source + '|' + g.sourceVersion : g.source
    const dest = g.targetVersion ? g.target + '|' + g.targetVersion : g.target
    if (
      ![source, source.split('|')[0]].includes(system) ||
      (target && ![dest, dest.split('|')[0]].includes(target))
    )
      continue
    const src = codeIndex(systemFor(resources, source))
    const dst = codeIndex(systemFor(resources, dest))
    for (const e of g.element) {
      if (src.key(e.code) !== src.key(code)) continue
      if (unmatched(e)) {
        result.push({ source, target: dest, noMap: true })
        continue
      }
      for (const t of e.target) {
        const c = dst.get(t.code)
        result.push({
          source,
          target: dest,
          code: t.code,
          display: localized(c, language) || t.display || c?.display,
          relationship: t.relationship ?? t.equivalence,
          comment: t.comment,
        })
      }
    }
  }
  return result
}
