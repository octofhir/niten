import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { snapshot } from './snapshot.mjs'
import { ordered } from '../src/model.ts'
import { releases } from '../src/releases.ts'

const packer =
  process.env.NITEN_PACKAGES ||
  fileURLToPath(
    new URL(
      '../engine/target/debug/niten-packages' + (process.platform === 'win32' ? '.exe' : ''),
      import.meta.url
    )
  )
const semver =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][\da-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][\da-zA-Z-]*))*)?$/
export function buildGuide(w, core, fhirVersion, guide) {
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
  const base = canonical.replace(/\/+$/, '')
  const pins = w.dependencies ?? {}
  const deps = new Map()
  function pin(name, v) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(name) || !semver.test(v))
      throw Error('Expected a package dependency with an exact version. Check ' + name)

    if (name === packageId || (deps.has(name) && deps.get(name) !== v))
      throw Error('Conflicting package dependency ' + name)
    deps.set(name, v)
  }
  pin('hl7.fhir.' + releases[fhirVersion].toLowerCase() + '.core', fhirVersion)
  for (const p of Object.values(pins)) pin(p.name, p.version)
  const files = Object.create(null),
    index = [],
    urls = new Set(),
    paths = new Set()
  let size = 0
  function add(resource) {
    const { resourceType, id, url } = resource
    if (typeof id !== 'string' || !/^[A-Za-z0-9.-]{1,64}$/.test(id))
      throw Error('Missing or invalid FHIR id for ' + url)
    const filename = resourceType + '-' + id + '.json'
    if (paths.has(filename.toLowerCase()) || urls.has(url))
      throw Error('Duplicate package resource ' + filename)
    paths.add(filename.toLowerCase())
    urls.add(url)
    const content = { version, ...resource }
    size += Buffer.byteLength(JSON.stringify(content))
    if (size > 60 * 1024 * 1024) throw Error('Package resources exceed 60 MiB.')
    files[filename] = content
    index.push({ filename, resourceType, id, url, version: content.version })
  }
  for (const p of w.profiles)
    if (!Object.hasOwn(pins, p.url)) add(snapshot(ordered(p, w.profiles, core), w.profiles, pins))
  if (!Array.isArray(terminology)) throw Error('Select terminology by canonical URL.')
  for (const url of terminology) {
    const matches = (w.terminology ?? []).filter((t) => t.url === url)
    if (matches.length !== 1) throw Error('Unknown or ambiguous terminology URL ' + url)
    const t = matches[0]
    add({ ...t, id: t.id ?? url.split('/').at(-1) })
  }
  const resource = index.map(({ resourceType, id, filename }) => ({
    reference: { reference: resourceType + '/' + id },
    name: files[filename].title || files[filename].name || id,
  }))
  add({
    resourceType: 'ImplementationGuide',
    id: packageId,
    url: base + '/ImplementationGuide/' + packageId,
    version,
    name: 'Guide' + packageId.replace(/[^A-Za-z0-9]/g, ''),
    title,
    status: 'draft',
    packageId,
    ...(publisher ? { publisher } : {}),
    fhirVersion: [fhirVersion],
    definition: { resource },
  })
  const dependencies = Object.fromEntries(deps)
  files['package.json'] = {
    name: packageId,
    version,
    'tools-version': 3,
    type: 'fhir.ig',
    canonical: base,
    url: base,
    title,
    description: title,
    fhirVersions: [fhirVersion],
    dependencies,
    ...(publisher ? { author: publisher } : {}),
  }
  files['.index.json'] = { 'index-version': 1, files: index }
  const result = spawnSync(packer, ['--pack'], {
    input: JSON.stringify(files),
    timeout: 45000,
    maxBuffer: 34 * 1024 * 1024,
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw Error(result.stderr.toString().slice(0, 500) || 'Package build failed.')
  return {
    fhirVersion,
    filename: packageId + '-' + version + '.tgz',
    sha256: createHash('sha256').update(result.stdout).digest('hex'),
    dependencies,
    resources: index.length,
    contentBase64: result.stdout.toString('base64'),
  }
}
