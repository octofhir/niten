import { type SD, type Element, HL7, canonical, slug } from '../../../shared/fhir/index.ts'
import { pathOf, sliceName, sliceId } from '../lib/paths.ts'

export function profile(
  name: string,
  type: string,
  base = HL7 + type,
  url = canonical + slug(name),
  fhirVersion = '4.0.1'
): SD {
  return {
    resourceType: 'StructureDefinition',
    id: slug(name),
    url,
    name,
    status: 'draft',
    fhirVersion,
    kind: type === 'Extension' ? 'complex-type' : 'resource',
    abstract: false,
    type,
    baseDefinition: base,
    derivation: 'constraint',
    differential: { element: [] },
  }
}
export const entries = (s: SD): Element[] => s.differential.element
export const rule = (sd: SD, id: string) => entries(sd).find((x) => x.id === id)
export function setRule(sd: SD, id: string, delta: Element) {
  const previous = rule(sd, id)
  const el = previous ?? { id, path: pathOf(id) }
  for (const [k, v] of Object.entries(delta)) {
    if (k === 'id' || k === 'path') continue
    if (v == null || v === '') delete el[k]
    else el[k] = v
  }
  if (Object.keys(el).length <= 2) {
    if (!previous) return
    sd.differential.element = entries(sd).filter((e) => e !== el)
  } else if (!previous) entries(sd).push(el)
  delete sd.snapshot
}
export function extension(name: string, code: string, context: string, url?: string, fhirVersion = '4.0.1') {
  const ex = profile(name, 'Extension', undefined, url, fhirVersion)
  ex.context = [{ type: 'element', expression: context }]
  setRule(ex, 'Extension.extension', { max: '0' })
  setRule(ex, 'Extension.url', { fixedUri: ex.url })
  setRule(ex, 'Extension.value[x]', { min: 1, type: [{ code }] })
  return ex
}
export function slice(
  sd: SD,
  id: string,
  name: string,
  kind: string,
  path: string,
  rules: string,
  min: number,
  max: string,
  ex?: SD,
  extra: { type: string; path: string }[] = [],
  ordered = false
) {
  const key = sliceId(id, name)
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(name)) throw Error('Invalid slice name.')
  if (rule(sd, key)) throw Error('This slice already exists.')
  const discriminator = [{ type: kind, path }, ...extra.map(({ type, path }) => ({ type, path }))]
  if (
    discriminator.some((d) => !d.path.trim()) ||
    new Set(discriminator.map((d) => d.type + '|' + d.path)).size !== discriminator.length
  )
    throw Error('Use distinct discriminators with non-empty paths.')
  const existing = rule(sd, id)?.slicing
  if (existing) {
    const d = existing.discriminator
    if (
      d?.length !== discriminator.length ||
      discriminator.some((v, i) => d[i].type !== v.type || d[i].path !== v.path)
    )
      throw Error('Use the existing discriminator for this group.')
  } else {
    setRule(sd, id, { slicing: { discriminator, ordered, rules } })
  }
  setRule(sd, key, {
    sliceName: sliceName(key),
    min,
    max,
    ...(ex ? { type: [{ code: 'Extension', profile: [ex.url] }] } : {}),
  })
  return key
}
export function starter(fhirVersion = '4.0.1') {
  const p = profile('CorePatient', 'Patient', undefined, undefined, fhirVersion)
  p.title = 'Core Patient'
  p.description = 'Core demographics for clinical exchange.'
  setRule(p, 'Patient.identifier', { min: 1, mustSupport: true })
  setRule(p, 'Patient.name', { min: 1, mustSupport: true, short: 'Patient’s legal or preferred name' })
  setRule(p, 'Patient.birthDate', { mustSupport: true })
  setRule(p, 'Patient.gender', { mustSupport: true })
  const o = profile('VitalSigns', 'Observation', undefined, undefined, fhirVersion)
  setRule(o, 'Observation.subject', {
    min: 1,
    mustSupport: true,
    type: [{ code: 'Reference', targetProfile: [p.url] }],
  })
  setRule(o, 'Observation.effective[x]', { min: 1, type: [{ code: 'dateTime' }] })
  return [p, o, extension('PatientAlias', 'string', 'Patient', undefined, fhirVersion)]
}
export function defaults(type: string) {
  const sample =
    type === 'Patient'
      ? {
          identifier: [{ system: 'https://example.org/mrn', value: 'P001' }],
          name: [{ family: 'Chen', given: ['Alex'] }],
          birthDate: '1990-05-14',
          gender: 'female',
        }
      : type === 'Observation'
      ? {
          status: 'final',
          code: { text: 'Heart rate' },
          subject: { reference: 'Patient/p1' },
          effectiveDateTime: '2025-01-01',
        }
      : {}
  return [{ resourceType: type, ...sample }, { resourceType: type }]
}
