// No project imports until npm ci has installed the locked dependencies.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statfsSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const script = fileURLToPath(import.meta.url)
const windows = process.platform === 'win32'
const readJSON = (file) => JSON.parse(readFileSync(file, 'utf8'))

function needsInstall() {
  const manifest = readJSON('package.json')
  const { packages } = readJSON('package-lock.json')
  for (const key of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    if (!isDeepStrictEqual(manifest[key], packages[''][key]))
      throw Error('package.json and package-lock.json disagree. Restore a matching pair before starting.')
  }
  if (!existsSync('node_modules/.package-lock.json')) return true
  const installed = readJSON('node_modules/.package-lock.json').packages
  return Object.entries(packages).some(([path, pin]) => {
    if (!path) return false
    if (pin.optional && !installed[path]) return false
    if ((pin.os && !pin.os.includes(process.platform)) || (pin.cpu && !pin.cpu.includes(process.arch)))
      return true
    return (
      installed[path]?.version !== pin.version ||
      installed[path]?.integrity !== pin.integrity ||
      !existsSync(join(path, 'package.json')) ||
      readJSON(join(path, 'package.json')).version !== pin.version
    )
  })
}

function checkSpace(directory, mib) {
  let path = directory
  while (!existsSync(path) && dirname(path) !== path) path = dirname(path)
  const { bavail, bsize } = statfsSync(path)
  const free = Math.floor((bavail * bsize) / 1024 ** 2)
  if (free < 128) throw Error(`Only ${free} MiB free at ${path}. Free disk space before building Niten.`)
  if (free < mib) console.warn(`Only ${free} MiB free at ${path}. A clean build may need more space.`)
}

function run(command, args, hint) {
  const result = spawnSync(command, args, { stdio: 'inherit' })
  if (result.error?.code === 'ENOENT') throw Error(`Could not find ${command}. ${hint}`)
  if (result.error) throw result.error
  if (result.status !== 0) throw Error(`${command} failed (${result.signal || result.status}). ${hint}`)
}

function install() {
  if (!needsInstall()) return
  const modules = lstatSync('node_modules', { throwIfNoEntry: false })
  if (
    modules &&
    (!modules.isDirectory() ||
      (!existsSync('node_modules/.package-lock.json') && readdirSync('node_modules').length))
  )
    throw Error('The existing node_modules is unmanaged or linked. Move it aside before running npm ci.')
  checkSpace(process.cwd(), 512)
  console.log('Installing locked Node packages…')
  const hint = 'Check your Node.js installation, network access and package-lock.json.'
  const args = ['ci', '--no-audit', '--no-fund']
  if (windows) run('cmd.exe', ['/d', '/c', 'npm.cmd', ...args], hint)
  else run('npm', args, hint)
  if (needsInstall()) throw Error('npm ci did not install all locked packages. Check your npm settings.')
}

function executable(path) {
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function prepareWorkers() {
  const target = resolve(process.env.CARGO_TARGET_DIR || 'engine/target')
  const debug = join(target, 'debug')
  const workers = []
  for (const name of ['engine', 'packages', 'diff', 'fsh']) {
    const key = 'NITEN_' + name.toUpperCase()
    if (process.env[key]) {
      const path = resolve(process.env[key])
      if (!executable(path)) throw Error(`Check ${key}. No executable at ${path}.`)
      process.env[key] = path
    } else {
      const path = join(debug, 'niten-' + name + (windows ? '.exe' : ''))
      workers.push(path)
      process.env[key] = path
    }
  }
  if (!workers.length) return

  // An unchanged binary can keep its old mtime after Cargo builds a sibling.
  const stamp = join(debug, '.niten-inputs')
  const sources = readdirSync('engine/src', { recursive: true })
    .filter((name) => /\.(rs|json)$/.test(name))
    .sort()
    .map((name) => join('engine/src', name))
  const inputs = ['engine/Cargo.toml', 'engine/Cargo.lock', ...sources]
  const hash = createHash('sha256').update(process.platform + '-' + process.arch)
  for (const file of inputs) hash.update(file).update(readFileSync(file))
  const digest = hash.digest('hex')
  if (workers.every(executable)) {
    if (existsSync(stamp)) {
      if (readFileSync(stamp, 'utf8') === digest) return
    } else {
      // Recognize an existing manual build on first launch.
      const newest = Math.max(...inputs.map((file) => statSync(file).mtimeMs))
      if (workers.every((path) => statSync(path).mtimeMs >= newest)) return
    }
  }
  checkSpace(target, 4096)
  console.log('Building the Rust workers. The first build may take several minutes…')
  run(
    'cargo',
    ['build', '--locked', '-j2', '--manifest-path', 'engine/Cargo.toml', '--target-dir', target],
    'Check Rust 1.98 or newer, your native build tools and network access.'
  )
  if (!workers.every(executable)) throw Error(`Missing Niten workers in ${debug}. Check your Cargo target.`)
  writeFileSync(stamp, digest)
}

async function reservePort(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error('Set PORT to an integer between 1 and 65535.')
  const probe = createServer()
  await new Promise((ok, fail) => {
    probe.once('error', fail)
    probe.listen(port, '127.0.0.1', ok)
  })
  return probe
}

function openBrowser(url) {
  const [command, ...args] = windows
    ? ['rundll32.exe', 'url.dll,FileProtocolHandler', url]
    : [process.platform === 'darwin' ? 'open' : 'xdg-open', url]
  const child = spawn(command, args, { stdio: 'ignore', detached: true })
  const fallback = () => console.warn(`Could not open your browser. Visit ${url} manually.`)
  child.once('error', fallback)
  child.once('exit', (status) => {
    if (status) fallback()
  })
  child.unref()
}

async function start() {
  if (Number(process.versions.node.split('.')[0]) < 24)
    throw Error(`Found Node.js ${process.versions.node}. Install Node.js 24 or newer and retry.`)
  process.chdir(dirname(dirname(script)))
  const port = Number(process.env.PORT || 4638)
  const probe = await reservePort(port)
  try {
    install()
    prepareWorkers()
  } finally {
    await new Promise((ok) => probe.close(ok))
  }
  await import('../server.mjs') // Resolves after server.listen().
  const url = `http://127.0.0.1:${port}/`
  console.log(`Niten is ready at ${url}  Press Ctrl+C to stop.`)
  if (process.env.NITEN_NO_OPEN !== '1' && !process.env.CI && !process.env.NODE_TEST_CONTEXT) openBrowser(url)
}

if (import.meta.main ?? (process.argv[1] && realpathSync(process.argv[1]) === script)) {
  start().catch((error) => {
    const reason =
      error.code === 'EADDRINUSE'
        ? `Port ${error.port} is already in use. Stop the other server or set PORT to another number.`
        : error.message
    console.error(`Niten could not start. ${reason}\nSee docs/start.md for help.`)
    process.exitCode = 1
  })
}
