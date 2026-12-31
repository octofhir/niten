import assert from 'node:assert/strict'
import { test } from 'node:test'
import core from '../src/core.json' with { type: 'json' }
import { model, profile, starter } from '../src/model.ts'
import { explorerRows, searchTree, visibleSelection } from '../src/explorer.ts'

test('search finds unexpanded datatype fields without changing the active tree', () => {
  const profiles = starter()
  const open = ['Patient']
  const current = model(profiles[0], profiles, core, open)
  const index = searchTree(current, profiles[0], profiles, core)
  const rows = explorerRows(index, open, 'Identifier.System', false)
  assert.deepEqual(rows.ids, ['Patient', 'Patient.identifier', 'Patient.identifier.system'])
  assert.equal(rows.first, 'Patient.identifier.system')
  assert.deepEqual([...rows.expanded].sort(), ['Patient', 'Patient.identifier'])
  assert.equal(current.elements.has(rows.first), false)
  assert.deepEqual(open, ['Patient'])
  assert.deepEqual(explorerRows(index, open, 'identifier.system', true).ids, [])
  assert.equal(explorerRows(index, open, 'family', false).first, 'Patient.name.family')
})

test('search projects recursive fields only one level beyond the current tree', () => {
  const p = profile('Form', 'Questionnaire')
  const current = model(p, [p], core, ['Questionnaire'])
  const index = searchTree(current, p, [p], core)
  assert.ok(index.elements.has('Questionnaire.item.item.linkId'))
  assert.ok(!index.elements.has('Questionnaire.item.item.item.linkId'))
})

test('collapsing a datatype or reslice selects the nearest visible ancestor', () => {
  assert.equal(visibleSelection('Patient.name.family', ['Patient']), 'Patient.name')
  assert.equal(visibleSelection('Patient.name.family', []), 'Patient')
  assert.equal(visibleSelection('Patient.name.family', ['Patient', 'Patient.name']), 'Patient.name.family')
  const slice = 'Patient.identifier:mrn'
  const open = ['Patient', 'Patient.identifier', slice + '/official']
  assert.equal(visibleSelection(slice + '/official.use', open), slice)
  const profiles = starter()
  const modelTree = model(profiles[0], profiles, core, ['Patient', 'Patient.name'])
  assert.deepEqual(explorerRows(modelTree, ['Patient.name'], '', false).ids, ['Patient'])
})
