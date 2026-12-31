import { createSignal } from 'solid-js'
import { fhirVersion } from './activeRelease'
import { validateGuide } from './guideSettings.mjs'
import type { Workspace } from './persistence'
import type { SD } from './model'
import type { SourceFile } from './fshSource'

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
export const startup = !project && params.get('open') === 'ig'
export const [folder, setFolder] = createSignal<Folder | undefined>(undefined)
export async function folderRequest<T = Folder>(action: string, data: object = {}): Promise<T> {
  const res = await fetch('/api/folder/' + action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project, ...data }),
  })
  const result = await res.json()
  if (!res.ok || result.error) throw Error(result.error || 'Could not open this folder.')
  return result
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
  const page = document.getElementById('app')!
  const message = document.createElement('p')
  message.textContent = (e as Error).message + ' Your saved drafts are kept separately for each folder.'
  const link = document.createElement('a')
  link.href = '/'
  link.textContent = 'Return to workspace and choose an IG folder'
  page.replaceChildren(message, link)
  throw e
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
