import { type FshSource, validateSources } from '../../fsh/@x/workspace.ts'
import { validateGuide, type Guide } from '../../guide/@x/workspace.ts'
import { type Dependencies } from '../../package/@x/workspace.ts'
import { type SD } from '../../../shared/fhir/index.ts'
import { work } from './session.ts'
import { setTabs, focusProfile } from './selection.ts'
import { show } from './layout.ts'
import { commit } from './history.ts'
import { checkImport } from './checkImport.ts'

export function validateLoad(
  ps: SD[],
  replace = false,
  examples: any = {},
  terminology: SD[] = [],
  pins?: Dependencies
) {
  return checkImport(ps, replace ? undefined : work(), examples, terminology, pins)
}

export function load(
  ps: SD[],
  replace = false,
  examples: any = {},
  terminology: SD[] = [],
  pins?: Dependencies,
  guide?: Guide,
  originals?: FshSource[]
) {
  const sources = replace ? originals : originals ? [...(work().fshSources ?? []), ...originals] : work().fshSources
  validateSources(sources)
  if (replace && guide !== undefined) validateGuide(guide)
  const { dependencies, next, terms } = validateLoad(ps, replace, examples, terminology, pins)
  commit((w) => {
    if (dependencies && Object.keys(dependencies).length) w.dependencies = dependencies
    else delete w.dependencies
    if (sources?.length) w.fshSources = sources
    else delete w.fshSources
    w.profiles = next
    w.terminology = terms
    if (replace) {
      delete w.folderFingerprint
      w.samples = examples
      if (guide) w.guide = guide
      else delete w.guide
    }
  })
  if (replace) setTabs([])
  if (ps.length) focusProfile(ps[0])
  show('')
}
