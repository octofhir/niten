import { createMemo, createSignal, onCleanup } from 'solid-js'
import { decode, encode, reviewedCase, workspace, type Case, type Selection, type View } from '../../../entities/scenario/index.ts'
import { download as downloadFile } from '../../../shared/lib/index.ts'

const isStart = (hash: string) => hash === '#start' || hash.startsWith('#start/')

export type DemoSession = ReturnType<typeof createDemoSession>

export function createDemoSession(cases: Case[]) {
  const [install, setInstall] = createSignal(isStart(location.hash))
  const [selection, setSelection] = createSignal(decode(cases, location.hash))
  const original = createMemo(() => selection().scenario)
  const adjusted = createMemo(() => selection().adjusted)
  const scenario = createMemo(() => reviewedCase(original(), adjusted()))
  const proposed = () => selection().revision === 'after'
  const version = () => scenario()[selection().revision]
  const example = () => scenario().examples[selection().example]
  const row = () => version().results[selection().example]
  const [notice, inform] = createSignal('')
  let timer = 0
  function notify(message: string) {
    clearTimeout(timer)
    inform(message)
    timer = window.setTimeout(() => inform(''), 2600)
  }
  function choose(patch: Partial<Selection>) {
    const next = { ...selection(), ...patch }
    if (next.scenario !== original()) {
      history.replaceState(null, '', encode(selection()))
      history.pushState(null, '', encode(next))
    } else history.replaceState(null, '', encode(next))
    setSelection(next)
    inform('')
  }
  function onHashChange() {
    const start = isStart(location.hash)
    if (!start) setSelection(decode(cases, location.hash))
    if (install() !== start) {
      inform('')
      window.scrollTo(0, 0)
    }
    setInstall(start)
  }
  window.addEventListener('hashchange', onHashChange)
  onCleanup(() => {
    window.removeEventListener('hashchange', onHashChange)
    clearTimeout(timer)
  })

  const filename = () => version().profile.id
  const json = (obj: unknown) => JSON.stringify(obj, null, 2)
  const files = createMemo(() => ({
    FSH: { name: filename() + '.fsh', content: version().fsh },
    'Example JSON': { name: example().resource.id + '.json', content: json(example().resource) },
    'Profile JSON': { name: 'StructureDefinition-' + filename() + '.json', content: json(version().profile) },
    Patch: { name: filename() + '.patch', content: scenario().patch },
    Workspace: { name: filename() + '-workspace.json', content: json(workspace(scenario(), version())) },
  }))
  const current = () => files()[selection().view]
  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text)
      notify(label + ' copied')
    } catch {
      window.prompt('Copy ' + label.toLowerCase(), text)
    }
  }
  function download(key: View | 'Workspace') {
    const file = files()[key]
    downloadFile(file.name, new Blob([file.content], { type: 'application/octet-stream' }))
  }

  return { cases, install, selection, original, scenario, proposed, version, row, notice, choose, current, copy, download }
}
