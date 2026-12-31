import { compilerHome, prepareCore } from './cli/fsh-core.mjs'
import { Worker } from 'node:worker_threads'
import { run as runTool } from './cli/tools.mjs'
import { createServer as httpServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { releases, releaseOf } from './src/releases.ts'
import { versions, install, archiveLimit } from './registry.mjs'
import { openStore } from './storage.mjs'
process.chdir(fileURLToPath(new URL('.', import.meta.url)))
const port = Number(process.env.PORT || 4638)
const host = '127.0.0.1'
const dbPath = process.env.NITEN_DB || join(homedir(), '.niten', 'workspace.sqlite')
const cache = process.env.NITEN_PACKAGE_CACHE || join(homedir(), '.niten', 'packages')
process.env.NITEN_PACKAGE_CACHE = cache
const databases = new Map()
function store(payload) {
  const version = payload?.fhirVersion ?? '4.0.1'
  if (typeof version !== 'string' || !Object.hasOwn(releases, version))
    throw Object.assign(Error('Unknown release'), { code: 'invalid' })
  const tag = releases[version]
  if (!databases.has(tag))
    databases.set(tag, openStore(tag === 'R4' ? dbPath : dbPath + '.' + tag.toLowerCase() + '.sqlite'))
  return databases.get(tag)
}
function compareRevisions(p) {
  if (p?.from === p?.to) throw Object.assign(Error('Choose two different revisions.'), { code: 'invalid' })
  const db = store(p)
  const workerData = {
    before: db.readRevision(p.from),
    after: db.readRevision(p.to),
    preferred: p.url,
    fhirVersion: p.fhirVersion ?? '4.0.1',
    examplesFrom: p.examplesFrom,
  }
  return new Promise((resolve, reject) => {
    const job = new Worker(new URL('./cli/compare-worker.mjs', import.meta.url), { workerData })
    job.once('message', resolve)
    job.once('error', reject)
    job.once('exit', () => reject(Error('Comparison stopped.')))
  })
}
const actions = new Map([
  ['/api/workspace/compare', compareRevisions],
  ['/api/workspace/read', (p) => store(p).read()],
  [
    '/api/workspace/save',
    (p) => {
      if (
        !Array.isArray(p?.workspace?.profiles) ||
        releaseOf(p.workspace.profiles) !== (p.fhirVersion ?? '4.0.1')
      )
        throw Object.assign(Error('Workspace release mismatch.'), { code: 'invalid' })
      return store(p).save(p)
    },
  ],
  ['/api/workspace/history', (p) => store(p).history()],
  ['/api/workspace/restore', (p) => store(p).restore(p)],
])
function run(route, input, args = []) {
  const importing = route === '/api/fsh'
  const environment = { ...process.env, NITEN_PACKAGE_CACHE: cache }
  if (importing) {
    const { fhirVersion = '4.0.1' } = JSON.parse(input)
    const home = compilerHome(cache, fhirVersion)
    if (!home) return Promise.resolve({ needsCore: true })
    environment.HOME = environment.USERPROFILE = home
  }
  const bin =
    route === '/api/packages'
      ? process.env.NITEN_PACKAGES || 'engine/target/debug/niten-packages'
      : process.env.NITEN_ENGINE || 'engine/target/debug/niten-engine'
  if (!importing && !existsSync(bin))
    throw Error('Build the Rust engine with cargo build --locked --manifest-path engine/Cargo.toml')
  return new Promise((ok, bad) => {
    const child = spawn(importing ? process.execPath : bin, importing ? ['cli/fsh-worker.mjs'] : args, {
      env: environment,
      timeout: importing || args.length ? 45000 : 12000,
    })
    let out = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (c) => {
      out += c
      if (out.length > 12000000) child.kill()
    })
    child.stderr.resume()
    child.on('error', bad)
    child.on('close', (code) => {
      try {
        if (code !== 0) throw Error()
        ok(JSON.parse(out))
      } catch {
        bad(
          Error(
            importing
              ? 'The FSH check could not finish. Try a smaller group of related files.'
              : 'Engine failed or timed out. Check the input and retry.'
          )
        )
      }
    })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}
async function api(req, res, next) {
  const action = actions.get(req.url)
  const coreSetup = req.url === '/api/fsh/prepare'
  const upload = req.url === '/api/packages/upload'
  const lookup = req.url === '/api/packages/versions'
  const installing = req.url === '/api/packages/install'
  if (
    !action &&
    !coreSetup &&
    !upload &&
    !lookup &&
    !installing &&
    !['/api/guide', '/api/snapshot', '/api/check', '/api/fsh', '/api/packages'].includes(req.url)
  )
    return next()
  res.setHeader('content-type', 'application/json')
  res.setHeader('cache-control', 'no-store')
  try {
    if (
      req.method !== 'POST' ||
      req.headers.host !== host + ':' + port ||
      req.headers.origin !== 'http://' + host + ':' + port ||
      req.headers['content-type'] !== (upload ? 'application/gzip' : 'application/json')
    )
      throw Error('Local application only')
    const chunks = []
    let n = 0
    for await (const c of req) {
      n += c.length
      if (n > (upload ? archiveLimit : action || req.url === '/api/fsh' ? 34 * 1024 * 1024 : 4000000))
        throw Error('Request too large')
      chunks.push(c)
    }
    if (upload) {
      const result = await install(
        cache,
        { fhirVersion: req.headers['x-fhir-version'] },
        run,
        Buffer.concat(chunks)
      )
      return res.end(JSON.stringify(result))
    }
    const input = Buffer.concat(chunks).toString()
    const data = JSON.parse(input)
    if (req.url === '/api/guide') return res.end(JSON.stringify(runTool('package', data)))
    if (req.url === '/api/snapshot') {
      const { content } = runTool('export', {
        workspace: data.workspace,
        url: data.url,
        format: 'snapshot',
      })
      return res.end(JSON.stringify({ content }))
    }
    if (lookup) return res.end(JSON.stringify(await versions(data)))
    if (installing) return res.end(JSON.stringify(await install(cache, data, run)))
    if (coreSetup) return res.end(JSON.stringify(await prepareCore(cache, data.fhirVersion)))
    if (req.url === '/api/fsh' && !(Array.isArray(data.files) || typeof data.source === 'string'))
      throw Error('Choose a file or paste FSH.')
    res.end(JSON.stringify(action ? await action(data) : await run(req.url, input)))
  } catch (err) {
    res.statusCode = err.code === 'conflict' ? 409 : 400
    res.end(
      JSON.stringify({
        error:
          action && !['conflict', 'invalid', 'too_large', 'not_found'].includes(err.code)
            ? 'Could not access the local workspace database.'
            : err.message,
        code: err.code,
      })
    )
  }
}

const closeStores = () => databases.forEach((db) => db.close())
if (process.env.NITEN_STATIC === '1') {
  // Desktop builds serve only the compiled UI and its fixed asset paths.
  const contentTypes = {
    html: 'text/html',
    js: 'text/javascript',
    css: 'text/css',
    svg: 'image/svg+xml',
    png: 'image/png',
    ico: 'image/x-icon',
  }
  const local = httpServer((req, res) =>
    api(req, res, async () => {
      const path = req.url.split('?')[0]
      const asset = path === '/' ? '/index.html' : path
      if (
        req.headers.host !== host + ':' + port ||
        !['GET', 'HEAD'].includes(req.method) ||
        !/^\/(?:index\.html|favicon\.(?:ico|svg)|apple-touch-icon\.png|assets\/[a-zA-Z0-9_-]+\.(?:js|css))$/.test(
          asset
        )
      )
        return res.writeHead(404).end()
      try {
        const data = await readFile('dist' + asset)
        res.writeHead(200, {
          'content-type': contentTypes[asset.split('.').at(-1)],
          'cache-control': 'no-cache',
          'x-content-type-options': 'nosniff',
        })
        res.end(data)
      } catch {
        res.writeHead(404).end()
      }
    })
  )
  local.once('close', closeStores)
  local.listen(port, host, () => console.log('Niten ready at http://' + host + ':' + port + '/'))
} else {
  const { createServer } = await import('vite')
  const server = await createServer({
    server: {
      host,
      port,
      strictPort: true,
      cors: false,
      fs: {
        deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.evidence/**', '**/*.{db,sqlite,sqlite3}*'],
      },
      watch: { ignored: ['**/engine/target/**', '**/.evidence/**'] },
    },
    plugins: [
      {
        name: 'niten-engine',
        configureServer(vite) {
          vite.middlewares.use(api)
        },
      },
    ],
  })
  server.httpServer?.once('close', closeStores)
  await server.listen()
  server.printUrls()
}
