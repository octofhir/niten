import { guideSite } from './guideSite.mjs'
import { pageTree, linkTargets } from './pages.mjs'
import { terminologyWarnings } from './guideTerminology.mjs'
import { guideHtml } from './guideHtml.mjs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { snapshot } from './snapshot.mjs'
import { ordered } from '../src/model.ts'
import { resolvePackages } from '../src/guideSettings.mjs'

const packer =
  process.env.NITEN_PACKAGES ||
  fileURLToPath(
    new URL(
      '../engine/target/debug/niten-packages' + (process.platform === 'win32' ? '.exe' : ''),
      import.meta.url
    )
  )
export function buildGuide(w, core, fhirVersion, guide, format = 'tgz', examples = []) {
  if (!['html', 'site', 'tgz', 'check'].includes(format)) throw Error('Choose html, site, check or tgz.')
  const dependencies = resolvePackages(w, fhirVersion, guide)
  const { packageId, version, title, publisher, canonical, terminology = [], description } = guide
  const base = canonical.replace(/\/+$/, '')
  const pins = w.dependencies ?? {}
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
  const exampleIndex = []
  for (const { url, resource: sample } of examples) {
    const { resourceType, id } = sample
    const filename = resourceType + '-' + id + '.json'
    if (
      paths.has(filename.toLowerCase()) ||
      filename.toLowerCase() === 'implementationguide-' + packageId + '.json'
    )
      throw Error('Example conflicts with a guide resource.')
    size += Buffer.byteLength(JSON.stringify(sample))
    if (size > 60 * 1024 * 1024) throw Error('Package resources exceed 60 MiB.')
    files['example/' + filename] = sample
    exampleIndex.push({ filename, resourceType, id })
    resource.push({
      reference: { reference: resourceType + '/' + id },
      name: id,
      ...(fhirVersion === '4.0.1' ? { exampleCanonical: url } : { isExample: true, profile: [url] }),
    })
  }
  if (examples.length) files['example/.index.json'] = { 'index-version': 1, files: exampleIndex }
  const items = index.map((i) => files[i.filename])
  const targets = linkTargets(guide.pages, items)
  const { page, contained } = pageTree(guide.pages, fhirVersion === '4.0.1', targets)
  add({
    ...(contained && { contained }),
    resourceType: 'ImplementationGuide',
    id: packageId,
    url: base + '/ImplementationGuide/' + packageId,
    version,
    name: 'Guide' + packageId.replace(/[^A-Za-z0-9]/g, ''),
    title,
    status: 'draft',
    ...(description ? { description } : {}),
    packageId,
    ...(publisher ? { publisher } : {}),
    fhirVersion: [fhirVersion],
    definition: { resource, ...(page && { page }) },
  })
  files['package.json'] = {
    name: packageId,
    version,
    'tools-version': 3,
    type: 'fhir.ig',
    canonical: base,
    url: base,
    title,
    description: description || title,
    fhirVersions: [fhirVersion],
    dependencies,
    ...(publisher ? { author: publisher } : {}),
  }
  files['.index.json'] = { 'index-version': 1, files: index }
  const blocked = examples.find((e) => e.status === 'failed' || e.status === 'incomplete')
  const summary = {
    terminologyWarnings: terminologyWarnings(w, guide),
    fhirVersion,
    dependencies,
    resources: index.length + examples.length,
    pageCount: guide.pages?.length ?? 0,
    exampleCount: examples.length,
    checks: examples.map(({ name, url, index, status, errors, warnings }) => ({
      name,
      url,
      index,
      status,
      errors,
      warnings,
    })),
  }
  if (format === 'check')
    return {
      ...summary,
      ok: !blocked,
      artifacts: index.map(({ resourceType, id }) => resourceType + '/' + id),
    }
  if (blocked)
    throw Error(
      blocked.name +
        ' example ' +
        (blocked.index + 1) +
        (blocked.status === 'incomplete' ? ' has incomplete validation.' : ' failed validation.') +
        ' Check the example in the editor or deselect it.'
    )
  function archive() {
    const result = spawnSync(packer, ['--pack'], {
      input: JSON.stringify(files),
      timeout: 45000,
      maxBuffer: 34 * 1024 * 1024,
    })
    if (result.error) throw result.error
    if (result.status !== 0) throw Error(result.stderr.toString().slice(0, 500) || 'Package build failed.')
    return result.stdout
  }
  const bytes =
    format === 'site'
      ? guideSite(files, items, examples, guide.pages, targets)
      : format === 'html'
      ? Buffer.from(guideHtml(files, index, examples, guide.pages))
      : archive()
  if (bytes.length > 64 * 1024 * 1024) throw Error('Guide output exceeds 64 MiB.')
  return {
    ...summary,
    filename: packageId + '-' + version + (format === 'site' ? '.site.zip' : '.' + format),
    sha256: createHash('sha256').update(bytes).digest('hex'),
    contentBase64: bytes.toString('base64'),
  }
}
