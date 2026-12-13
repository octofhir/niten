const { execFileSync } = require('node:child_process')
const { existsSync } = require('node:fs')
const { homedir } = require('node:os')
const { join } = require('node:path')

const { releases } = require('./src/releases.ts')

function loadSushi() {
  try {
    return require('fsh-sushi')
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND' || !error.message.startsWith("Cannot find module 'fsh-sushi'"))
      throw error
    const root = execFileSync('pnpm', ['root', '-g'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
    return require(join(root, 'fsh-sushi'))
  }
}

function diagnostic({ message, location }) {
  return (location?.startLine ? 'Line ' + location.startLine + ': ' : '') + message
}

// SUSHI tracks diagnostics globally. The server isolates jobs in child
// processes. Calls in the same process must also run sequentially.
let queue = Promise.resolve()
module.exports = function importFSH(source, onWarning, fhirVersion = '4.0.1') {
  const job = queue.then(() => compile(source, onWarning, fhirVersion))
  queue = job.then(
    () => undefined,
    () => undefined
  )
  return job
}

async function compile(source, onWarning, fhirVersion) {
  if (typeof source !== 'string' || !source.trim()) throw new Error('Expected non-empty FSH source')
  if (typeof fhirVersion !== 'string' || !Object.hasOwn(releases, fhirVersion))
    throw new Error('Unsupported FHIR version. Choose ' + Object.keys(releases).join(', ') + '.')
  const release = releases[fhirVersion]
  const packageId = 'hl7.fhir.' + release.toLowerCase() + '.core'
  const core = join(homedir(), '.fhir', 'packages', packageId + '#' + fhirVersion, 'package')
  if (!existsSync(join(core, 'package.json')))
    throw new Error('Missing local FHIR ' + release + ' package at ' + core)

  const { sushiClient, utils } = loadSushi()
  const version = utils.getFHIRVersionInfo?.(fhirVersion)
  if (!version?.isSupported || version.packageId !== packageId || version.version !== fhirVersion)
    throw new Error('This SUSHI compiler cannot load FHIR ' + fhirVersion + '.')
  const automatic = utils.AUTOMATIC_DEPENDENCIES.splice(0)
  try {
    const { errors, warnings, fhir } = await sushiClient.fshToFhir(source, {
      canonical: 'https://example.org/fhir',
      fhirVersion,
      snapshot: false,
      logLevel: 'silent',
    })
    if (errors.length) throw new Error(errors.map(diagnostic).join('\n'))
    if (typeof onWarning === 'function') {
      for (const warning of warnings) onWarning(diagnostic(warning))
    }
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
    return JSON.parse(JSON.stringify(fhir)).map((sd) => ({ status: 'draft', ...sd }))
  } finally {
    utils.AUTOMATIC_DEPENDENCIES.push(...automatic)
  }
}
