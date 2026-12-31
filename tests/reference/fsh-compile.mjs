import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { validateFiles, validCanonical, defaultCanonical } from '../../src/entities/fsh/index.ts'
import { checkFSH } from './fsh-check.mjs'

const maki =
  process.env.NITEN_FSH ||
  fileURLToPath(
    new URL(
      '../../engine/target/debug/niten-fsh' + (process.platform === 'win32' ? '.exe' : ''),
      import.meta.url
    )
  )

export function compile(files, fhirVersion, canonical = defaultCanonical) {
  validateFiles(files)
  if (!validCanonical(canonical))
    throw Error('Enter the base URL of your guide, starting with https:// or http://.')
  const child = spawnSync(maki, [], {
    input: JSON.stringify({
      files: files.map((f) => ({ ...f, text: f.text.replace(/^\uFEFF/, '') })),
      canonical,
      fhirVersion,
    }),
    encoding: 'utf8',
    timeout: 30000,
    killSignal: 'SIGKILL',
    maxBuffer: 12 * 1024 * 1024,
  })
  if (child.error?.code === 'ENOENT')
    throw Error('The FSH compiler is missing. Restart Niten using the launcher.')
  if (child.status !== 0) throw Error('Maki could not finish. Try a smaller group of related files.')
  const result = JSON.parse(child.stdout)
  if (result.diagnostics?.length || !result.profiles?.length)
    throw Object.assign(Error(result.error ?? 'No profiles or extensions were found.'), {
      diagnostics: result.diagnostics?.length ? result.diagnostics : undefined,
      warnings: result.warnings,
    })
  return { profiles: result.profiles, warnings: result.warnings ?? [] }
}

// The reference compiler may explain a difference but never supplies
// the profile imported into Niten or replaces an unsuccessful Maki build.
export async function compatibility(files, profiles, fhirVersion, canonical) {
  try {
    const { default: reference } = await import('./import-fsh.cjs')
    const result = await reference.compileFiles(files, fhirVersion, canonical)
    const diff = checkFSH(profiles, result.profiles, fhirVersion)
    return { ...diff, warnings: result.warnings }
  } catch (error) {
    return { diagnostics: error.diagnostics ?? [{ message: error.message }], warnings: error.warnings ?? [] }
  }
}
