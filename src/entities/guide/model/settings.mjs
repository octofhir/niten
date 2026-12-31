import { validatePages } from './pages.ts'
import { releases } from '../../../shared/fhir/index.ts'

const semver =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][\da-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][\da-zA-Z-]*))*)?$/
export function validateGuide(guide) {
  if (
    !guide ||
    typeof guide !== 'object' ||
    Array.isArray(guide) ||
    Object.keys(guide).some(
      (k) =>
        ![
          'pages',
          'packageId',
          'version',
          'title',
          'publisher',
          'canonical',
          'terminology',
          'packages',
          'description',
        ].includes(k)
    )
  )
    throw Error('Invalid guide settings.')
  if (guide.pages !== undefined) validatePages(guide.pages)
  if (guide.description !== undefined && typeof guide.description !== 'string')
    throw Error('Enter a guide description.')

  const { packageId, version, title, publisher, canonical, terminology = [] } = guide ?? {}
  if (
    typeof packageId !== 'string' ||
    packageId.length > 64 ||
    !/^[a-z][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)+$/.test(packageId)
  )
    throw Error('Use a lowercase dotted package ID up to 64 characters.')
  if (typeof version !== 'string' || version.length > 120 || !semver.test(version))
    throw Error('Use an exact package version such as 0.1.0.')
  if (
    typeof title !== 'string' ||
    !title.trim() ||
    (publisher !== undefined && typeof publisher !== 'string')
  )
    throw Error('Provide a guide title and optional publisher.')
  if (
    typeof canonical !== 'string' ||
    !/^https?:\/\/[^\s?#|]+$/.test(canonical) ||
    !URL.canParse(canonical) ||
    new URL(canonical).username ||
    new URL(canonical).password
  )
    throw Error('Enter an HTTP(S) canonical base URL.')
  if (
    !Array.isArray(terminology) ||
    terminology.some((t) => typeof t !== 'string' || !t.trim()) ||
    new Set(terminology).size !== terminology.length
  )
    throw Error('Select unique terminology URLs.')
  if (
    guide.packages !== undefined &&
    (!guide.packages || typeof guide.packages !== 'object' || Array.isArray(guide.packages))
  )
    throw Error('Expected a package version map.')
  for (const [id, v] of Object.entries(guide.packages ?? {})) checkPin(id, v, packageId)
}
export function validGuide(g) {
  if (g === undefined) return true
  try {
    validateGuide(g)
    return true
  } catch {
    return false
  }
}
function checkPin(name, v, packageId) {
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(name) ||
    typeof v !== 'string' ||
    v.length > 120 ||
    !semver.test(v)
  )
    throw Error('Expected a package dependency with an exact version. Check ' + name)
  if (name === packageId) throw Error('Conflicting package dependency ' + name)
}
export function resolvePackages(w, fhirVersion, guide) {
  validateGuide(guide)
  const { packageId } = guide
  const pins = w.dependencies ?? {}
  const deps = new Map()
  function pin(name, v) {
    checkPin(name, v, packageId)
    if (name === packageId || (deps.has(name) && deps.get(name) !== v))
      throw Error('Conflicting package dependency ' + name)
    deps.set(name, v)
  }
  pin('hl7.fhir.' + releases[fhirVersion].toLowerCase() + '.core', fhirVersion)
  for (const p of Object.values(pins)) pin(p.name, p.version)
  for (const [name, version] of Object.entries(guide.packages ?? {})) pin(name, version)
  return Object.fromEntries(deps)
}
