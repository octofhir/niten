const { defaultCanonical, validCanonical, validateFiles } = require('../../src/entities/fsh/index.ts')
const { existsSync } = require('node:fs')
const { homedir } = require('node:os')
const { join } = require('node:path')

const { releases } = require('../../src/shared/fhir/index.ts')

function describe({ message, location, input }) {
  return { message, line: location?.startLine, file: /^Input_\d+$/.test(input) ? Number(input.slice(6)) : 0 }
}

function diagnostic({ message, location, line = location?.startLine }) {
  return (line ? 'Line ' + line + ': ' : '') + message
}

// SUSHI tracks diagnostics globally. The server isolates jobs in child
// processes. Calls in the same process must also run sequentially.
let queue = Promise.resolve()
module.exports = async function importFSH(source, onWarning, fhirVersion = '4.0.1') {
  if (typeof source !== 'string' || !source.trim()) throw new Error('Expected non-empty FSH source')
  const result = await compileFiles([{ name: 'profiles.fsh', text: source }], fhirVersion)
  if (typeof onWarning === 'function') for (const warning of result.warnings) onWarning(diagnostic(warning))
  return result.profiles
}

module.exports.compileFiles = compileFiles
function compileFiles(files, fhirVersion, canonical = defaultCanonical) {
  const job = queue.then(() => compile(files, fhirVersion, canonical))
  queue = job.then(
    () => undefined,
    () => undefined
  )
  return job
}

async function compile(files, fhirVersion, canonical) {
  validateFiles(files)
  if (!validCanonical(canonical)) throw Error('Use a base URL beginning with https:// or http://.')
  if (typeof fhirVersion !== 'string' || !Object.hasOwn(releases, fhirVersion))
    throw new Error('Unsupported FHIR version. Choose ' + Object.keys(releases).join(', ') + '.')
  const release = releases[fhirVersion]
  const packageId = 'hl7.fhir.' + release.toLowerCase() + '.core'
  const core = join(homedir(), '.fhir', 'packages', packageId + '#' + fhirVersion, 'package')
  if (!existsSync(join(core, 'package.json')))
    throw new Error('Missing local FHIR ' + release + ' package at ' + core)

  const { sushiClient, utils } = require('fsh-sushi')
  const version = utils.getFHIRVersionInfo?.(fhirVersion)
  if (!version?.isSupported || version.packageId !== packageId || version.version !== fhirVersion)
    throw new Error('This SUSHI compiler cannot load FHIR ' + fhirVersion + '.')
  const automatic = utils.AUTOMATIC_DEPENDENCIES.splice(0)
  try {
    const { errors, warnings, fhir } = await sushiClient.fshToFhir(
      files.map((f) => f.text.replace(/^\uFEFF/, '')),
      {
        canonical,
        fhirVersion,
        snapshot: false,
        logLevel: 'silent',
      }
    )
    if (errors.length)
      throw Object.assign(Error(errors.map(diagnostic).join('\n')), {
        diagnostics: errors.map(describe),
        warnings: warnings.map(describe),
      })
    if (!fhir.length) throw new Error('No ' + release + ' StructureDefinitions found in FSH')
    const urls = new Set()
    for (const sd of fhir) {
      if (
        sd.resourceType !== 'StructureDefinition' ||
        sd.derivation !== 'constraint' ||
        (sd.kind !== 'resource' && sd.type !== 'Extension')
      ) {
        throw new Error(
          'Only ' +
            release +
            ' resource profiles and extensions can be imported. Separate the unsupported definition ' +
            sd.resourceType +
            '/' +
            (sd.id || sd.name || 'unknown') +
            ' before importing.'
        )
      }
      // A caret assignment in the input can override the compiler's release.
      if (sd.fhirVersion !== fhirVersion)
        throw new Error(
          'Expected FHIR ' + fhirVersion + ' for ' + sd.name + ', received ' + sd.fhirVersion + '.'
        )
      if (urls.has(sd.url)) throw new Error('Duplicate profile URL: ' + sd.url)
      urls.add(sd.url)
    }
    // Return the same JSON data here and through the server. Compiler objects
    // can have class prototypes and optional fields set to undefined.
    return {
      profiles: JSON.parse(JSON.stringify(fhir)).map((sd) => ({ status: 'draft', ...sd })),
      warnings: warnings.map(describe),
    }
  } finally {
    utils.AUTOMATIC_DEPENDENCIES.push(...automatic)
  }
}
