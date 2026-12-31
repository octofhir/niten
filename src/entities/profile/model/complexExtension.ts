import { profile, rule, setRule, slice } from './definition.ts'
import { type SD } from '../../../shared/fhir/index.ts'

export type Part = { path: string; code: string; min: number; max: string }
export function addParts(sd: SD, parts: Part[], allowed: string[]) {
  if (!parts.length) throw Error('Add at least one component.')
  for (const { path, code, min, max } of [...parts].sort(
    (a, b) => a.path.split('.').length - b.path.split('.').length
  )) {
    const names = path.split('.')
    if (names.length > 8 || names.some((n) => !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(n)))
      throw Error('Use short component names separated by dots, up to eight levels.')
    if (!allowed.includes(code)) throw Error('Unsupported component type ' + code)
    if (
      !Number.isSafeInteger(min) ||
      min < 0 ||
      min > 2147483647 ||
      !(max === '*' || (/^[1-9][0-9]*$/.test(max) && Number(max) >= min && Number(max) <= 2147483647))
    )
      throw Error('Invalid cardinality for ' + path)
    let owner = 'Extension'
    for (const n of names.slice(0, -1)) {
      const id = owner + '.extension:' + n
      if (!rule(sd, id)) {
        slice(sd, owner + '.extension', n, 'value', 'url', 'open', 0, '1')
        setRule(sd, id + '.url', { fixedUri: n })
        setRule(sd, id + '.value[x]', { max: '0' })
        setRule(sd, id + '.extension', { min: 1 })
      }
      if (rule(sd, id + '.value[x]')?.max !== '0')
        throw Error(n + ' already has a value. A component cannot have both a value and children.')
      owner = id
    }
    const name = names.at(-1)!
    const id = slice(sd, owner + '.extension', name, 'value', 'url', 'open', min, max)
    setRule(sd, id + '.url', { fixedUri: name })
    setRule(sd, id + '.extension', { max: '0' })
    setRule(sd, id + '.value[x]', { min: 1, type: [{ code }] })
  }
}
export function complexExtension(
  name: string,
  url: string,
  version: string,
  parts: Part[],
  allowed: string[]
) {
  const sd = profile(name, 'Extension', undefined, url, version)
  setRule(sd, 'Extension.url', { fixedUri: url })
  setRule(sd, 'Extension.value[x]', { max: '0' })
  setRule(sd, 'Extension.extension', { min: 1 })
  addParts(sd, parts, allowed)
  return sd
}
