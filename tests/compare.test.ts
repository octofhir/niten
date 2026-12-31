import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { profile, setRule, starter } from '../src/model.ts'
import { run } from '../cli/tools.mjs'

function pair(version = '4.0.1') {
  const base = profile('BasePatient', 'Patient', undefined, undefined, version)
  base.version = 'a'
  const child = profile('LeafPatient', 'Patient', base.url + '|a', undefined, version)
  const url = child.url
  const workspace = {
    niten: 1,
    profiles: [child, base],
    terminology: [] as any[],
    dependencies: { [base.url]: { name: 'example.base', version: '1.0.0', core: false } },
    samples: { [url]: [{ resourceType: 'Patient', id: 'private-sample' }] as any[] },
  }
  return { workspace, other: structuredClone(workspace), url }
}

for (const version of ['4.0.1', '5.0.0', '6.0.0-ballot5']) {
  test('effective rules, pins and parent verdicts stay independent in ' + version, () => {
    const args = pair(version)
    const { workspace, other, url } = args
    setRule(other.profiles[1], 'Patient.name', { min: 1 })
    other.dependencies[other.profiles[1].url].version = '2.0.0'
    const original = structuredClone(args)
    const result = run('compare', args)
    assert.deepEqual(args, original)
    assert.equal(result.semantic.changes[0].rule, 'min-increased')
    assert.equal(result.semantic.changes[0].path, 'Patient.name')
    assert.equal(result.semantic.changes[0].severity, 'breaking')
    assert.ok(result.declarations.some((c) => c.profile === 'BasePatient' && c.field === 'package'))
    assert.equal(result.impact.counts.regression, 1)
    const [row] = result.impact.examples
    assert.equal(row.before.baseValid, true)
    assert.equal(row.after.baseValid, false)
    assert.equal(row.after.diagnostics[0].delta, 'added')
    assert.doesNotMatch(JSON.stringify(result), /private-sample/)
    assert.equal(result.revision, run('list', { workspace }).revision)
    assert.equal(result.otherRevision, run('list', { workspace: other }).revision)
    const reversed = run('compare', { workspace: other, other: workspace, url })
    assert.equal(reversed.impact.counts.fixed, 1)
    assert.equal(reversed.impact.examples[0].before.diagnostics[0].delta, 'removed')
    assert.equal(reversed.semantic.changes[0].rule, 'min-decreased')
    assert.deepEqual(run('diff', args).changes, [])
  })
}

test('example identity uses the full input, not index, ID, object key order or a set of IDs', () => {
  const { workspace, other, url } = pair()
  const sample = workspace.samples[url][0]
  const amended = { ...sample, name: [{ family: 'Synthetic' }] }
  workspace.samples[url].push(sample)
  other.samples[url] = [amended, { id: sample.id, resourceType: 'Patient' }]
  setRule(other.profiles[0], 'Patient.name', { min: 1 })
  const result = run('compare', { workspace, other, url })
  assert.deepEqual(
    result.impact.examples.map((e) => [e.beforeIndex, e.afterIndex, e.change]),
    [
      [0, 1, 'regression'],
      [1, undefined, 'regression'],
      [undefined, 0, 'unchanged'],
    ]
  )
  for (const examplesFrom of ['before', 'after']) {
    const { impact } = run('compare', { workspace, other, url, examplesFrom })
    assert.equal(impact.examples.length, 2)
    assert.equal(impact.counts.regression, examplesFrom === 'before' ? 2 : 1)
  }
  other.samples[url] = []
  assert.deepEqual(run('compare', { workspace, other, url, examplesFrom: 'after' }).impact.examples, [])
})

test('all 100 distinct inputs are checked in bounded batches on both sides', () => {
  const args = pair()
  for (const [side, w] of [args.workspace, args.other].entries())
    w.samples[args.url] = Array.from({ length: 50 }, (_, i) => ({
      resourceType: 'Patient',
      id: side + '-' + i,
    }))
  setRule(args.other.profiles[0], 'Patient.active', { min: 1 })
  const { impact } = run('compare', args)
  assert.equal(impact.counts.regression, 100)
  assert.equal(impact.examples[99].afterIndex, 49)
})

test('changed workspaces can invalidate the same sample through terminology alone', () => {
  const args = pair()
  const { url, workspace, other } = args
  const vs = 'https://example.org/local'
  for (const w of [workspace, other]) {
    setRule(w.profiles[0], 'Patient.gender', { binding: { strength: 'required', valueSet: vs } })
    w.samples[url][0].gender = 'female'
    w.terminology.push({
      resourceType: 'ValueSet',
      url: vs,
      compose: {
        include: [
          {
            system: 'http://hl7.org/fhir/administrative-gender',
            concept: [{ code: w === workspace ? 'female' : 'male' }],
          },
        ],
      },
    })
  }
  const result = run('compare', args)
  assert.equal(result.semantic.changes.length, 0)
  assert.equal(result.terminology[0].status, 'changed')
  assert.equal(result.impact.counts.regression, 1)
  assert.equal(result.impact.examples[0].after.diagnostics[0].code, 'FS1012')
  other.terminology = []
  const missing = run('compare', args)
  assert.equal(missing.impact.counts.incomplete, 1)
  assert.equal(missing.impact.counts.regression, 0)
})

test('unrelated edits leave failures unchanged and new diagnostics are distinguished on failed inputs', () => {
  const args = pair()
  for (const w of [args.workspace, args.other]) {
    for (const id of ['Patient.name', 'Patient.active', 'Patient.identifier'])
      setRule(w.profiles[0], id, { min: 1 })
  }
  args.other.profiles[0].title = 'Edited title'
  const same = run('compare', args)
  assert.equal(same.semantic.status, 'unchanged')
  assert.equal(same.declarations[0].field, 'title')
  assert.equal(same.impact.counts['still-failing'], 1)
  setRule(args.other.profiles[0], 'Patient.birthDate', { min: 1 })
  const changed = run('compare', args).impact
  assert.equal(changed.counts.changed, 1)
  assert.equal(changed.examples[0].after.diagnostics.filter((d) => d.delta === 'added').length, 1)
})

test('addition, removal, missing examples and mixed releases never imply a successful comparison', () => {
  const args = pair()
  const replacement = { niten: 1, profiles: starter(), samples: {}, terminology: [] }
  const removed = run('compare', { ...args, other: replacement })
  assert.equal(removed.semantic.status, 'removed')
  assert.equal(removed.impact.counts.unavailable, 1)
  const added = run('compare', { ...args, workspace: replacement })
  assert.equal(added.semantic.status, 'added')
  assert.equal(added.impact.counts.unavailable, 1)
  const noExamples = run('compare', {
    workspace: replacement,
    other: replacement,
    url: replacement.profiles[2].url,
  })
  assert.deepEqual(noExamples.impact.examples, [])
  const demo = run('compare', {
    workspace: replacement,
    other: replacement,
    url: replacement.profiles[0].url,
  })
  assert.equal(demo.before.generated, true)
  assert.equal(demo.impact.examples.length, 2)
  assert.throws(() => run('compare', { ...args, other: pair('5.0.0').workspace }), /same FHIR release/)
  assert.throws(() => run('compare', { ...args, examplesFrom: 'bogus' }), /example sets/)
  assert.throws(() => run('compare', { ...args, txServer: 'https://example.invalid' }), /Unexpected/)
})

test('the CLI returns comparison JSON and invalid authored constraints block confident verdicts', () => {
  const args = pair()
  setRule(args.other.profiles[0], 'Patient.name', { min: 1, max: '0' })
  const proc = spawnSync(process.execPath, ['cli/niten.mjs', 'compare'], {
    input: JSON.stringify(args),
    encoding: 'utf8',
  })
  assert.equal(proc.status, 0, proc.stderr)
  const data = JSON.parse(proc.stdout)
  assert.equal(data.after.issues[0].id, 'Patient.name')
  assert.equal(data.impact.counts.regression, 0)
  assert.equal(data.impact.counts.incomplete + data.impact.counts.unavailable, 1)
})
