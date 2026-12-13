import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import { run } from '../cli/tools.mjs'
import { profile, setRule } from '../src/model.ts'

const engine = new URL(
  '../engine/target/debug/niten-engine' + (process.platform === 'win32' ? '.exe' : ''),
  import.meta.url
)
const binding = {
  strength: 'required',
  valueSet: 'https://example.org/ValueSet/demo',
  description: 'Synthetic example',
}
const constraint = [
  { key: 'contact-1', severity: 'error', human: 'Given name required', expression: 'name.given.exists()' },
  { key: 'contact-2', severity: 'warning', human: 'Birth date preferred', expression: 'birthDate.exists()' },
]

function fixture() {
  const base = profile('BasePatient', 'Patient')
  const child = profile('LocalPatient', 'Patient', base.url)
  child.snapshot = { element: [] }
  const workspace = { niten: 1, profiles: [base, child], samples: {} }
  return { workspace, url: child.url }
}

function apply(src, id, changes) {
  const input = { ...src, id, changes }
  const preview = run('edit', input)
  assert.equal(preview.applied, false)
  assert.equal(preview.workspace, undefined)
  assert.deepEqual(preview.issues, [])
  const result = run('edit', { ...input, apply: true, expectedRevision: preview.revision })
  assert.equal(result.nextRevision, preview.nextRevision)
  return { workspace: result.workspace, url: src.url }
}

test('agent schemas describe strict nullable binding and invariant fields', () => {
  const tools = run('describe', {}).tools
  const edit = tools.find((t) => t.name === 'niten_edit')
  const fields = edit.inputSchema.properties.changes.properties
  assert.deepEqual(fields.binding.type, ['object', 'null'])
  assert.equal(fields.binding.additionalProperties, false)
  assert.deepEqual(fields.binding.required, ['strength', 'valueSet'])
  assert.deepEqual(fields.constraint.type, ['array', 'null'])
  assert.equal(fields.constraint.minItems, 1)
  assert.equal(fields.constraint.items.additionalProperties, false)
  assert.deepEqual(fields.constraint.items.required, ['key', 'severity', 'human', 'expression'])
})

test('binding and constraint edits preserve siblings, inherited rules and the source revision', () => {
  const src = fixture()
  const id = 'Patient.gender'
  const inherited = { key: 'base-1', severity: 'error', human: 'Gender present', expression: 'exists()' }
  setRule(src.workspace.profiles[0], id, { constraint: [inherited] })
  setRule(src.workspace.profiles[1], id, { mustSupport: true })
  src.workspace.profiles[1].snapshot = { element: [] }
  const saved = structuredClone(src.workspace)
  const local = { ...constraint[0], source: src.url, expression: "$this != 'unknown'" }
  const changes = { binding: { ...binding, valueSet: binding.valueSet + '|1.2' }, constraint: [local] }
  const preview = run('edit', { ...src, id, changes })
  assert.deepEqual(preview.droppedSnapshots, [src.url])
  assert.deepEqual(preview.after.constraint, [local])
  const edited = apply(src, id, changes)
  assert.deepEqual(src.workspace, saved)
  assert.throws(
    () => run('edit', { ...edited, id, changes, expectedRevision: preview.revision, apply: true }),
    { code: 'revision_conflict' }
  )
  const view = run('inspect', { ...edited, id })
  assert.deepEqual(view.effective.constraint, [inherited, local])
  assert.equal(view.effective.binding.valueSet, changes.binding.valueSet)
  const fsh = run('export', { ...edited, format: 'fsh' }).content
  assert.ok(fsh.includes('* gender from ' + changes.binding.valueSet + ' (required)'))
  assert.ok(fsh.includes('* gender obeys contact-1'))
  assert.doesNotMatch(fsh, /base-1|Unsupported/)
  const replacement = apply(edited, id, { constraint: [constraint[1]] })
  assert.deepEqual(run('inspect', { ...replacement, id }).effective.constraint, [inherited, constraint[1]])
  const reset = apply(replacement, id, { binding: null, constraint: null })
  const restored = run('inspect', { ...reset, id })
  assert.deepEqual(restored.local, { id, path: id, mustSupport: true })
  assert.deepEqual(restored.effective.binding, restored.inherited.binding)
  assert.deepEqual(restored.effective.constraint, [inherited])
})

test('malformed nested values fail before preview and cannot replace valid fields', () => {
  const src = { ...fixture(), id: 'Patient.gender' }
  const saved = structuredClone(src.workspace)
  const invalidBindings = [
    false,
    [],
    [binding],
    {},
    { strength: 'required' },
    { ...binding, valueSet: ['https://example.org'] },
    { ...binding, valueSet: 'not-a-canonical' },
    { ...binding, valueSet: 'https://example.org|v1|v2' },
    { ...binding, valueSet: 'urn:oid:1.2.3|' },
    { ...binding, description: '  ' },
    { ...binding, strength: 'mandatory' },
    { ...binding, extra: true },
  ]
  const c = constraint[0]
  const invalidConstraints = [
    false,
    c,
    [],
    [null],
    [c, c],
    [c, { ...c, expression: 'false' }],
    [[c]],
    [{ ...c, source: src.workspace.profiles[0].url }],
    [{ ...c, severity: 'fatal' }],
    [{ ...c, expression: '  ' }],
    [{ ...c, human: null }],
    [{ ...c, key: 'bad key' }],
    [{ ...c, key: 'x'.repeat(65) }],
    [{ ...c, extra: true }],
    [{ key: 'incomplete' }],
  ]
  for (const changes of [
    ...invalidBindings.map((binding) => ({ binding })),
    ...invalidConstraints.map((constraint) => ({ constraint })),
  ]) {
    assert.throws(() => run('edit', { ...src, changes }), { code: 'invalid_input' })
  }
  assert.deepEqual(src.workspace, saved)
  const urn = { ...binding, valueSet: 'urn:oid:1.2.3' }
  assert.deepEqual(run('edit', { ...src, changes: { binding: urn } }).after.binding, urn)
})

test('semantic conflicts appear in preview and block apply', () => {
  const src = fixture()
  setRule(src.workspace.profiles[0], 'Patient', { constraint })
  for (const [id, changes, expected] of [
    ['Patient.gender', { binding: { ...binding, strength: 'example' } }, /binding strength/],
    ['Patient.birthDate', { binding }, /coded element/],
    ['Patient', { constraint: [{ ...constraint[0], expression: 'false' }] }, /inherited definition/],
  ]) {
    const request = { ...src, id, changes }
    const preview = run('edit', request)
    assert.ok(preview.issues.some((issue) => expected.test(issue.message)))
    assert.throws(() => run('edit', { ...request, apply: true, expectedRevision: preview.revision }), {
      code: 'invalid_edit',
    })
  }
})

test(
  'applied rules reach offline terminology and FHIRPath in the Rust worker',
  {
    skip: !existsSync(engine) && 'Build the Rust worker first.',
  },
  () => {
    const src = fixture()
    const target = {
      ...src,
      workspace: {
        ...src.workspace,
        terminology: [
          {
            resourceType: 'ValueSet',
            url: binding.valueSet,
            status: 'active',
            compose: {
              include: [
                { system: 'http://hl7.org/fhir/administrative-gender', concept: [{ code: 'female' }] },
              ],
            },
          },
        ],
      },
    }
    const edited = apply(apply(target, 'Patient.gender', { binding }), 'Patient', { constraint })
    const { results } = run('validate', {
      ...edited,
      examples: [
        {
          resourceType: 'Patient',
          name: [{ given: ['Synthetic'] }],
          gender: 'female',
          birthDate: '2000-02-29',
        },
        { resourceType: 'Patient', gender: 'male' },
      ],
    })
    assert.equal(results[0].valid, true)
    assert.equal(results[1].valid, false)
    assert.ok(results[1].errors.some((e) => e.type === 'FS1012' && e.expected === binding.valueSet))
    assert.ok(results[1].errors.some((e) => e['constraint-key'] === 'contact-1'))
    assert.ok(results[1].warnings.some((e) => e['constraint-key'] === 'contact-2'))
  }
)
