import { For, Show, untrack, createSignal } from 'solid-js'
import { api, authored, show, work, toast, sd } from './state'
import { agentWorkspace } from './agentReview'
import { fhirVersion } from './activeRelease'
import { I } from './icons'

export function GuideDialog() {
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal('')
  const base = untrack(sd).url.split('/StructureDefinition/')[0]
  const pins = [
    ...new Set(Object.values(untrack(work).dependencies ?? {}).map((d) => d.name + '#' + d.version)),
  ]
  async function submit(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
    event.preventDefault()
    if (busy()) return
    const data = new FormData(event.currentTarget)
    const guide = { ...Object.fromEntries(data), terminology: data.getAll('terminology') }
    setBusy(true)
    setError('')
    try {
      const result = await api('guide', { workspace: agentWorkspace(), guide })
      const bytes = Uint8Array.from(atob(result.contentBase64), (c) => c.charCodeAt(0))
      const link = document.createElement('a')
      link.href = URL.createObjectURL(new Blob([bytes], { type: 'application/gzip' }))
      link.download = result.filename
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 30000)
      show('')
      toast(result.filename + ' · ' + result.resources + ' resources')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div class="overlay">
      <form role="dialog" aria-modal="true" aria-label="Build IG package" class="modal" onSubmit={submit}>
        <div class="modalhead">
          <h2>Build IG package</h2>
          <button type="button" disabled={busy()} aria-label="Close" onClick={() => show('')}>
            <I n="X" />
          </button>
        </div>
        <div class="modalbody scroll">
          <p>
            FHIR {fhirVersion} · {authored().length} local definitions with snapshots. Examples and editor
            settings stay private.
          </p>
          <Show when={pins.length}>
            <p>Package dependencies · {pins.join(', ')}</p>
          </Show>
          <label>
            Package ID
            <input name="packageId" placeholder="org.example.clinical" required maxlength={64} />
          </label>
          <label>
            Version
            <input name="version" value="0.1.0" required />
          </label>
          <label>
            Guide title
            <input name="title" required placeholder="Clinical Core" />
          </label>
          <label>
            Canonical base URL
            <input type="url" name="canonical" required value={base} />
          </label>
          <p>Resource URLs stay unchanged.</p>
          <label>
            Publisher
            <input name="publisher" />
          </label>
          <Show when={work().terminology.length}>
            <p>Include only terminology you can redistribute.</p>
            <For each={work().terminology}>
              {(t) => (
                <label class="guide-term">
                  <input type="checkbox" name="terminology" value={t.url} />
                  {t.resourceType} · {t.url}
                </label>
              )}
            </For>
          </Show>
          <Show when={error()}>
            <div class="errorline" role="alert">
              {error()}
            </div>
          </Show>
        </div>
        <div class="actions">
          <button type="button" disabled={busy()} onClick={() => show('Export')}>
            Back
          </button>
          <button type="submit" class="primary" disabled={busy()}>
            {busy() ? 'Building…' : 'Download .tgz'}
          </button>
        </div>
      </form>
    </div>
  )
}
