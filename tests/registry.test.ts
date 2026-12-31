import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { download, versions } from './reference/registry.mjs'

const name = 'example.ig',
  version = '1.0.0',
  fhirVersion = '5.0.0'
const bytes = Buffer.from('archive bytes')
const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64')
const input = { name, version, fhirVersion, integrity }
const entry = { name, version, fhirVersion, dist: { integrity, tarball: 'https://example.invalid/ignore' } }
const meta = () =>
  Response.json({
    name,
    versions: {
      [version]: entry,
      '1.1.0': { ...entry, version: '1.1.0', fhirVersion: '4.0.1' },
      '1.2.0': { ...entry, version: '1.2.0', dist: {} },
    },
  })
test('registry restricts lookup to compatible, digest-pinned versions on fixed hosts', async () => {
  const seen: string[] = []
  const request = async (url: string, options: RequestInit) => {
    assert.equal(options.redirect, 'error')
    seen.push(url)
    return url.endsWith('.tgz') ? new Response(bytes) : meta()
  }
  assert.deepEqual((await versions(input, request)).versions, [{ version, integrity, date: '' }])
  assert.deepEqual(await download(input, request), bytes)
  assert.deepEqual(seen, [
    'https://packages2.fhir.org/packages/example.ig',
    'https://packages2.fhir.org/packages/example.ig',
    'https://packages-cdn.fhir.org/web/example.ig-1.0.0.tgz',
  ])
})
test('reject invalid IDs, release drift, changed metadata and corrupt downloads', async () => {
  for (const id of ['../other', 'https://other.invalid', 'foo?x', 'a#1', '']) {
    await assert.rejects(
      versions({ ...input, name: id }, () => assert.fail()),
      /package ID/
    )
  }
  await assert.rejects(
    versions({ ...input, fhirVersion: 'unknown' }, () => assert.fail()),
    /FHIR release/
  )
  await assert.rejects(download({ ...input, integrity: 'stale' }, meta), /digest changed/)
  await assert.rejects(
    download(input, (url: string) => (url.endsWith('.tgz') ? new Response('corrupt') : meta())),
    /checksum mismatch/
  )
})
