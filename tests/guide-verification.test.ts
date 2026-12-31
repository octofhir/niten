import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cli, run } from './native.ts'

const demo = () => JSON.parse(readFileSync('examples/device-reading.json', 'utf8'))
const guide = {
  packageId: 'org.example.readings',
  title: 'Readings',
  version: '1.0.0',
  canonical: 'https://example.org/niten',
}

test('the exact download is checked without borrowing terminology or example values from the project', () => {
  const workspace = demo()
  const url = workspace.profiles[0].url
  const [cs, vs] = workspace.terminology
  const args = { workspace, guide, examples: [{ url, index: 0 }] }
  const report = run('package', { ...args, format: 'check' })
  assert.equal(report.checks[0].status, 'passed')
  assert.equal(report.ok, true)
  assert.equal(report.verification.complete, false)
  assert.equal(report.verification.checks[0].status, 'incomplete')
  assert.equal(report.verification.issues[0].url, vs.url)
  assert.equal(report.verification.issues[0].path, 'Observation.code')
  assert.doesNotMatch(JSON.stringify(report), /example-1|power|effectiveDateTime|contentBase64/)
  const complete = { ...args, guide: { ...guide, terminology: [vs.url, cs.url] } }
  const check = run('package', { ...complete, format: 'check' })
  const archive = run('package', complete)
  assert.equal(check.verification.sha256, archive.sha256)
  assert.deepEqual(check.verification, archive.verification)
  assert.equal(check.verification.complete, true)
  assert.equal(check.verification.checks[0].status, 'passed')
})

test('only declared exact packages can supply guide URLs and transitive terminology references', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'niten-guide-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const workspace = demo()
  const [cs, vs] = workspace.terminology
  const url = workspace.profiles[0].url
  const name = 'org.example.metrics'
  const version = '3.2.1'
  const path = join(home, '.fhir/packages', name + '#' + version, 'package')
  mkdirSync(path, { recursive: true })
  function write(filename: string, value: object) {
    writeFileSync(join(path, filename + '.json'), JSON.stringify(value))
  }
  const canonical = 'https://example.org/ImplementationGuide/metrics'
  write('package', { name, version, fhirVersions: ['4.0.1'], type: 'fhir.ig' })
  write('ImplementationGuide-metrics', {
    resourceType: 'ImplementationGuide',
    url: canonical,
    packageId: name,
    version,
  })
  write('ValueSet-metrics', { ...vs, version: '2.0.0' })
  write('CodeSystem-metrics', cs)
  const build = (packages: object, format = 'check', example = false) => {
    const result = spawnSync(cli, ['package'], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home, USERPROFILE: home, NITEN_PACKAGE_CACHE: join(home, 'cache') },
      input: JSON.stringify({
        workspace,
        guide: { ...guide, packages },
        format,
        examples: example ? [{ url, index: 0 }] : [],
      }),
      timeout: 45000,
    })
    if (result.status === 1 && result.stdout) throw Error(JSON.parse(result.stdout).error.message)
    assert.equal(result.status, 0, result.stderr || result.stdout.slice(0, 200))
    return JSON.parse(result.stdout)
  }
  assert.equal(build({}).verification.issues[0].url, vs.url)
  const wrong = build({ [name]: '3.2.0' })
  assert.equal(wrong.verification.issues[0].kind, 'missing-package')
  assert.equal(wrong.verification.issues[1].url, vs.url)
  const output = build({ [name]: version }, 'tgz', true)
  assert.deepEqual(output.verification.issues, [])
  assert.equal(output.verification.externalResources, 2)
  assert.equal(output.verification.checks[0].status, 'passed')
  const ig = spawnSync('tar', ['-xzOf', '-', 'package/ImplementationGuide-' + guide.packageId + '.json'], {
    input: Buffer.from(output.contentBase64, 'base64'),
  })
  assert.deepEqual(JSON.parse(ig.stdout.toString()).dependsOn, [{ packageId: name, version, uri: canonical }])
  write('CodeSystem-metrics', { ...cs, concept: cs.concept.slice(1) })
  const changed = build({ [name]: version }, 'check', true)
  assert.equal(changed.ok, false)
  assert.equal(changed.checks[0].status, 'passed')
  assert.equal(changed.verification.checks[0].status, 'failed')
  assert.throws(() => build({ [name]: version }, 'tgz', true), /failed validation in the archive/)
  workspace.profiles[0].differential.element[1].binding.valueSet = vs.url + '|1.0.0'
  const mismatch = build({ [name]: version })
  assert.equal(mismatch.verification.issues[0].kind, 'version')
  assert.equal(mismatch.verification.issues[0].available, '2.0.0')
})
