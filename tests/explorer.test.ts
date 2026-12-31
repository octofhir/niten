import assert from 'node:assert/strict'
import { test } from 'node:test'
import core from '../src/entities/workspace/config/core.json' with { type: 'json' }
import {
  ancestors,
  diagnosticTarget,
  explorerRows,
  filterIndex,
  model,
  pathTree,
  profile,
  searchPath,
  searchTree,
  setRule,
  starter,
  visibleSelection,
} from '../src/entities/profile/index.ts'

test('search finds unexpanded datatype fields without changing the active tree', () => {
  const profiles = starter()
  const open = ['Patient']
  const current = model(profiles[0], profiles, core, open)
  const index = searchTree(current, profiles[0], profiles, core)
  const rows = explorerRows(index, open, 'Identifier.System', [])
  assert.deepEqual(rows.ids, ['Patient', 'Patient.identifier', 'Patient.identifier.system'])
  assert.equal(rows.first, 'Patient.identifier.system')
  assert.deepEqual([...rows.expanded].sort(), ['Patient', 'Patient.identifier'])
  assert.equal(current.elements.has(rows.first), false)
  assert.deepEqual(open, ['Patient'])
  assert.deepEqual(explorerRows(index, open, 'identifier.system', ['local']).ids, [])
  assert.equal(explorerRows(index, open, 'family', []).first, 'Patient.name.family')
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
  assert.deepEqual(explorerRows(modelTree, ['Patient.name'], '', []).ids, ['Patient'])
})

test('search accepts FSH reslices, choice fields and example instance paths', () => {
  assert.equal(searchPath('Patient.telecom[work][desk].value'), 'Patient.telecom:work/desk.value')
  assert.equal(searchPath('Observation.value[x][valueQuantity]'), 'Observation.value[x]:valueQuantity')
  assert.equal(
    searchPath('Observation.component[lab].code.coding[loinc]'),
    'Observation.component:lab.code.coding:loinc'
  )
  assert.equal(searchPath('Patient.name[2].given[1]'), 'Patient.name.given')
  assert.deepEqual(ancestors('Patient.telecom:work/desk.value'), [
    'Patient',
    'Patient.telecom',
    'Patient.telecom:work',
    'Patient.telecom:work/desk',
  ])
  const sd = profile('Numbers', 'Patient')
  setRule(sd, 'Patient.telecom:work/desk.value', { short: 'Clinic desk extension' })
  const tree = model(sd, [sd], core, [])
  const rows = explorerRows(tree, [], 'telecom[work][desk].value', [])
  assert.equal(rows.first, 'Patient.telecom:work/desk.value')
  assert.deepEqual(rows.ids, [...ancestors(rows.first), rows.first])
  assert.equal(explorerRows(tree, [], 'desk clinic', []).first, rows.first)
})

test('filter intersections keep context out of the result count and follow parent rules', () => {
  const base = profile('Base', 'Patient')
  const child = profile('Local', 'Patient', base.url)
  setRule(base, 'Patient.name', { mustSupport: true })
  setRule(child, 'Patient.name', { min: 1 })
  setRule(base, 'Patient.identifier', { min: 1 })
  setRule(child, 'Patient.birthDate', { mustSupport: true })
  setRule(child, 'Patient.telecom:work', { sliceName: 'work' })
  const tree = model(child, [base, child], core, [])
  const index = filterIndex(tree, new Map([['Patient.name', new Set(['Missing name'])]]))
  const rows = explorerRows(tree, [], '', ['local', 'inherited', 'support', 'required', 'issues'], index)
  assert.deepEqual(rows.matches, ['Patient.name'])
  assert.deepEqual(rows.ids, ['Patient', 'Patient.name'])
  assert.equal(rows.hits.has('Patient'), false)
  assert.equal(index.bindings.has('Patient.gender'), true)
  assert.deepEqual([...index.slices], ['Patient.telecom:work'])
  assert.equal(index.inherited.has('Patient.birthDate'), false)
  assert.equal(explorerRows(tree, [], 'birthDate', ['inherited'], index).ids.length, 0)
  assert.equal(explorerRows(tree, [], 'identifier', ['required'], index).first, 'Patient.identifier')
})

test('pasted deep paths expand only requested recursive levels', () => {
  const sd = profile('Intake', 'Questionnaire')
  const tree = model(sd, [sd], core, [])
  const path = 'Questionnaire.item.item.item.item.linkId'
  const next = pathTree(tree, sd, [sd], core, [], path)
  assert.equal(next.elements.has(path), true)
  assert.equal(next.elements.has('Questionnaire.item.item.item.item.item.linkId'), false)
  assert.equal(tree.elements.has(path), false)
  assert.equal(pathTree(tree, sd, [sd], core, [], 'item.'.repeat(100) + 'linkId'), tree)
})

test('issue links use the actual differential target and normalize example indexes and choices', () => {
  const sd = profile('Lab', 'Observation')
  setRule(sd, 'Observation.component.code', { min: 1 })
  setRule(sd, 'Observation.value[x]', { constraint: [{ key: 'result-1' }] })
  const t = model(sd, [sd], core, [])
  assert.deepEqual(
    diagnosticTarget(t, {
      type: 'FS1011',
      path: ['Observation', 'component[2]'],
      message: "Required element 'code' is missing",
    }),
    { id: 'Observation.component.code', path: 'Observation.component[2].code' }
  )
  assert.equal(diagnosticTarget(t, { path: ['Observation', 'valueQuantity'] }).id, 'Observation.value[x]')
  assert.equal(
    diagnosticTarget(t, { path: ['Observation'], 'constraint-key': 'result-1' }).id,
    'Observation.value[x]'
  )
  assert.equal(diagnosticTarget(t, { type: 'unavailable' }).id, '')
})
