const { execFileSync } = require('node:child_process')
const { existsSync } = require('node:fs')
const { homedir } = require('node:os')
const { join } = require('node:path')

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
module.exports = function importFSH(source, onWarning) {
  const job = queue.then(() => compile(source, onWarning))
  queue = job.then(
    () => undefined,
    () => undefined
  )
  return job
}

async function compile(source, onWarning) {
  if (typeof source !== 'string' || !source.trim()) throw new Error('Expected non-empty FSH source')
  const core = join(homedir(), '.fhir', 'packages', 'hl7.fhir.r4.core#4.0.1', 'package')
  if (!existsSync(join(core, 'package.json'))) throw new Error('Missing local FHIR R4 package at ' + core)

  const { sushiClient, utils } = loadSushi()
  const automatic = utils.AUTOMATIC_DEPENDENCIES.splice(0)
  try {
    const { errors, warnings, fhir } = await sushiClient.fshToFhir(source, {
      canonical: 'https://example.org/fhir',
      fhirVersion: '4.0.1',
      snapshot: false,
      logLevel: 'silent',
    })
    if (errors.length) throw new Error(errors.map(diagnostic).join('\n'))
    if (typeof onWarning === 'function') {
      for (const warning of warnings) onWarning(diagnostic(warning))
    }
    if (!fhir.length) throw new Error('No R4 StructureDefinitions found in FSH')
    const urls = new Set()
    for (const sd of fhir) {
      if (
        sd.resourceType !== 'StructureDefinition' ||
        sd.fhirVersion !== '4.0.1' ||
        sd.derivation !== 'constraint' ||
        (sd.kind !== 'resource' && sd.type !== 'Extension')
      ) {
        throw new Error(
          'Only R4 resource profiles and extensions can be imported. Separate the unsupported definition ' +
            sd.resourceType +
            '/' +
            (sd.id || sd.name || 'unknown') +
            ' before importing.'
        )
      }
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
