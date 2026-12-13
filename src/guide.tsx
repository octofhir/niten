import { For, Show, untrack, createSignal } from 'solid-js'
import { commit, api, authored, show, work, toast, sd } from './state'
import { agentWorkspace } from './agentReview'
import { fhirVersion } from './activeRelease'
import { resolvePackages } from './guideSettings.mjs'
import type { Guide } from './persistence'
import { I } from './icons'

export function GuideDialog() {
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal('')
  const saved = untrack(work).guide
  const packageLines = Object.entries(saved?.packages ?? {})
    .map(([id, v]) => id + '#' + v)
    .join('\n')
  const base = untrack(sd).url.split('/StructureDefinition/')[0]
  const pins = [
    ...new Set(Object.values(untrack(work).dependencies ?? {}).map((d) => d.name + '#' + d.version)),
  ]
  async function submit(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
    event.preventDefault()
    if (busy()) return
    const data = new FormData(event.currentTarget)
    const mode = (event.submitter as HTMLButtonElement)?.value || 'tgz'
    setBusy(true)
    setError('')
    try {
      const field = (name: string) => String(data.get(name) ?? '').trim()
      const packages: Record<string, string> = Object.create(null)
      for (const line of field('packages')
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)) {
        const [id, v, ...extra] = line.split('#')
        if (!id || !v || extra.length || Object.hasOwn(packages, id))
          throw Error('Use one unique package#version per line.')
        packages[id] = v
      }
      const guide: Guide = {
        packageId: field('packageId'),
        version: field('version'),
        canonical: field('canonical'),
        title: field('title'),
        publisher: field('publisher'),
        description: field('description'),
        packages,
        terminology: data.getAll('terminology').map(String),
      }
      resolvePackages(work(), fhirVersion, guide)
      if (mode === 'save') {
        commit((w) => {
          w.guide = guide
        })
        show('')
        toast('Guide settings updated')
        return
      }
      const result = await api('guide', { workspace: agentWorkspace(), guide, format: mode })
      const bytes = Uint8Array.from(atob(result.contentBase64), (c) => c.charCodeAt(0))
      const link = document.createElement('a')
      link.href = URL.createObjectURL(
        new Blob([bytes], { type: mode === 'html' ? 'text/html' : 'application/gzip' })
      )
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
      <form
        role="dialog"
        aria-modal="true"
        aria-label="Build IG package"
        class="modal guide-modal"
        onSubmit={submit}
      >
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
            <input
              name="packageId"
              value={saved?.packageId ?? ''}
              placeholder="org.example.clinical"
              required
              maxlength={64}
            />
          </label>
          <label>
            Version
            <input name="version" value={saved?.version ?? '0.1.0'} required />
          </label>
          <label>
            Guide title
            <input name="title" value={saved?.title ?? ''} required placeholder="Clinical Core" />
          </label>
          <label>
            Canonical base URL
            <input type="url" name="canonical" required value={saved?.canonical ?? base} />
          </label>
          <p>Resource URLs stay unchanged.</p>
          <label>
            Publisher
            <input name="publisher" value={saved?.publisher ?? ''} />
          </label>
          <label>
            Description
            <textarea name="description" rows={3} value={saved?.description ?? ''} />
          </label>
          <label>
            Additional dependencies
            <textarea name="packages" rows={2} value={packageLines} placeholder="hl7.fhir.us.core#7.0.0" />
          </label>
          <p>
            One package#version per line. Declares dependencies without installing them. Save settings to
            reuse them in this workspace.
          </p>
          <Show when={work().terminology.length}>
            <p>Include only terminology you can redistribute.</p>
            <For each={work().terminology}>
              {(t) => (
                <label class="guide-term">
                  <input
                    type="checkbox"
                    name="terminology"
                    checked={saved?.terminology?.includes(t.url) ?? false}
                    value={t.url}
                  />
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
          <button type="submit" value="save" disabled={busy()}>
            Save settings
          </button>
          <button type="submit" value="html" disabled={busy()}>
            Download HTML
          </button>
          <button type="submit" value="tgz" class="primary" disabled={busy()}>
            {busy() ? 'Building…' : 'Download .tgz'}
          </button>
        </div>
      </form>
    </div>
  )
}
