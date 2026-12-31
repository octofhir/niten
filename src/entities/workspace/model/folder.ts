import { postJson } from '../../../shared/api/index.ts'
import { startError } from '../../../shared/ui/index.ts'
import { createSignal } from 'solid-js'
import { fhirVersion } from '../config/release.ts'
import { validateGuide } from '../../guide/@x/workspace.ts'
import { type Workspace } from './types.ts'
import { type SD } from '../../../shared/fhir/index.ts'
import { type SourceFile } from '../../fsh/@x/workspace.ts'

type Line = { path: string; line: number }
type Issue = { message: string; file?: number; line?: number }
export type Folder = {
  project: string
  location: string
  fingerprint: string
  writable: boolean
  undoFile?: string
  canonical: string
  title: string
  fhirVersion: string
  packageId: string
  version: string
  config: string
  files: (SourceFile & {
    path: string
    definitions: { name: string; kind: string; line: number; rules?: Line[]; inserts?: Line[] }[]
  })[]
  profiles?: SD[]
  diagnostics?: Issue[]
  warnings?: Issue[]
  notes: string[]
  needsCore?: boolean
  pages: { path: string; title?: string }[]
  resources: { path: string; resourceType: string; id: string; example: boolean }[]
  dependencies: { name: string; version: string }[]
}
const params = new URL(location.href).searchParams
export const project = params.get('ig')
export const startup = !project && ['ig', 'folder'].includes(params.get('open') || '')
export const [folder, setFolder] = createSignal<Folder | undefined>(undefined)
export function folderRequest<T = Folder>(action: string, data: object = {}) {
  return postJson<T>('folder/' + action, { project, ...data }, { fallback: 'Could not open this folder.' })
}
export function fromFolder(info: Folder): Workspace {
  const { canonical, packageId, version, title, profiles } = info
  if (!profiles?.length || info.fhirVersion !== fhirVersion)
    throw Error('Reopen this guide to check its FHIR version and FSH files.')
  const draft: Workspace = {
    profiles,
    samples: {},
    terminology: [],
    folderFingerprint: info.fingerprint,
    fshSources: [
      {
        canonical,
        urls: profiles.map((p) => p.url),
        files: info.files.map(({ name, text }) => ({ name, text })),
      },
    ],
  }
  const guide = { packageId, version, title, canonical }
  try {
    validateGuide(guide)
    draft.guide = guide
  } catch {
    /* A partial SUSHI configuration can still define editable profiles. */
  }
  return draft
}
export function disconnected(e: unknown): never {
  startError(
    'Reopen your guide',
    (e as Error).message + ' Niten keeps a separate draft for each folder.',
    [['Choose an IG folder', '/?open=folder'], ['Return to workspace', '/']]
  )
}
if (project) {
  try {
    const info = await folderRequest('read')
    if (info.fhirVersion !== fhirVersion) throw Error('The FHIR release of this guide changed.')
    setFolder(info)
  } catch (e) {
    disconnected(e)
  }
}
