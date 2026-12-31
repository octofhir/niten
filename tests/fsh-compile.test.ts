import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { compatibility, compile } from './reference/fsh-compile.mjs'
import { prepareCore } from './reference/fsh-core.mjs'
import { reviewExport } from './reference/fsh-review.mjs'
import { projectFSH } from '../src/entities/fsh/index.ts'
import { rule, setRule } from '../src/entities/profile/index.ts'

const localPackages = { skip: process.env.NITEN_SUSHI_TEST !== '1' }
const r4 = '4.0.1'
const canonical = 'https://clinic.example.org/ig'
const header = '\uFEFFProfile: LocalPatient\r\nParent: Patient\r\nId: local-patient\r\n'
const source = (line: string) => [{ name: 'patient.fsh', text: header + line + '\r\n' }]

for (const release of [r4, '5.0.0', '6.0.0-ballot5']) {
  test('Maki and SUSHI agree on a Must Support rule in ' + release, localPackages, async () => {
    const files = source('* name MS')
    const { profiles, warnings } = compile(files, release, canonical)
    assert.deepEqual(warnings, [])
    assert.equal(profiles.length, 1)
    assert.equal(profiles[0].url, canonical + '/StructureDefinition/local-patient')
    assert.equal(profiles[0].fhirVersion, release)
    assert.equal(rule(profiles[0], 'Patient.name')?.mustSupport, true)
    const report = await compatibility(files, profiles, release, canonical)
    assert.equal(report.diagnostics, undefined, JSON.stringify(report.diagnostics))
    assert.deepEqual(report.changes, [])
    assert.deepEqual(report.notes, [])
    // The reference compiler can warn about pre-release support for R6.
    assert.ok(Array.isArray(report.warnings))
  })
}

test('review preserves original bytes and updates only the requested flag', localPackages, () => {
  const files = source('* name 1..*  // Keep this comment')
  const saved = structuredClone(files)
  const { profiles } = compile(files, r4, canonical)
  const original = { files, canonical, urls: profiles.map((p) => p.url) }
  const review = () =>
    reviewExport({
      profiles,
      original,
      canonical,
      fhirVersion: r4,
      files: [{ name: 'generated.fsh', text: projectFSH(profiles) }],
    })

  const unchanged = review()
  assert.equal(unchanged.mode, 'original')
  assert.deepEqual(unchanged.files, saved)
  assert.deepEqual(unchanged.changes, [])
  assert.deepEqual(unchanged.notes, [])

  setRule(profiles[0], 'Patient.name', { mustSupport: true })
  const updated = review()
  assert.equal(updated.mode, 'updated')
  assert.deepEqual(updated.files, source('* name 1..* MS  // Keep this comment'))
  assert.deepEqual(updated.changes, [])
  assert.deepEqual(updated.notes, [])
  assert.deepEqual(files, saved)
})

test('review regenerates when editing saved source would be unsafe', localPackages, () => {
  const files = source('* name 1..* // Keep the stored original intact')
  const saved = structuredClone(files)
  const { profiles } = compile(files, r4, canonical)
  setRule(profiles[0], 'Patient.name', { short: 'Preferred name' })
  const generated = [{ name: 'generated.fsh', text: projectFSH(profiles) }]
  const result = reviewExport({
    profiles,
    files: generated,
    canonical,
    fhirVersion: r4,
    original: { files, canonical, urls: [profiles[0].url] },
  })
  assert.equal(result.mode, 'generated')
  assert.deepEqual(result.files, generated)
  assert.deepEqual(result.changes, [])
  assert.deepEqual(result.notes, [])
  assert.deepEqual(files, saved)
})

test(
  'a failed file reports its original index and line without returning a partial project',
  localPackages,
  () => {
    const files = [
      ...source('* name MS'),
      { name: 'second.fsh', text: '// Header\n\nProfile: Second\nParent: Patient\n* burthDate MS\n' },
    ]
    assert.throws(
      () => compile(files, r4, canonical),
      (error: any) => {
        assert.equal(error.diagnostics[0].file, 1)
        assert.equal(error.diagnostics[0].line, 5)
        assert.match(error.diagnostics[0].message, /burthDate/)
        assert.equal(error.profiles, undefined)
        return true
      }
    )
  }
)

test('requesting compatibility never replaces a missing Maki compiler with SUSHI', localPackages, () => {
  const worker = fileURLToPath(new URL('./reference/fsh-worker.mjs', import.meta.url))
  const output = execFileSync(process.execPath, ['--experimental-strip-types', worker], {
    input: JSON.stringify({ files: source('* name MS'), canonical, fhirVersion: r4, sushi: true }),
    encoding: 'utf8',
    env: { ...process.env, NITEN_FSH: worker + '.missing-compiler' },
  })
  const result = JSON.parse(output)
  assert.match(result.diagnostics[0].message, /compiler is missing/i)
  assert.equal(result.profiles, undefined)
  assert.equal(result.compatibility, undefined)
})

test('a mismatched package digest is rejected before unpacking into a fresh cache', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'niten-core-test-'))
  const previous = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  t.after(async () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(home, { recursive: true, force: true })
  })
  process.env.HOME = process.env.USERPROFILE = home
  let calls = 0
  await assert.rejects(
    prepareCore(join(home, 'cache'), r4, async (url, options) => {
      calls++
      assert.equal(url, 'https://packages-cdn.fhir.org/web/hl7.fhir.r4.core-4.0.1.tgz')
      assert.equal(options.redirect, 'error')
      return new Response('synthetic mismatched archive')
    }),
    /did not match the expected FHIR package/
  )
  assert.equal(calls, 1)
  assert.deepEqual(await readdir(home), [])
})

test('typed assignments and simple extensions round-trip through both compilers', localPackages, async () => {
  const files = [
    {
      name: 'choices.fsh',
      text: [
        'Profile: ClinicReading',
        'Parent: Observation',
        '* valueInteger = -123',
        'Profile: ClinicPatient',
        'Parent: Patient',
        '* deceasedBoolean = true (exactly)',
        'Extension: ClinicalNote',
        'Context: Patient',
        '* value[x] only string',
      ].join('\n'),
    },
  ]
  const { profiles } = compile(files, r4, canonical)
  assert.equal(rule(profiles[0], 'Observation.value[x]:valueInteger')?.patternInteger, -123)
  assert.equal(rule(profiles[1], 'Patient.deceased[x]:deceasedBoolean')?.fixedBoolean, true)
  assert.equal(rule(profiles[2], 'Extension.extension')?.max, '0')
  const result = await compatibility(files, profiles, r4, canonical)
  assert.deepEqual(result, { changes: [], notes: [], warnings: [] })
})

test('a reference compiler disagreement keeps the original Maki date', localPackages, async () => {
  const files = source('* birthDate = 1990')
  const { profiles } = compile(files, r4, canonical)
  const report = await compatibility(files, profiles, r4, canonical)
  assert.equal(report.diagnostics?.[0]?.line, 4)
  assert.equal(rule(profiles[0], 'Patient.birthDate')?.patternDate, '1990')
})

test('reject overflow and weaker inherited rules on the offending line', localPackages, () => {
  for (const text of [
    'Profile: A\nParent: Observation\n* valueInteger = 2147483648',
    'Profile: A\nParent: Observation\n* status ^binding.strength = #example',
    'Profile: A\nParent: Patient\n* name MS\nProfile: B\nParent: A\n* name ^mustSupport = false',
  ]) {
    assert.throws(
      () => compile([{ name: 'clinical.fsh', text }], r4, canonical),
      (err: any) => err.diagnostics?.[0]?.line === text.split('\n').length
    )
  }
})
