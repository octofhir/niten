import { type Workspace } from './types.ts'
import { type Dependencies, validDependencies } from '../../package/@x/workspace.ts'
import { fhirVersion } from '../config/release.ts'
import { releaseOf, HL7, type SD } from '../../../shared/fhir/index.ts'
import { model, problems, entries } from '../../profile/@x/workspace.ts'
import { core } from '../config/catalog.ts'

export function checkName(n: string) {
  if (!/^[A-Z][a-zA-Z0-9_]{0,253}$/.test(n))
    throw Error('Start with a capital letter. Use letters, digits or underscores.')
}
export function checkUrl(v: string) {
  if (!/^https?:\/\/[^\s|#]+$/.test(v)) throw Error('Enter an absolute canonical URL.')
}
export function checkImport(
  ps: SD[],
  existing?: Workspace,
  examples: any = {},
  terminology: SD[] = [],
  pins?: Dependencies
) {
  if (
    !Array.isArray(ps) ||
    !examples ||
    typeof examples !== 'object' ||
    Object.values(examples).some((v) => !Array.isArray(v) || v.length > 50)
  )
    throw Error('Invalid project file.')
  const next = existing ? [...existing.profiles, ...ps] : ps
  if (!next.length || !Array.isArray(terminology)) throw Error('Invalid project resources.')
  if (!ps.length && !terminology.length) throw Error('No profiles or terminology found.')
  if (!validDependencies(ps, pins)) throw Error('Invalid package dependencies.')
  const dependencies = existing ? { ...existing.dependencies, ...pins } : pins
  if (releaseOf(next) !== fhirVersion)
    throw Error(
      'This project targets a different FHIR release. Open its workspace from the release selector before importing.'
    )
  const terms = existing ? [...existing.terminology, ...terminology] : terminology
  const identities = new Set<string>()
  for (const t of terms) {
    if (!t || !['ValueSet', 'CodeSystem', 'ConceptMap'].includes(t.resourceType) || typeof t.url !== 'string')
      throw Error('Expected a ValueSet, CodeSystem or ConceptMap with a URL.')
    checkUrl(t.url)
    const id = t.resourceType + ' ' + t.url
    if (identities.has(id)) throw Error('Duplicate ' + id)
    identities.add(id)
  }
  const seen = new Set()
  for (const p of next) {
    if (
      !p ||
      p.resourceType !== 'StructureDefinition' ||
      !Object.hasOwn(core, p.type) ||
      !p.differential ||
      !Array.isArray(p.differential.element) ||
      p.derivation !== 'constraint'
    )
      throw Error('Use a constraint profile with a differential.')
    if (p.type !== 'Extension' && core[p.type].kind !== 'resource')
      throw Error('Only resource profiles and extensions are supported.')
    if (!p.name || !p.url || !p.id || !p.status) throw Error('Missing required name, URL, ID or status.')
    if (typeof p.name !== 'string' || !p.name.trim()) throw Error('Invalid profile name.')
    if (!dependencies?.[p.url]) checkName(p.name)
    checkUrl(p.url)
    if (
      seen.has(p.url) ||
      next.some((x) => x !== p && x.name === p.name) ||
      Object.values(core).some((x: any) => x.url === p.url)
    )
      throw Error('Duplicate name or canonical URL: ' + p.name)
    seen.add(p.url)
    const [baseUrl, baseVersion] = String(p.baseDefinition).split('|')
    const parentSD = next.find((s) => s.url === baseUrl && (!baseVersion || baseVersion === s.version))
    if (
      !(baseUrl === HL7 + p.type && (!baseVersion || baseVersion === fhirVersion)) &&
      parentSD?.type !== p.type
    )
      throw Error('Load a matching parent first: ' + p.baseDefinition)
    if (
      entries(p).some(
        (e) =>
          !e ||
          ['type', 'constraint', 'mapping'].some((k) => e[k] && !Array.isArray(e[k])) ||
          e.type?.some(
            (t) =>
              !t ||
              typeof t.code !== 'string' ||
              ['profile', 'targetProfile'].some((k) => t[k] && !Array.isArray(t[k]))
          ) ||
          (e.slicing?.discriminator && !Array.isArray(e.slicing.discriminator))
      )
    )
      throw Error('Malformed differential.')
    if (
      !entries(p).every(
        (e) =>
          typeof e.id === 'string' &&
          typeof e.path === 'string' &&
          (e.id === p.type || e.id.startsWith(p.type + '.')) &&
          e.id.length < 600 &&
          e.id.split('.').length < 45
      )
    )
      throw Error('Invalid differential element ID or path.')
    if (new Set(entries(p).map((e) => e.id)).size !== entries(p).length) throw Error('Duplicate element ID.')
  }
  for (const p of ps) {
    const m = model(p, next, core, [])
    problems(p, m)
  }
  return { dependencies, next, terms }
}
