#!/usr/bin/env node
import { once } from 'node:events'
import pkg from '../package.json' with { type: 'json' }
import { inputLimit, run, tools } from './tools.mjs'

// CLI requests may be pretty printed. MCP frames are one JSON object per line.
// Once a frame exceeds the limit, drain it without buffering its remaining bytes.
async function* frames(mcp) {
  let chunks = [],
    size = 0
  for await (const buf of process.stdin) {
    let start = 0
    while (start < buf.length) {
      const end = mcp ? buf.indexOf(10, start) : -1
      const part = buf.subarray(start, end === -1 ? buf.length : end)
      size += part.length
      if (size <= inputLimit) chunks.push(part)
      if (end === -1) break
      if (size) yield size <= inputLimit ? Buffer.concat(chunks) : null
      chunks = []
      size = 0
      start = end + 1
    }
  }
  if (size || !mcp) yield size <= inputLimit ? Buffer.concat(chunks) : null
}

function parse(buf) {
  if (!buf) throw Object.assign(Error('Input exceeds 8 MiB.'), { code: 'input_too_large' })
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buf))
  } catch {
    throw Object.assign(Error('Expected UTF-8 JSON.'), { code: 'parse_error' })
  }
}
const failure = (e) => ({ error: { code: e.code ?? 'invalid_input', message: e.message } })
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } })
const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
let state = 'new'

function respond(frame) {
  let msg
  try {
    msg = parse(frame)
  } catch (e) {
    return rpcError(null, frame ? -32700 : -32600, e.message)
  }
  if (
    msg?.jsonrpc !== '2.0' ||
    typeof msg.method !== 'string' ||
    (msg.id !== undefined && !Number.isSafeInteger(msg.id) && typeof msg.id !== 'string')
  ) {
    return rpcError(null, -32600, 'Invalid JSON-RPC request.')
  }
  const { id, method, params = {} } = msg
  if (id === undefined) {
    if (method === 'notifications/initialized' && state === 'starting') state = 'ready'
    return
  }
  const ok = (result) => ({ jsonrpc: '2.0', id, result })
  if (!params || typeof params !== 'object' || Array.isArray(params))
    return rpcError(id, -32602, 'Expected an object for params.')
  if (method === 'ping') return ok({})
  if (method === 'initialize') {
    if (state !== 'new' || typeof params.protocolVersion !== 'string')
      return rpcError(id, -32602, 'Expected an initial protocolVersion.')
    state = 'starting'
    return ok({
      protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
      capabilities: { tools: {} },
      serverInfo: { name: pkg.name, version: pkg.version },
    })
  }
  if (state !== 'ready') return rpcError(id, -32002, 'Complete initialization first.')
  if (method === 'tools/list') return ok({ tools })
  if (method !== 'tools/call') return rpcError(id, -32601, 'Method not found.')
  const tool = tools.find((t) => t.name === params.name)
  if (!tool) return rpcError(id, -32602, 'Unknown tool.')
  const result = (data, isError) => ok({ content: [{ type: 'text', text: JSON.stringify(data) }], isError })
  try {
    return result(run(tool.name.slice('niten_'.length), params.arguments ?? {}), false)
  } catch (e) {
    return result(failure(e), true)
  }
}

async function send(data) {
  if (!process.stdout.write(JSON.stringify(data) + '\n')) await once(process.stdout, 'drain')
}

const command = process.argv[2] ?? 'describe'
try {
  if (process.argv.length > 3) throw Error('Supply JSON on stdin. File arguments are not supported.')
  if (command === 'describe' || command === '--help') await send(run('describe', {}))
  else
    for await (const frame of frames(command === 'mcp')) {
      const reply = command === 'mcp' ? respond(frame) : run(command, parse(frame))
      if (command === 'check-project' && !reply.ok) process.exitCode = 2
      if (reply) await send(reply)
    }
} catch (e) {
  process.exitCode = 1
  await send(failure(e))
}
