import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs'
import { profile } from '../src/entities/profile/index.ts'
import { run } from './native.ts'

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

test(
  'explicit guide examples use release-specific references and stable IDs without mutating samples',
  { skip: !existsSync(worker) || !existsSync('engine/target/debug/niten-engine') },
  () => {
    for (const release of ['4.0.1', '5.0.0', '6.0.0-ballot5']) {
      const workspace = data(release)
      const url = workspace.profiles[0].url
      const sample = { resourceType: 'Patient', active: true }
      workspace.samples[url].push(sample)
      const args = { workspace, guide, examples: [{ url, index: 1 }] }
      const output = run('package', args)
      assert.equal(output.exampleCount, 1)
      function entry(path: string) {
        const result = spawnSync('tar', ['-xzOf', '-', 'package/' + path], {
          input: Buffer.from(output.contentBase64, 'base64'),
        })
        assert.equal(result.status, 0, result.stderr.toString())
        return JSON.parse(result.stdout.toString())
      }
      const [idx] = entry('example/.index.json').files
      const patient = entry('example/' + idx.filename)
      assert.match(patient.id, /^example-[a-f0-9]{16}$/)
      assert.deepEqual(patient, { ...sample, id: patient.id })
      assert.equal(Object.hasOwn(sample, 'id'), false)
      const ref = entry('ImplementationGuide-' + guide.packageId + '.json').definition.resource.at(-1)
      assert.deepEqual(ref, {
        reference: { reference: 'Patient/' + patient.id },
        name: patient.id,
        ...(release === '4.0.1' ? { exampleCanonical: url } : { isExample: true, profile: [url] }),
      })
      const html = Buffer.from(run('package', { ...args, format: 'html' }).contentBase64, 'base64').toString()
      assert.ok(html.includes(patient.id) && !html.includes('patient-secret'))
      assert.throws(
        () => run('package', { ...args, examples: [...args.examples, ...args.examples] }),
        /Duplicate example/
      )
      assert.throws(() => run('package', { ...args, examples: [{ url, index: 99 }] }), /existing example/)
    }
  }
)
test('packer accepts only flat filenames in the example directory', { skip: !existsSync(worker) }, () => {
  for (const name of [
    'example/../bad.json',
    'example/nested/bad.json',
    'bad/file.json',
    'example//bad.json',
  ]) {
    const result = spawnSync(worker, ['--pack'], {
      input: JSON.stringify({ 'package.json': {}, '.index.json': {}, [name]: {} }),
    })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr.toString(), /Invalid package entry name/)
  }
})

test(
  'guide checks report all selected verdicts without copying resource bodies',
  { skip: !existsSync('engine/target/debug/niten-engine') },
  () => {
    const workspace = JSON.parse(readFileSync('examples/device-reading.json', 'utf8'))
    const url = workspace.profiles[0].url
    const args = { workspace, guide, examples: [0, 1, 2, 3].map((index) => ({ url, index })) }
    const report = run('package', { ...args, format: 'check' })
    assert.equal(report.ok, false)
    assert.deepEqual(
      report.checks.map((c) => c.status),
      ['passed', 'failed', 'failed', 'warnings']
    )
    assert.equal(report.exampleCount, 4)
    assert.ok(!JSON.stringify(report).includes('example-1'))
    assert.ok(!Object.hasOwn(report, 'contentBase64'))
    assert.throws(() => run('package', { ...args, format: 'html' }), /example 2 failed/)
  }
)
test('guide reports omitted local bindings, imported sets and mismatched system versions', () => {
  const workspace = JSON.parse(readFileSync('examples/device-reading.json', 'utf8'))
  const [cs, vs] = workspace.terminology
  const report = (...terminology: string[]) =>
    run('package', { workspace, guide: { ...guide, terminology }, format: 'check' }).terminologyWarnings
  assert.equal(report()[0].url, vs.url)
  assert.deepEqual(
    report(vs.url).map((w) => w.url),
    [cs.url]
  )
  assert.deepEqual(report(cs.url, vs.url), [])
  vs.compose.include[0].version = '2.1.0'
  vs.compose.include[0].valueSet = ['https://example.org/ValueSet/more']
  workspace.terminology.push({
    resourceType: 'ValueSet',
    id: 'more',
    url: 'https://example.org/ValueSet/more',
  })
  assert.deepEqual(
    report(cs.url, vs.url).map((w) => w.reason),
    ['version-mismatch', 'omitted']
  )
})

import { movePage, validatePages } from '../src/entities/guide/index.ts'
const pages = ['index', 'start', 'setup', 'use', 'end'].map((slug, i) => ({
  slug,
  title: slug,
  depth: [0, 1, 2, 1, 1][i],
  body: '# Intro\n- <script> & notes',
}))
test('page operations keep descendants with their parent and preserve siblings', () => {
  const down = movePage(pages, 1, 'down')!
  assert.deepEqual(
    down.rows.map((p) => p.slug),
    ['index', 'use', 'start', 'setup', 'end']
  )
  assert.deepEqual(movePage(down.rows, down.index, 'up')!.rows, pages)
  const nested = movePage(down.rows, down.index, 'indent')!
  assert.deepEqual(
    nested.rows.map((p) => p.depth),
    [0, 1, 2, 3, 1]
  )
  assert.deepEqual(movePage(nested.rows, nested.index, 'outdent')!.rows, down.rows)
  assert.equal(movePage(pages, 0, 'down'), undefined)
  assert.equal(movePage(pages, 1, 'indent'), undefined)
  assert.equal(movePage(pages, 3, 'outdent'), undefined)
})
test('reject ambiguous navigation and uncontrolled page data', () => {
  for (const patch of [
    { slug: 'index' },
    { slug: '../home' },
    { depth: 2 },
    { depth: 0 },
    { title: ' ' },
    { html: '<a>' },
    { body: 'a'.repeat(500001) },
  ])
    assert.throws(() => validatePages([pages[0], { ...pages[1], ...patch }]))
})
for (const release of ['4.0.1', '5.0.0', '6.0.0-ballot5']) {
  test('portable page tree and escaped output ' + release, { skip: !existsSync(worker) }, () => {
    const args = { workspace: data(release), guide: { ...guide, pages } }
    const r = run('package', args)
    assert.equal(r.pageCount, 5)
    const archive = spawnSync(
      'tar',
      ['-xOzf', '-', 'package/ImplementationGuide-' + guide.packageId + '.json'],
      { input: Buffer.from(r.contentBase64, 'base64') }
    )
    assert.equal(archive.status, 0)
    const ig = JSON.parse(archive.stdout.toString())
    const leaf = ig.definition.page.page[0].page[0]
    assert.equal(leaf.title, 'setup')
    if (release === '4.0.1') {
      assert.equal(leaf.nameReference.reference, '#page-setup')
      assert.equal(ig.contained.length, 5)
      assert.match(
        Buffer.from(ig.contained.find((b) => b.id === 'page-setup').data, 'base64').toString(),
        /&lt;script&gt; &amp;/
      )
    } else {
      assert.equal(leaf.name, 'setup.html')
      assert.match(leaf.sourceString, /&lt;script&gt; &amp;/)
      assert.equal(ig.contained, undefined)
    }
    const html = Buffer.from(run('package', { ...args, format: 'html' }).contentBase64, 'base64').toString()
    assert.match(html, /href="#page-setup"/)
    assert.match(html, /id="page-setup"/)
    assert.doesNotMatch(html, /<script>/)
  })
}

import { unzipSync, strFromU8 } from 'fflate'
for (const release of ['4.0.1', '5.0.0', '6.0.0-ballot5']) {
  test('site links are local, complete and reproducible ' + release, () => {
    const workspace = data(release)
    const term = workspace.terminology[0].url
    const url = workspace.profiles[0].url
    const linked = [
      { ...pages[0], body: 'See [[page:start]] and [[resource:' + url + ']]' },
      { ...pages[1], title: 'Usage <safe>', body: '- [[resource:' + term + ']]' },
    ]
    const args = { workspace, guide: { ...guide, pages: linked, terminology: [term] }, format: 'site' }
    const r = run('package', args)
    assert.equal(run('package', args).sha256, r.sha256)
    const files = unzipSync(Buffer.from(r.contentBase64, 'base64'))
    const html = strFromU8(files['index.html'])
    assert.match(html, /<a href="start.html">Usage &lt;safe&gt;<\/a>/)
    assert.match(html, /href="StructureDefinition-local-patient.html"/)
    assert.match(strFromU8(files['start.html']), /href="ValueSet-local.html"/)
    assert.equal(JSON.parse(strFromU8(files['ValueSet-local.json'])).url, term)
    for (const [path, bytes] of Object.entries(files)) {
      assert.match(path, /^[A-Za-z0-9.-]+$/)
      const body = strFromU8(bytes)
      assert.doesNotMatch(body, /patient-secret|<safe>/)
      if (path.endsWith('.html'))
        for (const [, href] of body.matchAll(/href="([^"]+)"/g))
          assert.ok(Object.hasOwn(files, href), path + ' to ' + href)
    }
    const single = Buffer.from(run('package', { ...args, format: 'html' }).contentBase64, 'base64').toString()
    assert.match(single, /href="#r0">LocalPatient/)
    assert.match(single, /href="#page-start">Usage &lt;safe&gt;/)
    for (const format of ['check', 'tgz', 'site', 'html']) {
      assert.throws(
        () => run('package', { ...args, format, guide: { ...guide, pages: linked } }),
        /Unresolved link on page start/
      )
      assert.throws(
        () => run('package', { ...args, format, guide: { ...guide, pages: linked.slice(0, 1) } }),
        /Unresolved link on page index/
      )
    }
  })
}
test(
  'site without chapters still has a landing page and only explicitly selected examples',
  { skip: !existsSync(worker) },
  () => {
    const workspace = data()
    const url = workspace.profiles[0].url
    const result = run('package', { workspace, guide, format: 'site', examples: [{ url, index: 0 }] })
    const files = unzipSync(Buffer.from(result.contentBase64, 'base64'))
    assert.ok(files['index.html'])
    assert.match(strFromU8(files['example.1.html']), /href="StructureDefinition-local-patient.html"/)
    assert.equal(JSON.parse(strFromU8(files['example.1.json'])).id, 'patient-secret')
  }
)
