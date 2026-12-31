import { release } from '../config/release.ts'
import { validateMap, validateLabels } from '../../terminology/@x/workspace.ts'
import { type SD, slug } from '../../../shared/fhir/index.ts'
import { checkName, checkUrl } from './checkImport.ts'
import { work } from './session.ts'
import { commit } from './history.ts'

export const terms = () => work().terminology || []
export const isTerm = (resource: SD) =>
  ['CodeSystem', 'ValueSet', 'ConceptMap'].includes(resource?.resourceType)
export const termName = (r: SD) => r.title || r.name || r.id || r.url

export function resources(json: SD | SD[]): SD[] {
  const items = Array.isArray(json)
    ? json
    : json?.resourceType === 'Bundle'
    ? json.entry?.map((e) => e?.resource)
    : [json]
  if (!items?.length || items.some((item) => !item?.resourceType))
    throw Error('Expected one or more FHIR resources.')
  return items
}

export function checkCanonical(uri: string) {
  if (typeof uri !== 'string' || !/^(?:https?:\/\/|urn:)[^\s|#]+(?:\|[^\s|#]+)?$/.test(uri))
    throw Error('Enter an absolute canonical URI, optionally followed by |version.')
}

export function newSet(form: FormData) {
  const field = (name: string) => String(form.get(name) || '').trim()
  const name = field('name')
  checkName(name)
  const id = slug(name).replace(/_/g, '-')
  if (id.length > 64) throw Error('Choose a shorter name for the value set.')
  const url = field('url') || 'https://example.org/fhir/ValueSet/' + id
  const system = field('system')
  checkCanonical(url)
  checkCanonical(system)
  if (url.includes('|') || system.includes('|'))
    throw Error('Use unversioned URLs for the value set and code system.')
  const seen = new Set<string>()
  const concept = field('codes')
    .split(/\r?\n/)
    .map((line, i) => {
      const trimmed = line.trim()
      if (!trimmed) return
      const [code, ...parts] = trimmed.split('|').map((s) => s.trim())
      if (!code || !/^\S+(?: \S+)*$/.test(code)) throw Error('Invalid code on line ' + (i + 1) + '.')
      if (seen.has(code)) throw Error('Duplicate code on line ' + (i + 1) + ': ' + code)
      seen.add(code)
      return { code, ...(parts.join('|') && { display: parts.join('|') }) }
    })
    .filter(Boolean)
  if (!concept.length) throw Error('Provide at least one code.')
  return {
    resourceType: 'ValueSet',
    status: 'draft',
    id,
    name,
    url,
    compose: { include: [{ system, concept }] },
  }
}

function validateCodes(items: SD[], property: 'concept' | 'contains', depth = 0) {
  if (!Array.isArray(items) || !items.length) throw Error('Expected a list of ' + property + ' entries.')
  if (depth > 50) throw Error('Code hierarchy is too deep.')
  for (const item of items) {
    if (!item || (item.display != null && typeof item.display !== 'string'))
      throw Error('Invalid concept or display text.')
    if (property === 'concept' || item.code != null || !item.contains) {
      if (typeof item.code !== 'string' || !/^\S+(?: \S+)*$/.test(item.code))
        throw Error('Expected a non-empty code.')
    }
    validateLabels(item)
    if (item.system != null) checkCanonical(item.system)
    if (item[property]) validateCodes(item[property], property, depth + 1)
  }
}

function validateClause(part: SD) {
  if (!part?.system && !part?.valueSet?.length)
    throw Error('Each include or exclude needs a system or a value set.')
  if (part.system != null) checkCanonical(part.system)
  if (part.valueSet != null) {
    if (!Array.isArray(part.valueSet) || !part.valueSet.length)
      throw Error('Expected a list of value set URLs.')
    part.valueSet.forEach(checkCanonical)
  }
  if ((part.concept || part.filter) && !part.system) throw Error('Codes and filters need a system.')
  if (part.concept && part.filter) throw Error('Use either codes or filters in the same clause.')
  if (part.concept != null) validateCodes(part.concept, 'concept')
  if (part.filter != null) {
    if (
      !Array.isArray(part.filter) ||
      !part.filter.length ||
      part.filter.some((f) =>
        ['property', 'op', 'value'].some((field) => typeof f?.[field] !== 'string' || !f[field].trim())
      )
    )
      throw Error('A filter needs a property, op and value.')
  }
}

export function validateTerms(input: SD[], existing: SD[] = []) {
  if (!Array.isArray(input)) throw Error('Expected a list of terminology resources.')
  const seen = new Set(existing.map((t) => t.resourceType + '|' + t.url))
  for (const r of input) {
    if (!isTerm(r)) throw Error('Use FHIR ValueSet, CodeSystem or ConceptMap resources.')
    if (['url', 'title', 'id', 'name', 'version'].some((f) => r[f] != null && typeof r[f] !== 'string'))
      throw Error('Invalid terminology metadata.')
    checkUrl(r.url)
    const id = r.resourceType + '|' + r.url
    if (seen.has(id)) throw Error('Duplicate ' + r.resourceType + ' URL: ' + r.url)
    seen.add(id)
    if (r.resourceType === 'ConceptMap') {
      validateMap(r, release === 'R4')
    } else if (r.resourceType === 'CodeSystem') {
      validateCodes(r.concept, 'concept')
    } else if (r.expansion?.contains) {
      validateCodes(r.expansion.contains, 'contains')
    } else {
      if (!Array.isArray(r.compose?.include) || !r.compose.include.length)
        throw Error('Supply expansion.contains or compose.include.')
      r.compose.include.forEach(validateClause)
      if (r.compose.exclude != null) {
        if (!Array.isArray(r.compose.exclude)) throw Error('Expected a list of exclusions.')
        r.compose.exclude.forEach(validateClause)
      }
    }
  }
  return input
}

export function addTerms(resources: SD[]) {
  validateTerms(resources, terms())
  commit((w) => {
    w.terminology = [...(w.terminology || []), ...resources]
  })
}

export function removeTerm(resource: SD) {
  const label = resource.resourceType === 'ValueSet' ? 'Profile bindings' : 'Value set references'
  if (confirm('Remove ' + termName(resource) + ' from this workspace? ' + label + ' will keep their URLs.')) {
    commit((w) => {
      w.terminology = w.terminology.filter(
        (t) => t.url !== resource.url || t.resourceType !== resource.resourceType
      )
    })
  }
}

// Show only explicitly supplied codes. A system-only include is not an expansion.
export function preview(resource: SD) {
  const examples: string[] = []
  let count = 0
  function walk(nodes: SD[], property: 'concept' | 'contains') {
    for (const item of nodes) {
      if (item.code) {
        count++
        if (examples.length < 5) examples.push(item.code + (item.display ? ' · ' + item.display : ''))
      }
      if (item[property]) walk(item[property], property)
    }
  }
  if (resource.resourceType === 'CodeSystem') walk(resource.concept || [], 'concept')
  else if (resource.expansion?.contains) walk(resource.expansion.contains, 'contains')
  else for (const include of resource.compose?.include || []) walk(include.concept || [], 'concept')
  if (resource.resourceType === 'ConceptMap') {
    for (const g of resource.group)
      for (const e of g.element) {
        count++
        if (examples.length < 5)
          examples.push(
            e.code + ' → ' + (e.target?.map((t) => t.code || 'Unmapped').join(', ') || 'Unmapped')
          )
      }
  }
  const composed = resource.resourceType === 'ValueSet' && !resource.expansion?.contains
  const complex =
    composed &&
    (resource.compose.exclude?.length ||
      resource.compose.include.some((part) => part.filter || part.valueSet || !part.concept))
  return { count, examples, complex }
}
