import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rename, rm, statfs, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { releases } from '../../src/shared/fhir/index.ts'

const mib = 1024 * 1024
export const archiveLimit = 32 * mib
function checkRelease(v) {
  if (typeof v !== 'string' || !Object.hasOwn(releases, v)) throw Error('Choose a supported FHIR release.')
}
function valid(value) {
  return (
    typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,119}$/.test(value) && !value.endsWith('.')
  )
}

async function read(url, limit, request) {
  const response = await request(url, { redirect: 'error', signal: AbortSignal.timeout(45000) })
  if (!response.ok)
    throw Error(
      response.status === 404
        ? 'Package not found on packages2.fhir.org.'
        : 'Registry returned HTTP ' + response.status
    )
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > limit) throw Error('Registry response exceeds ' + limit / mib + ' MiB.')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

export async function versions({ name, fhirVersion }, request = fetch) {
  checkRelease(fhirVersion)
  if (!valid(name)) throw Error('Enter a package ID such as hl7.fhir.us.core.')
  const raw = await read('https://packages2.fhir.org/packages/' + name, 4 * mib, request)
  const data = JSON.parse(raw.toString())
  if (data.name !== name) throw Error('Registry package ID mismatch.')
  const matches = []
  for (const [version, entry] of Object.entries(data.versions ?? {})) {
    if (
      !valid(version) ||
      entry.name !== name ||
      entry.version !== version ||
      entry.fhirVersion !== fhirVersion
    )
      continue
    const integrity = entry.dist?.integrity
    if (typeof integrity !== 'string' || !/^sha512-[a-zA-Z0-9+/]{86}==$/.test(integrity)) continue
    matches.push({ version, integrity, date: String(entry.date ?? '').slice(0, 10) })
  }
  return { versions: matches.sort((a, b) => b.date.localeCompare(a.date)) }
}

export async function download(input, request = fetch) {
  const { name, version, integrity } = input
  const result = await versions(input, request)
  if (!result.versions.some((row) => row.version === version && row.integrity === integrity))
    throw Error('Package version or digest changed. Look up the package again.')
  const archive = await read(
    'https://packages-cdn.fhir.org/web/' + name + '-' + version + '.tgz',
    archiveLimit,
    request
  )
  if ('sha512-' + createHash('sha512').update(archive).digest('base64') !== integrity)
    throw Error('Package checksum mismatch. Nothing installed.')
  return archive
}

let installing = false
export async function install(root, input, run, upload) {
  checkRelease(input.fhirVersion)
  if (installing) throw Error('Another package installation is running.')
  installing = true
  let stage
  try {
    await mkdir(root, { recursive: true, mode: 0o700 })
    const disk = await statfs(root)
    if (disk.bavail * disk.bsize < 512 * mib) throw Error('Free at least 512 MiB before installing packages.')
    const archive = upload ?? (await download(input))
    stage = await mkdtemp(join(root, '.install-'))
    const result = await run('/api/packages', archive, ['--unpack', stage, input.fhirVersion])
    if (result.error) throw Error(result.error)
    const { name, version } = result
    if (!valid(name) || !valid(version) || (!upload && (input.name !== name || input.version !== version)))
      throw Error('Invalid or mismatched package manifest.')
    const dest = join(root, name + '#' + version)
    const exists = await lstat(dest).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
    const local = await run(
      '/api/packages',
      JSON.stringify({ action: 'list', fhirVersion: input.fhirVersion })
    )
    if (exists || local.packages.some((p) => p.name === name && p.version === version))
      throw Error('Version already installed. Choose it from Installed package.')
    await rename(stage, dest)
    stage = undefined
    return result
  } finally {
    installing = false
    if (stage) await rm(stage, { recursive: true, force: true })
  }
}
