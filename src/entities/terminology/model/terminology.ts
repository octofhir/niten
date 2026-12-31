import {
  systemFor,
  mapGroup,
  editableMap,
  validateMap,
  validateLabels,
  checkLanguage,
} from './conceptMap.ts'
import { slug, type SD } from '../../../shared/fhir/index.ts'

export type TermKind = 'ValueSet' | 'CodeSystem' | 'ConceptMap'
export function blankTerm(resourceType: TermKind, r4 = true): SD {
  if (resourceType === 'ConceptMap') return { resourceType, status: 'draft', name: '', group: [mapGroup(r4)] }
  return {
    resourceType,
    status: 'draft',
    name: '',
    ...(resourceType === 'CodeSystem'
      ? { content: 'complete', caseSensitive: true, concept: [{ code: '' }] }
      : { compose: { include: [] } }),
  }
}
export function termId(name: string) {
  return slug(name || '').replaceAll('_', '-')
}
export function flatCodes(list: SD[] = []): SD[] {
  return list.flatMap((c) => [c, ...flatCodes(c.concept)])
}
export function editableTerm(term: SD) {
  if (term.resourceType === 'ConceptMap') return editableMap(term)
  if (term.resourceType === 'CodeSystem')
    return Array.isArray(term.concept) && ['complete', 'fragment', undefined].includes(term.content)
  return !term.expansion && Array.isArray(term.compose?.include)
}

function uniqueCodes(list: SD[], sensitive: boolean) {
  const seen = new Set<string>()
  for (const c of list) {
    validateLabels(c)
    const code = c.code
    if (typeof code !== 'string' || !/^\S+(?: \S+)*$/.test(code))
      throw Error('Enter a code for every row. Avoid leading, trailing or repeated spaces.')
    const key = sensitive ? code : code.toLowerCase()
    if (seen.has(key)) throw Error('Duplicate code: ' + code)
    seen.add(key)
  }
}

function checkReferences(root: SD, terms: SD[]) {
  const path = new Set<string>(),
    done = new Set<string>()
  function visit(t: SD) {
    if (path.has(t.url)) throw Error('Circular value set reference: ' + t.url)
    if (done.has(t.url)) return
    path.add(t.url)
    for (const part of [...(t.compose?.include ?? []), ...(t.compose?.exclude ?? [])]) {
      for (const ref of part.valueSet ?? []) {
        const [url, version] = ref.split('|')
        const target = terms.find((r) => r.resourceType === 'ValueSet' && r.url === url)
        if (target && (!version || version === target.version)) visit(target)
      }
    }
    path.delete(t.url)
    done.add(t.url)
  }
  visit(root)
}

// Work on a copy. Failed checks and cancelled edits must never mutate the workspace.
export function prepareTerm(draft: SD, others: SD[], base: string, original?: SD, r4 = true) {
  const t = structuredClone(draft)
  if (
    original &&
    (t.url !== original.url || t.resourceType !== original.resourceType || t.id !== original.id)
  )
    throw Error('Keep the original identity when editing terminology.')
  if (!editableTerm(t)) throw Error('This resource is available for inspection only.')
  if (!original) {
    if (!/^[A-Z][a-zA-Z0-9_]{0,253}$/.test(t.name))
      throw Error('Start the name with a capital letter. Use letters, digits or underscores.')
    t.id = termId(t.name)
    if (t.id.length > 64) throw Error('Choose a shorter name for the FHIR id.')
    t.url ||= base.replace(/\/+$/, '') + '/' + t.resourceType + '/' + t.id
  }
  if (!/^https?:\/\/[^\s|#]+$/.test(t.url)) throw Error('Enter an absolute canonical URL.')
  if (others.some((r) => r.url === t.url)) throw Error('Duplicate terminology URL: ' + t.url)
  if (t.id && others.some((r) => r.resourceType === t.resourceType && r.id === t.id))
    throw Error('Duplicate ' + t.resourceType + ' id: ' + t.id)
  if (t.version && /[|#\s]/.test(t.version))
    throw Error('Enter a version without spaces, pipes or fragments.')
  if (!['active', 'retired', 'draft', 'unknown'].includes(t.status))
    throw Error('Choose a publication status.')
  if (t.language) checkLanguage(t.language)
  if (t.resourceType === 'ConceptMap') {
    validateMap(t, r4, others)
    return t
  }
  if (t.resourceType === 'CodeSystem') {
    const codes = flatCodes(t.concept)
    if (!codes.length) throw Error('Add at least one concept.')
    uniqueCodes(codes, t.caseSensitive !== false)
    if (t.content === 'complete') {
      t.count = codes.length
      if (original) {
        const current = new Set(codes.map((c) => (t.caseSensitive === false ? c.code.toLowerCase() : c.code)))
        const prior = new Set(
          flatCodes(original.concept).map((c) =>
            original.caseSensitive === false ? c.code.toLowerCase() : c.code
          )
        )
        for (const map of others.filter((r) => r.resourceType === 'ConceptMap')) {
          for (const group of map.group) {
            for (const side of ['source', 'target']) {
              if (!systemFor([t], group[side], group[side + 'Version'])) continue
              for (const element of group.element) {
                for (const { code } of side === 'source' ? [element] : element.target ?? []) {
                  if (
                    code &&
                    prior.has(original.caseSensitive === false ? code.toLowerCase() : code) &&
                    !current.has(t.caseSensitive === false ? code.toLowerCase() : code)
                  )
                    throw Error(
                      'Code ' +
                        code +
                        ' is still referenced by ' +
                        (map.name || map.url) +
                        '. Edit the concept map first.'
                    )
                }
              }
            }
          }
        }
        for (const set of others.filter((r) => r.resourceType === 'ValueSet' && r.compose)) {
          for (const rule of [...(set.compose.include ?? []), ...(set.compose.exclude ?? [])]) {
            if (rule.system !== t.url || (rule.version && rule.version !== t.version)) continue
            for (const { code } of rule.concept ?? []) {
              if (
                prior.has(original.caseSensitive === false ? code.toLowerCase() : code) &&
                !current.has(t.caseSensitive === false ? code.toLowerCase() : code)
              )
                throw Error(
                  'Code ' +
                    code +
                    ' is still referenced by ' +
                    (set.name || set.url) +
                    '. Edit the value set first.'
                )
            }
          }
        }
      }
    }
    if (t.concept.some((c) => c.concept?.length) && !t.hierarchyMeaning)
      throw Error('Choose a hierarchy meaning for nested concepts.')
  } else {
    if (!t.compose.include.length) throw Error('Add at least one inclusion rule.')
    for (const part of [...t.compose.include, ...(t.compose.exclude ?? [])]) {
      if (!part.system && !part.valueSet?.length) throw Error('Specify a code system or a value set.')
      if (part.concept && !part.concept.length) throw Error('Add at least one code or remove the rule.')
      if (part.filter && part.concept) throw Error('Use separate clauses for concepts and filters.')
      for (const f of part.filter ?? []) {
        if (!f.op || !f.property?.trim() || !f.value?.trim())
          throw Error('Complete the filter property, operator and value.')
        if (f.op === 'exists' && !['true', 'false'].includes(f.value))
          throw Error('The exists filter requires true or false.')
      }
      if (part.system?.includes('|')) throw Error('Enter the code system version in its own field.')
      if (part.version && !part.system) throw Error('A system version needs a system.')
      if (part.version && /[|#\s]/.test(part.version)) throw Error('Invalid code system version.')
      if (part.concept) {
        const system = others.find(
          (r) =>
            r.resourceType === 'CodeSystem' &&
            r.url === part.system &&
            (!part.version || r.version === part.version)
        )
        uniqueCodes(part.concept, system?.caseSensitive !== false)
        if (system?.content === 'complete') {
          const key = (s: string) => (system.caseSensitive === false ? s.toLowerCase() : s)
          const allowed = new Set(flatCodes(system.concept).map((c) => key(c.code)))
          for (const c of part.concept)
            if (!allowed.has(key(c.code))) throw Error('Unknown code ' + c.code + ' in ' + part.system)
        }
      }
    }
    checkReferences(t, [t, ...others])
  }
  return t
}
