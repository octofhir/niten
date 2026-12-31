import { release } from './release.ts'

// Only fetch the selected catalogue. Each workspace has one immutable model.
export const core: any = (
  await (release === 'R4'
    ? import('./core.json')
    : release === 'R5'
    ? import('./core-r5.json')
    : import('./core-r6.json'))
).default
export const kinds = Object.keys(core)
  .filter((k) => core[k].kind === 'resource' && !['Resource', 'DomainResource'].includes(k))
  .sort()
export const types = Object.keys(core)
  .filter((k) => core[k].kind !== 'resource' && !['Element', 'BackboneElement'].includes(k))
  .sort()
