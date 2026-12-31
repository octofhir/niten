import test from 'node:test'
import assert from 'node:assert/strict'
import {
  changedLines,
  decode,
  encode,
  initial,
  reviewedCase,
  views,
  workspace,
  type Case,
} from '../src/entities/scenario/index.ts'

const profile = {
  resourceType: 'StructureDefinition',
  id: 'device',
  url: 'https://example.org/device',
  name: 'Device',
}
const valid = { valid: true, warnings: [], errors: [] }
const invalid = { ...valid, valid: false }
const sample = { resourceType: 'Observation', id: 'sample' }
const scenario: Case = {
  id: 'reading',
  title: 'Reading',
  question: 'Is a value needed?',
  path: 'Observation',
  beforeLabel: 'Optional',
  afterLabel: 'Required',
  explanation: '',
  examples: [
    { name: 'Previous', resource: { ...sample, id: 'existing' } },
    { name: 'New', resource: sample },
  ],
  before: { profile, results: [invalid, valid], fsh: 'original' },
  after: { profile, results: [invalid, invalid], fsh: 'proposed' },
  terminology: [],
  patch: '',
  trial: { index: 1, resource: { ...sample, valueBoolean: true }, before: valid, after: valid },
}

test('start on the affected example and keep every preset link reversible', () => {
  const s = initial(scenario)
  assert.equal(s.example, 1)
  for (const view of views)
    for (const revision of ['before', 'after'] as const)
      for (const adjusted of [true, false]) {
        const next = { ...s, view, revision, adjusted }
        assert.deepEqual(decode([scenario], encode(next)), next)
      }
  for (const hash of [
    '#reading/bogus/0/other',
    '#unknown/after/3/fsh',
    '#reading/after/1e0/file',
    '#https://example.org/sample',
  ]) {
    assert.deepEqual(decode([scenario], hash), s)
  }
})

test('a trial changes only the target sample in both reviews and workspace export', () => {
  const c = reviewedCase(scenario, true)
  assert.equal(c.before.profile, scenario.before.profile)
  assert.deepEqual(c.after.results, [invalid, valid])
  assert.deepEqual(c.before.results, [invalid, valid])
  assert.deepEqual(workspace(c, c.after).samples[profile.url], [
    scenario.examples[0].resource,
    scenario.trial.resource,
  ])
  assert.equal(reviewedCase(scenario, false).after.results[1], invalid)
  assert.deepEqual(scenario.examples[1].resource, sample)
})

test('mark the correct FSH lines in each revision across multiple hunks', () => {
  const patch = [
    '--- a/profile',
    '+++ b/profile',
    '@@ -1,2 +1,3 @@',
    ' same',
    '-old',
    '+new',
    '+extra',
    '@@ -7 +8 @@',
    '-old',
    '+new',
  ].join('\n')
  assert.deepEqual([...changedLines(patch, 'before')], [2, 7])
  assert.deepEqual([...changedLines(patch, 'after')], [2, 3, 8])
})
