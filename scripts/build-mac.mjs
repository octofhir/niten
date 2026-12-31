// Assemble a local .app from a prepared checkout. No dependency installation or downloads.
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statfsSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'darwin' || parseInt(process.versions.node) < 24)
  throw Error('Build Niten.app on a Mac with Node.js 24 or newer.')
const root = fileURLToPath(new URL('../', import.meta.url))
const destination = process.argv[2] ? resolve(process.argv[2]) : join(root, '.evidence/mac')
const output = join(destination, 'Niten.app')
if (lstatSync(output, { throwIfNoEntry: false }))
  throw Error(`${output} already exists. Choose another output directory.`)
process.chdir(root)
const json = (path) => JSON.parse(readFileSync(path, 'utf8'))
const command = (name, args, options = {}) =>
  execFileSync('/usr/bin/' + name, args, { encoding: 'utf8', ...options })

function copy(source, target) {
  if (!lstatSync(source).isFile()) throw Error('Expected a regular file at ' + source)
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(source, target)
}

function frontend(app) {
  // Copy the entry points and their referenced chunks only. Never copy dist wholesale.
  const html = readFileSync('dist/index.html', 'utf8')
  const entries = [...html.matchAll(/(?:src|href)="\/(assets\/index-[\w-]+\.(?:js|css))"/g)].map((m) => m[1])
  const script = entries.find((name) => name.endsWith('.js'))
  if (!script || !entries.some((name) => name.endsWith('.css'))) throw Error('Run npm run build first.')
  const text = readFileSync(join('dist', script), 'utf8')
  const chunks = new Set(
    [...text.matchAll(/\.\/(core(?:-r[56])?-[\w-]+\.js)\b/g)].map((m) => 'assets/' + m[1])
  )
  if (chunks.size !== 3) throw Error('Expected one compiled catalogue each for R4, R5 and R6.')
  for (const file of ['index.html', ...entries, ...chunks]) copy(join('dist', file), join(app, 'dist', file))
  for (const icon of ['apple-touch-icon.png', 'favicon.ico', 'favicon.svg'])
    copy(join('public', icon), join(app, 'dist', icon))
}

// Follow the installed npm layout, including private dependency versions nested under a package.
function dependencies(app) {
  const { packages } = json('package-lock.json')
  const visited = new Set()
  function include(name, parent = '', optional = false) {
    let path = join(parent, 'node_modules', name)
    while (!packages[path] && parent) {
      parent = parent.split('/node_modules/').slice(0, -1).join('/node_modules/')
      path = join(parent, 'node_modules', name)
    }
    const pin = packages[path]
    if (visited.has(path) || (optional && (!pin || !existsSync(path)))) return
    if (
      !pin ||
      !path.startsWith('node_modules/') ||
      realpathSync(path) !== resolve(path) ||
      json(join(path, 'package.json')).version !== pin.version
    )
      throw Error('Missing or unexpected package at ' + path + '. Run npm ci.')
    visited.add(path)
    function contents(dir) {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const file = join(dir, entry.name)
        if (
          entry.name.startsWith('.') ||
          /^(node_modules|__tests__|tests?|examples?|docs)$/i.test(entry.name)
        )
          continue
        // SUSHI's package loader initializes sql.js at runtime. Only its Node WASM build is used.
        if (name === 'sql.js' && dir === join(path, 'dist') && !/^sql-wasm\.(js|wasm)$/.test(entry.name))
          continue
        if (entry.isDirectory()) contents(file)
        else if (/\.(?:[cm]?js|json|wasm)$|^(license|copyright|notice)\b/i.test(entry.name))
          copy(file, join(app, file))
      }
    }
    contents(path)
    for (const dep of Object.keys(pin.dependencies ?? {})) include(dep, path)
    for (const dep of Object.keys(pin.optionalDependencies ?? {})) include(dep, path, true)
  }
  for (const name of ['fsh-sushi', 'tar', 'fflate']) include(name)
}

function runtime(app) {
  const sources = [
    'package.json',
    'server.mjs',
    'storage.mjs',
    'registry.mjs',
    'import-fsh.cjs',
    'scripts/fhir-core.json',
    'src/agentFields.ts',
    'src/conceptMap.ts',
    'src/dependencies.mjs',
    'src/fsh.ts',
    'src/fshSource.ts',
    'src/guideSettings.mjs',
    'src/model.ts',
    'src/packageDiff.ts',
    'src/pages.ts',
    'src/releases.ts',
    'src/core.json',
    'src/core-r5.json',
    'src/core-r6.json',
    'catalogs/r4.json.gz',
    'catalogs/r5.json.gz',
    'catalogs/r6.json.gz',
  ]
  for (const name of readdirSync('cli')) if (/^[\w-]+\.mjs$/.test(name)) sources.push('cli/' + name)
  for (const file of sources) copy(file, join(app, file))
  dependencies(app)
  frontend(app)
}

function executable(source, target) {
  const links = command('otool', ['-L', source]).trimEnd().split('\n').slice(1)
  for (const line of links)
    if (!/^\s+\/(System\/Library|usr\/lib)\//.test(line))
      throw Error(`Use a self-contained build of ${source}. External dependency: ${line.trim()}`)
  copy(source, target)
}

function icon(stage, resources) {
  const icons = join(stage, 'Niten.iconset')
  mkdirSync(icons)
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const file = join(icons, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`)
      const px = String(size * scale)
      command('sips', ['-z', px, px, 'public/apple-touch-icon.png', '--out', file])
    }
  }
  command('iconutil', ['-c', 'icns', icons, '-o', join(resources, 'Niten.icns')])
}

function build(stage) {
  const bundle = join(stage, 'Niten.app')
  const contents = join(bundle, 'Contents')
  const resources = join(contents, 'Resources')
  const helpers = join(contents, 'Helpers')
  const app = join(resources, 'app')
  const target = resolve(process.env.CARGO_TARGET_DIR || 'engine/target', 'debug')
  mkdirSync(join(contents, 'MacOS'), { recursive: true })
  for (const name of ['niten-engine', 'niten-packages', 'niten-diff', 'niten-fsh']) {
    executable(join(target, name), join(helpers, name))
  }
  executable(process.execPath, join(helpers, 'node'))
  copy(join(dirname(process.execPath), '../LICENSE'), join(resources, 'Node-LICENSE'))
  runtime(app)
  execFileSync(
    join(helpers, 'node'),
    ['--input-type=module', '-e', "import 'fsh-sushi'; import './cli/tools.mjs'"],
    {
      cwd: app,
      env: { HOME: stage, PATH: '/usr/bin:/bin' },
    }
  )
  command('plutil', ['-convert', 'xml1', '-o', join(contents, 'Info.plist'), '-'], {
    input: JSON.stringify({
      CFBundleIdentifier: 'org.octofhir.niten',
      CFBundleDisplayName: 'Niten',
      CFBundleName: 'Niten',
      CFBundleExecutable: 'Niten',
      CFBundleIconFile: 'Niten.icns',
      CFBundlePackageType: 'APPL',
      CFBundleVersion: '1',
      CFBundleShortVersionString: json('package.json').version,
      NSHighResolutionCapable: true,
    }),
  })
  icon(stage, resources)
  command('swiftc', ['scripts/mac/Niten.swift', '-o', join(contents, 'MacOS/Niten')])
  command('codesign', ['--force', '--sign', '-', '--timestamp=none', bundle])
  command('codesign', ['--verify', '--deep', '--strict', bundle])
  renameSync(bundle, output)
}

mkdirSync(destination, { recursive: true })
const { bavail, bsize } = statfsSync(destination)
if (bavail * bsize < 512 * 1024 ** 2) throw Error('Free at least 512 MiB for the app bundle.')
const stage = mkdtempSync(join(destination, '.niten-build-'))
try {
  build(stage)
  console.log(output)
} finally {
  rmSync(stage, { recursive: true, force: true })
}
