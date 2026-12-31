import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { model, problems, entries, lineage, sliceName } from '../../src/entities/profile/index.ts'
import { releaseOf, releases } from '../../src/shared/fhir/index.ts'

// The UI catalogue intentionally omits constraints, mappings and base metadata.
// Use the full, versioned HL7 snapshots and rebuild even for imported profiles.
let cached
function catalogue(version) {
  const tag = releases[version].toLowerCase()
  if (cached?.tag !== tag) {
    const data = readFileSync(new URL('../../catalogs/' + tag + '.json.gz', import.meta.url))
    cached = { tag, core: JSON.parse(gunzipSync(data)) }
  }
  return cached.core
}

// Some published guides express choice restrictions in the differential as
// typed paths. Reuse their published expansion only after checking every pin.
function publishedBase(chain, dependencies, version) {
  const base = chain.at(-1)
  const pin = dependencies[base.url]
  const bin =
    process.env.NITEN_PACKAGES ||
    fileURLToPath(
      new URL(
        '../../engine/target/debug/niten-packages' + (process.platform === 'win32' ? '.exe' : ''),
        import.meta.url
      )
    )
  const result = JSON.parse(
    execFileSync(bin, [], {
      input: JSON.stringify({
        action: 'snapshot',
        fhirVersion: version,
        name: pin.name,
        version: pin.version,
        url: base.url + (base.version ? '|' + base.version : ''),
      }),
      env: {
        ...process.env,
        NITEN_PACKAGE_CACHE: process.env.NITEN_PACKAGE_CACHE || join(homedir(), '.niten', 'packages'),
      },
      encoding: 'utf8',
      maxBuffer: 24 * 1024 * 1024,
      timeout: 12000,
    })
  )
  if (result.error) throw Error(result.error)
  if (
    !isDeepStrictEqual(result.profiles, chain) ||
    chain.some((p) => !isDeepStrictEqual(result.dependencies[p.url], dependencies[p.url]))
  )
    throw Error('Installed package differs from the pinned parent chain.')
  const rows = result.snapshot?.element
  if (
    !Array.isArray(rows) ||
    rows[0]?.id !== base.type ||
    new Set(rows.map((e) => e.id)).size !== rows.length ||
    rows.some((e) => !e.id || !e.path || e.id.length > 600 || e.id.split('.').length > 45)
  )
    throw Error('No usable published parent snapshot.')
  return rows
}

export function snapshot(profile, profiles, dependencies = {}) {
  let core = catalogue(releaseOf(profiles))
  const chain = lineage(profile, profiles)
  let layers = chain.flatMap(entries)
  let tree = model(profile, profiles, core, [], true)
  const firstLocal = chain.findIndex((p) => !dependencies[p.url])
  if (tree.unavailable.size && firstLocal > 0) {
    const parents = chain.slice(0, firstLocal)
    const elements = publishedBase(parents, dependencies, releaseOf(profiles))
    const parent = parents.at(-1)
    core = { ...core, [profile.type]: { ...core[profile.type], elements } }
    profiles = profiles.map((p) =>
      p.url === parent.url ? { ...p, baseDefinition: core[p.type].url, differential: { element: [] } } : p
    )
    layers = chain.slice(firstLocal).flatMap(entries)
    tree = model(profile, profiles, core, [], true)
    if (elements.some((e) => !tree.ids.includes(e.id))) throw Error('Incomplete parent snapshot tree.')
  }
  // problems() checks the local differential only. A descendant can mask an
  // invalid ancestor or simply never mention its broken element.
  for (const layer of chain) {
    if (layer !== profile && dependencies[layer.url]) continue
    const issue = problems(layer, model(layer, profiles, core, []))[0]
    if (issue)
      throw Error('Resolve ' + issue.id + ' in ' + layer.name + ' before generating a snapshot. ' + issue.message)
  }
  if (tree.unavailable.size) throw Error('Cannot expand ' + [...tree.unavailable][0] + ' in this release.')
  for (const e of layers) if (!tree.ids.includes(e.id)) throw Error('Unresolved differential element ' + e.id)
  const element = tree.ids.map((id) => {
    const e = tree.elements.get(id)
    if (!e.base || !Number.isInteger(e.min) || typeof e.max !== 'string')
      throw Error('Incomplete base element ' + id)
    if (sliceName(id) && !e.sliceName) throw Error('Missing slice name at ' + id)
    return e
  })
  return structuredClone({ ...profile, snapshot: { element } })
}
