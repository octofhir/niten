import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { x } from 'tar'
import packages from '../../scripts/fhir-core.json' with { type: 'json' }

function spec(version) {
  if (typeof version !== 'string' || !Object.hasOwn(packages, version))
    throw Error('Choose a supported FHIR release.')
  return packages[version]
}

const location = (home, version) => join(home, '.fhir', 'packages', spec(version).name + '#' + version)
export function compilerHome(cache, version) {
  return [homedir(), join(cache, '.fsh')].find((home) =>
    existsSync(join(location(home, version), 'package', 'package.json'))
  )
}

// Download only the pinned release archive. No author input goes to the registry.
// Never replace the user's shared FHIR packages or a previous installation.
export async function prepareCore(cache, version, request = fetch) {
  const { name, sha512 } = spec(version)
  if (compilerHome(cache, version)) return { ready: true }
  const response = await request('https://packages-cdn.fhir.org/web/' + name + '-' + version + '.tgz', {
    redirect: 'error',
    signal: AbortSignal.timeout(90000),
  })
  if (!response.ok) throw Error('The FHIR package is unavailable. Check your connection and try again.')
  const hash = createHash('sha512'),
    chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 64 * 1024 * 1024) throw Error('The downloaded file is larger than expected.')
    chunks.push(chunk)
    hash.update(chunk)
  }
  if (hash.digest('base64') !== sha512)
    throw Error('The download did not match the expected FHIR package. Nothing was installed.')
  const home = join(cache, '.fsh')
  const root = join(home, '.fhir', 'packages')
  await mkdir(root, { recursive: true, mode: 0o700 })
  const stage = await mkdtemp(join(root, '.core-'))
  try {
    await pipeline(
      Readable.from(chunks),
      x({
        cwd: stage,
        strict: true,
        filter: (path, entry) => entry.type === 'File' && /^package\/[^/\\]+\.json$/.test(path),
      })
    )
    const manifest = JSON.parse(await readFile(join(stage, 'package', 'package.json'), 'utf8'))
    if (manifest.name !== name || manifest.version !== version) throw Error('Incorrect FHIR release.')
    if (!compilerHome(cache, version)) await rename(stage, location(home, version))
    return { ready: true }
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
