import { type Dependencies } from '../../package/@x/workspace.ts'
import { type Guide } from '../../guide/@x/workspace.ts'
import { type FshSource } from '../../fsh/@x/workspace.ts'
import { type SD } from '../../../shared/fhir/index.ts'

export type Workspace = {
  folderFingerprint?: string
  fshSources?: FshSource[]
  guide?: Guide
  dependencies?: Dependencies
  profiles: SD[]
  samples: Record<string, any[]>
  terminology: SD[]
}
