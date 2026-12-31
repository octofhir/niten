import assert from 'node:assert/strict'
import { test } from 'node:test'
import core from '../src/entities/workspace/config/core.json' with { type: 'json' }
import {
  entries,
  extension,
  lineage,
  model,
  ordered,
  parent,
  pathOf,
  problems,
  profile,
  rule,
  setRule,
  slice,
} from '../src/entities/profile/index.ts'
import { HL7 } from '../src/shared/fhir/index.ts'

test('a child sees the effective versioned parent and resetting a rule reveals inherited restrictions', () => {
  const base = profile('Base', 'Patient')
  base.version = '1.1'
  setRule(base, 'Patient.name.family', { min: 1, mustSupport: true, short: 'Legal surname' })
  const p = profile('Local', 'Patient', base.url + '|1.1')
  const child = profile('Child', 'Patient', p.url)
  const all = [child, p, base]
  setRule(p, 'Patient.name.family', { short: 'Family name' })
  setRule(child, 'Patient.name.family', { definition: 'Source of truth' })
  const id = 'Patient.name.family'
  const m = model(child, all, core, [])
  assert.equal(m.base(id).short, 'Family name')
  assert.equal(m.elements.get(id)?.min, 1)
  assert.equal(m.elements.get(id)?.type[0].code, 'string')
  assert.equal(m.local.get(id)?.definition, 'Source of truth')
  assert.deepEqual(m.chain, [base, p, child])
  setRule(child, id, { definition: null })
  assert.equal(rule(child, id), undefined)
  assert.equal(model(child, all, core, [parent(id)]).elements.get(id)?.mustSupport, true)
  base.version = '2.0'
  assert.match(problems(child, model(child, all, core, []))[0].message, /Missing parent/)
  base.version = '1.1'
  base.baseDefinition = child.url
  assert.throws(() => lineage(child, all), /Circular/)
})

test('reslices project common fields, preserve slicing metadata and survive reversed differentials', () => {
  const base = profile('Identifiers', 'Patient')
  const id = 'Patient.identifier'
  setRule(base, id + '.value', { min: 1 })
  const mrn = slice(base, id, 'mrn', 'value', 'system', 'open', 1, '*')
  const metadata = rule(base, id)!.slicing
  metadata.description = 'Distinct identifier systems'
  metadata.ordered = true
  slice(base, id, 'other', 'value', 'system', 'open', 0, '1')
  assert.equal(rule(base, id)?.slicing, metadata)
  assert.throws(() => slice(base, id, 'other', 'value', 'system', 'open', 0, '1'), /exists/)
  assert.throws(() => slice(base, id, 'bad', 'value', 'use', 'open', 0, '1'), /discriminator/)
  setRule(base, mrn + '.system', { fixedUri: 'https://example.org/mrn' })
  const sub = slice(base, mrn, 'official', 'value', 'use', 'open', 0, '1')
  setRule(base, sub + '.use', { fixedCode: 'official' })
  const child = profile('Local', 'Patient', base.url)
  setRule(child, sub + '.value', { short: 'Official identifier' })
  setRule(child, sub, { mustSupport: true })
  entries(base).reverse()
  const all = [child, base]
  const saved = structuredClone(all)
  const m = model(child, all, core, [])
  assert.equal(sub, 'Patient.identifier:mrn/official')
  assert.equal(parent(sub), mrn)
  assert.equal(pathOf(sub + '.system'), 'Patient.identifier.system')
  assert.equal(m.elements.get(sub + '.system')?.fixedUri, 'https://example.org/mrn')
  assert.equal(m.base(sub + '.value').min, 1)
  assert.equal(m.base(sub + '.value').max, '1')
  assert.equal(m.base(sub).sliceName, 'mrn/official')
  assert.equal(m.elements.get(sub)?.slicing, undefined)
  assert.equal(m.elements.get(sub + '.value')?.short, 'Official identifier')
  assert.equal(m.elements.get(sub + '.value')?.type[0].code, 'string')
  assert.deepEqual(problems(child, m), [])
  const ids = entries(ordered(base, all, core)).map((e) => e.id)
  assert.ok(ids.indexOf(mrn) < ids.indexOf(sub))
  assert.ok(ids.indexOf(sub) < ids.indexOf(sub + '.use'))
  assert.equal(rule(ordered(child, all, core), sub)?.sliceName, 'mrn/official')
  assert.deepEqual(all, saved)
})

test('choice type restriction expands the right nested fields and reports stale children', () => {
  const p = profile('Vitals', 'Observation')
  const group = 'Observation.component'
  const id = slice(p, group, 'systolic', 'value', 'code', 'open', 1, '1')
  const choice = id + '.value[x]'
  setRule(p, choice + '.unit', { min: 1 })
  setRule(p, choice, { type: [{ code: 'Quantity' }] })
  let m = model(p, [p], core, [])
  assert.equal(m.base(choice + '.unit').type[0].code, 'string')
  assert.equal(m.elements.get(choice + '.unit')?.min, 1)
  assert.equal(m.elements.get(group + '.value[x].unit'), undefined)
  assert.equal(m.elements.get(id + '.code')?.min, 1)
  assert.deepEqual(problems(p, m), [])
  setRule(p, choice, { type: [{ code: 'boolean' }] })
  m = model(p, [p], core, [])
  assert.ok(problems(p, m).some((i) => i.id === choice + '.unit' && i.message.includes('unavailable')))
})

test('local extension restrictions and recursive references are resolved without unbounded expansion', () => {
  const ex = extension('PatientAlias', 'string', 'Patient')
  const p = profile('WithAlias', 'Patient')
  const id = slice(p, 'Patient.extension', 'alias', 'value', 'url', 'open', 0, '1', ex)
  setRule(p, id + '.value[x]', { mustSupport: true })
  const m = model(p, [p, ex], core, ['Patient.birthDate'])
  assert.equal(m.base(id + '.value[x]').min, 1)
  assert.deepEqual(m.base(id + '.value[x]').type, [{ code: 'string' }])
  assert.equal(m.elements.get(id + '.url')?.fixedUri, ex.url)
  assert.equal(m.elements.get(id + '.extension')?.max, '0')
  assert.equal(m.elements.get('Patient.birthDate.extension')?.type[0].code, 'Extension')
  const q = profile('Recursive', 'Questionnaire')
  setRule(q, 'Questionnaire.item.item.item.text', { min: 1 })
  const items = model(q, [q], core, [])
  assert.equal(items.base('Questionnaire.item.item.item.text').type[0].code, 'string')
  assert.equal(items.elements.has('Questionnaire.item.item.item.item.text'), false)
})

test('reports incompatible child constraints, invalid paths and closed groups even on slice-only edits', () => {
  const base = profile('Base', 'Patient')
  const group = 'Patient.identifier'
  setRule(base, group, { max: '2' })
  const mrn = slice(base, group, 'mrn', 'value', 'system', 'closed', 1, '2')
  setRule(base, mrn + '.system', { fixedUri: 'https://example.org/mrn' })
  setRule(base, 'Patient.name', { min: 1, mustSupport: true })
  const inv = {
    key: 'local-1',
    severity: 'warning',
    human: 'Birth date required',
    expression: 'birthDate.exists()',
  }
  setRule(base, 'Patient', { constraint: [inv] })
  const child = profile('Child', 'Patient', base.url)
  setRule(child, mrn + '.system', { fixedUri: 'https://example.org/wrong' })
  setRule(child, group + ':extra', { min: 2, max: '2', sliceName: 'extra' })
  setRule(child, group + ':extra.system', { fixedUri: 'https://example.org/wrong' })
  setRule(child, 'Patient.name', { min: 0, mustSupport: false })
  setRule(child, 'Patient.gender', { binding: { strength: 'example' } })
  setRule(child, 'Patient', { constraint: [{ ...inv, expression: 'name.exists()' }] })
  setRule(child, 'Patient.notHere', { min: 1 })
  const m = model(child, [base, child], core, [])
  const issues = problems(child, m)
    .map((i) => i.message)
    .join('\n')
  for (const pattern of [
    /fixedUri/,
    /closed inherited/,
    /Slice minima/,
    /Duplicate discriminator/,
    /loosen inherited/,
    /Must Support/,
    /binding strength/,
    /Invariant local-1/,
    /unavailable/,
  ])
    assert.match(issues, pattern)
  assert.equal(m.elements.get('Patient')?.constraint.length, 1)
  assert.equal(
    m.elements.get('Patient.gender')?.binding.valueSet,
    'http://hl7.org/fhir/ValueSet/administrative-gender|4.0.1'
  )
})

test('base target restrictions accept a local descendant and reject incompatible resources', () => {
  const patient = profile('LocalPatient', 'Patient')
  const obs = profile('Vitals', 'Observation')
  const child = profile('Panel', 'Observation', obs.url)
  const all = [obs, patient, child]
  const target = (p, url) =>
    setRule(p, 'Observation.subject', { type: [{ code: 'Reference', targetProfile: [url] }] })
  target(obs, HL7 + 'Patient')
  target(child, patient.url)
  assert.deepEqual(problems(child, model(child, all, core, [])), [])
  target(child, HL7 + 'Group')
  assert.match(problems(child, model(child, all, core, []))[0].message, /targetProfile/)
})

test('ordered compound slice groups use complete value tuples for uniqueness',()=>{
 const p=profile('Phones','Patient')
 const id='Patient.telecom'
 const extra=[{type:'value',path:'use'}]
 function phone(name:string,use:string){
   const key=slice(p,id,name,'value','system','open',0,'*',undefined,extra,true)
   setRule(p,key+'.system',{fixedCode:'phone'})
   setRule(p,key+'.use',{fixedCode:use})
 }
 phone('work','work')
 phone('home','home')
 assert.equal(rule(p,id)?.slicing.ordered,true)
 assert.equal(rule(p,id)?.slicing.discriminator.length,2)
 assert.deepEqual(problems(p,model(p,[p],core,[])),[])
 assert.throws(()=>slice(p,id,'wrong','value','system','open',0,'1'),/discriminator/)
 phone('duplicate','work')
 assert.match(problems(p,model(p,[p],core,[]))[0].message,/Duplicate discriminator/)
})
