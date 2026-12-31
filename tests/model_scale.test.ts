import assert from 'node:assert/strict'
import { test } from 'node:test'
import core from '../src/entities/workspace/config/core.json' with { type: 'json' }
import {
  entries,
  extension,
  model,
  orderByTree,
  ordered,
  problems,
  profile,
  setRule,
  slice,
} from '../src/entities/profile/index.ts'

for (const [type, field, kind] of [
  ['Questionnaire', 'linkId', 'String'],
  ['ExplanationOfBenefit', 'sequence', 'PositiveInt'],
]) {
  test(type + ' keeps shared constraints and ordered slices independent of expansion', () => {
    const sd = profile('Large', type)
    const id = type + '.item'
    const names = Array.from({ length: 250 }, (_, i) => 'row' + (250 - i))
    for (const [i, name] of names.entries()) {
      // Deliberately put each discriminator before its owning slice.
      const key = id + ':' + name
      entries(sd).push(
        { id: key + '.' + field, path: id + '.' + field, ['fixed' + kind]: kind === 'String' ? name : i + 1 },
        { id: key, path: id, sliceName: name, min: 0, max: '1' }
      )
    }
    setRule(sd, id, {
      slicing: { discriminator: [{ type: 'value', path: field }], ordered: true, rules: 'open' },
    })
    setRule(sd, id + '.' + field, { mustSupport: true })
    const initial = structuredClone(sd)
    const key = id + ':row123'
    const open = type === 'Questionnaire' ? key + '.item' : key + '.productOrService'
    const tree = model(sd, [sd], core, [open])
    assert.ok(tree.expanded.has(open))
    assert.deepEqual(problems(sd, tree), [])
    assert.deepEqual(
      tree.children.get(id)?.filter((k) => k.includes(':')),
      names.map((name) => id + ':' + name)
    )
    for (const name of names) {
      const owner = id + ':' + name
      assert.equal(tree.base(owner + '.' + field).mustSupport, true)
      assert.ok(tree.children.get(owner)?.every((child) => child.startsWith(owner + '.')))
    }
    const result = orderByTree(sd, tree)
    assert.deepEqual(result, ordered(sd, [sd], core))
    assert.deepEqual(
      entries(result)
        .slice(0, 4)
        .map((el) => el.id),
      [id, id + '.' + field, id + ':row250', id + ':row250.' + field]
    )
    assert.deepEqual(sd, initial)
  })
}

test('full projection keeps extension choices isolated and copies inline backbone fields', () => {
  const sd = profile('Panel', 'Observation')
  const yes = extension('Flag', 'boolean', 'Observation')
  const note = extension('Note', 'string', 'Observation')
  const group = 'Observation.extension'
  const a = slice(sd, group, 'flag', 'value', 'url', 'open', 0, '1', yes)
  const b = slice(sd, group, 'note', 'value', 'url', 'open', 0, '1', note)
  setRule(sd, a + '.value[x]', { mustSupport: true })
  setRule(sd, b + '.value[x]', { short: 'Note' })
  const pulse = slice(sd, 'Observation.component', 'pulse', 'value', 'code', 'open', 0, '1')
  const tree = model(sd, [sd, yes, note], core, [], true)
  assert.equal(tree.elements.get(a + '.value[x]')?.type[0].code, 'boolean')
  assert.equal(tree.elements.get(b + '.value[x]')?.type[0].code, 'string')
  assert.equal(tree.elements.get(pulse + '.code')?.min, 1)
  assert.equal(tree.elements.get(pulse + '.referenceRange')?.contentReference, '#Observation.referenceRange')
  assert.equal(tree.elements.has(pulse + '.referenceRange.low'), false)
  assert.deepEqual(problems(sd, tree), [])
  const form = profile('Survey', 'Questionnaire')
  const item = slice(form, 'Questionnaire.item', 'question', 'value', 'linkId', 'open', 0, '1')
  const formTree = model(form, [form], core, [], true)
  assert.ok(formTree.elements.has(item + '.enableWhen.question'))
  assert.equal(formTree.elements.has(item + '.item.item'), false)
})

test('closed inherited groups report every added slice and preserve duplicate IDs for validation', () => {
  const base = profile('Base', 'Patient')
  const group = 'Patient.identifier'
  slice(base, group, 'existing', 'value', 'system', 'closed', 0, '1')
  const child = profile('Child', 'Patient', base.url)
  for (const name of ['first', 'second']) setRule(child, group + ':' + name, { min: 1, max: '1' })
  entries(child).push({ ...entries(child)[0] })
  const tree = model(child, [base, child], core, [])
  const issues = problems(child, tree)
  assert.equal(issues.filter((i) => i.message.includes('closed inherited')).length, 3)
  assert.ok(issues.some((i) => i.message === 'Duplicate element ID.'))
  assert.deepEqual(
    entries(orderByTree(child, tree)).map((el) => el.sliceName),
    ['first', 'first', 'second']
  )
})
