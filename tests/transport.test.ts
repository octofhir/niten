import assert from 'node:assert/strict'
import { test } from 'node:test'
import { postJson } from '../src/shared/api/index.ts'

test('post the caller’s JSON and preserve a structured review on a failed check', async (t) => {
  const input = { files: [{ name: 'profile.fsh', text: 'Profile: Demo' }] }
  const report = { diagnostics: [{ file: 0, line: 1, message: 'Missing parent' }] }
  t.mock.method(globalThis, 'fetch', (path: string, request: RequestInit) => {
    assert.equal(path, '/api/fsh')
    assert.equal(request.method, 'POST')
    assert.equal(new Headers(request.headers).get('content-type'), 'application/json')
    assert.deepEqual(JSON.parse(String(request.body)), input)
    return Response.json(report, { status: 422 })
  })
  assert.deepEqual(await postJson('fsh', input), report)
})

test('workspace calls propagate cancellation and distinguish conflicts from a failed save', async (t) => {
  const signal = AbortSignal.timeout(6000)
  const options = { signal, fallback: 'Save failed' }
  let response = { error: 'Newer revision', code: 'conflict' }
  t.mock.method(globalThis, 'fetch', (_: string, request: RequestInit) => {
    assert.equal(request.signal, signal)
    return Response.json(response, { status: 409 })
  })
  await assert.rejects(postJson('workspace/save', {}, options), { message: 'Newer revision', code: 'conflict' })
  response = { error: '', code: 'unsaved' }
  await assert.rejects(postJson('workspace/save', {}, options), { message: 'Save failed', code: 'unsaved' })
})
