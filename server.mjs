import { createServer } from 'vite'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
process.chdir(fileURLToPath(new URL('.', import.meta.url)))
const port = Number(process.env.PORT || 4638)
const host = '127.0.0.1'
const importer = `let s='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>s+=c);process.stdin.on('end',async()=>{ const send=x=>process.stdout.write(JSON.stringify(x));console.log=console.warn=console.info=()=>{};try{send({profiles:await require('./import-fsh.cjs')(JSON.parse(s).source)})}catch(e){send({error:e.message})}})`
function run(route, input) {
  const importing = route === '/api/fsh'
  const bin = process.env.NITEN_ENGINE || 'engine/target/debug/niten-engine'
  if (!importing && !existsSync(bin))
    throw Error('Build the Rust engine with cargo build --locked --manifest-path engine/Cargo.toml')
  return new Promise((ok, bad) => {
    const child = spawn(importing ? process.execPath : bin, importing ? ['-e', importer] : [], {
      timeout: importing ? 45000 : 12000,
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
        bad(Error('Engine failed or timed out. Check the input and retry.'))
      }
    })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}
const server = await createServer({
  server: {
    host,
    port,
    strictPort: true,
    cors: false,
    watch: { ignored: ['**/engine/target/**', '**/.evidence/**'] },
  },
  plugins: [
    {
      name: 'niten-engine',
      configureServer(vite) {
        vite.middlewares.use(async (req, res, next) => {
          if (!['/api/check', '/api/fsh'].includes(req.url)) return next()
          res.setHeader('content-type', 'application/json')
          res.setHeader('cache-control', 'no-store')
          try {
            if (
              req.method !== 'POST' ||
              req.headers.host !== host + ':' + port ||
              req.headers.origin !== 'http://' + host + ':' + port ||
              req.headers['content-type'] !== 'application/json'
            )
              throw Error('Local application only')
            const chunks = []
            let n = 0
            for await (const c of req) {
              n += c.length
              if (n > 4000000) throw Error('Input exceeds 4 MB')
              chunks.push(c)
            }
            const input = Buffer.concat(chunks).toString()
            const data = JSON.parse(input)
            if (req.url === '/api/fsh' && (typeof data.source !== 'string' || data.source.length > 500000))
              throw Error('Invalid FSH input')
            res.end(JSON.stringify(await run(req.url, input)))
          } catch (err) {
            res.statusCode = 400
            res.end(JSON.stringify({ error: err.message }))
          }
        })
      },
    },
  ],
})
await server.listen()
server.printUrls()
