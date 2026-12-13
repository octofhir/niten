import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs'
import { profile } from '../src/model.ts'
import { run } from '../cli/tools.mjs'

const worker = 'engine/target/debug/niten-packages'
const guide = {
  packageId: 'org.example.clinical',
  version: '0.1.0',
  title: 'Clinical Core',
  canonical: 'https://example.org/fhir/',
}
function data(release = '4.0.1') {
  const p = profile('LocalPatient', 'Patient', undefined, undefined, release)
  const external = profile('OtherPatient', 'Patient', undefined, undefined, release)
  const terms = ['local', 'external'].map((id) => ({
    resourceType: 'ValueSet',
    id,
    status: 'draft',
    url: guide.canonical + 'ValueSet/' + id,
  }))
  return {
    niten: 1,
    profiles: [p, external],
    samples: { [p.url]: [{ resourceType: 'Patient', id: 'patient-secret' }] },
    terminology: terms,
    dependencies: { [external.url]: { core: false, name: 'org.example.other', version: '1.0.2' } },
  }
}
for (const [rel, release] of [
  ['r4', '4.0.1'],
  ['r5', '5.0.0'],
  ['r6', '6.0.0-ballot5'],
]) {
  test(
    'deterministic IG with exact dependencies and explicit terminology ' + rel,
    { skip: !existsSync(worker) },
    () => {
      const workspace = data(release)
      const args = { workspace, guide: { ...guide, terminology: [workspace.terminology[0].url] } }
      const r = run('package', args)
      assert.equal(r.sha256, run('package', args).sha256)
      const bytes = Buffer.from(r.contentBase64, 'base64')
      assert.equal(createHash('sha256').update(bytes).digest('hex'), r.sha256)
      mkdirSync('.evidence', { recursive: true })
      const dir = mkdtempSync('.evidence/ig-')
      try {
        const result = spawnSync(worker, ['--unpack', dir, release], { input: bytes })
        assert.equal(result.status, 0, result.stderr.toString())
        const root = dir + '/package/'
        const read = (file: string) => JSON.parse(readFileSync(root + file + '.json', 'utf8'))
        const sd = 'StructureDefinition-' + workspace.profiles[0].id
        const ig = 'ImplementationGuide-' + guide.packageId
        assert.deepEqual(
          readdirSync(root).sort(),
          ['.index.json', ig + '.json', sd + '.json', 'ValueSet-local.json', 'package.json'].sort()
        )
        assert.ok(!readdirSync(root).some((f) => readFileSync(root + f, 'utf8').includes('patient-secret')))
        assert.deepEqual(read('package').dependencies, {
          ['hl7.fhir.' + rel + '.core']: release,
          'org.example.other': '1.0.2',
        })
        assert.equal(read('.index').files.length, 3)
        assert.equal(read(ig).definition.resource.length, 2)
        assert.equal(read(ig).url, guide.canonical + 'ImplementationGuide/' + guide.packageId)
        assert.ok(read(sd).snapshot.element.length > 10)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  )
}
test('reject unsafe, ambiguous and unpinned package metadata', () => {
  const workspace = data()
  const bad = data()
  Object.values(bad.dependencies)[0].version = 'latest'
  assert.throws(() => run('package', { workspace: bad, guide }), /exact version/)
  for (const invalid of [
    { packageId: '../escape' },
    { packageId: 'org.example.other' },
    { version: 'latest' },
    { canonical: 'file:///tmp' },
    { terminology: ['missing'] },
  ]) {
    assert.throws(
      () => run('package', { workspace, guide: { ...guide, ...invalid } }),
      /package|canonical|terminology/i
    )
  }
})

test('saved guide settings generate portable escaped documentation and respect explicit overrides', () => {
  const workspace = {
    ...data(),
    guide: {
      ...guide,
      description: '</p><script>alert(1)</script>',
      packages: { 'org.example.extra': '2.0.0' },
    },
  }
  const output = run('package', { workspace, format: 'html' })
  const html = Buffer.from(output.contentBase64, 'base64').toString()
  assert.match(html, /org.example.extra#2.0.0/)
  assert.match(html, /&lt;script&gt;/)
  assert.match(html, /LocalPatient/)
  assert.doesNotMatch(html, /<script|patient-secret|OtherPatient|ValueSet\/external/)
  assert.equal(output.filename, 'org.example.clinical-0.1.0.html')
  assert.equal(
    run('package', { workspace, guide, format: 'html' }).dependencies['org.example.extra'],
    undefined
  )
  for (const packages of [
    { 'org.example.other': '2.0.0' },
    { 'hl7.fhir.r4.core': '5.0.0' },
    { 'org.example.unstable': 'latest' },
  ]) {
    assert.throws(
      () => run('package', { workspace, guide: { ...guide, packages }, format: 'html' }),
      /dependency/
    )
  }
  assert.throws(() => run('package', { workspace, format: 'pdf' }), /html/)
})
