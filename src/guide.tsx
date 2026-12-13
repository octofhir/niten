import { For, Show, untrack, createSignal } from 'solid-js'
import { commit, api, authored, show, work, toast, sd } from './state'
import { agentWorkspace } from './agentReview'
import { fhirVersion } from './activeRelease'
import { resolvePackages } from './guideSettings.mjs'
import type { Guide } from './persistence'
import { I } from './icons'

export function GuideDialog() {
  const [busy, setBusy] = createSignal(false)
  type Report = {
    ok: boolean
    resources: number
    artifacts: string[]
    terminologyWarnings: {
      source: string
      type: string
      url: string
      reason: string
      requested?: string
      available?: string
    }[]
    checks: { name: string; index: number; status: string; errors: number; warnings: number }[]
  }
  const [report, setReport] = createSignal<Report | null>(null)
  let generation = 0
  function invalidate() {
    generation++
    setReport(null)
    setError('')
  }
  const [error, setError] = createSignal('')
  const original = untrack(work)
  const saved = original.guide
  const choices = untrack(authored)
    .filter((p) => p.type !== 'Extension')
    .flatMap((p) =>
      (original.samples[p.url] ?? []).map((resource, index) => ({
        url: p.url,
        name: p.name,
        index,
        resource,
      }))
    )
  const [chosen, setChosen] = createSignal<number[]>([])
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
    const current = ++generation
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
      if (original !== work()) throw Error('Workspace changed. Reopen the package dialog.')
      const samples: Record<string, any[]> = {}
      const examples = chosen().map((i) => {
        const { url, index, resource } = choices[i]
        // Preserve the original numbering for validation errors without sending unselected data.
        samples[url] ??= Array.from({ length: original.samples[url].length }, () => ({}))
        samples[url][index] = resource
        return { url, index }
      })
      const result = await api('guide', {
        workspace: { ...agentWorkspace(), samples },
        guide,
        format: mode,
        examples,
      })
      if (current !== generation || original !== work())
        throw Error('The project or form changed. Run the check again.')
      if (mode === 'check') {
        setReport(result)
        requestAnimationFrame(() =>
          document.querySelector('.guide-report')?.scrollIntoView({ block: 'nearest' })
        )
        return
      }
      const bytes = Uint8Array.from(atob(result.contentBase64), (c) => c.charCodeAt(0))
      const link = document.createElement('a')
      link.href = URL.createObjectURL(
        new Blob([bytes], { type: mode === 'html' ? 'text/html' : 'application/gzip' })
      )
      link.download = result.filename
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 30000)
      show('')
      toast(
        result.filename +
          ' · ' +
          result.resources +
          ' resources' +
          (result.terminologyWarnings.length ? ' · Review terminology with Check package' : '')
      )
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
        onInput={invalidate}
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
            FHIR {fhirVersion} · {authored().length} local definitions with snapshots. Examples are excluded
            by default.
          </p>
          <Show when={pins.length}>
            <p>Package dependencies · {pins.join(', ')}</p>
          </Show>
          <label>
            Package ID
            <input
              name="packageId"
              defaultValue={saved?.packageId ?? ''}
              placeholder="org.example.clinical"
              required
              maxlength={64}
            />
          </label>
          <label>
            Version
            <input name="version" defaultValue={saved?.version ?? '0.1.0'} required />
          </label>
          <label>
            Guide title
            <input name="title" defaultValue={saved?.title ?? ''} required placeholder="Clinical Core" />
          </label>
          <label>
            Canonical base URL
            <input type="url" name="canonical" required defaultValue={saved?.canonical ?? base} />
          </label>
          <p>Resource URLs stay unchanged.</p>
          <label>
            Publisher
            <input name="publisher" defaultValue={saved?.publisher ?? ''} />
          </label>
          <label>
            Description
            <textarea name="description" rows={3} defaultValue={saved?.description ?? ''} />
          </label>
          <label>
            Additional dependencies
            <textarea
              name="packages"
              rows={2}
              defaultValue={packageLines}
              placeholder="hl7.fhir.us.core#7.0.0"
            />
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
                    defaultChecked={saved?.terminology?.includes(t.url) ?? false}
                    value={t.url}
                  />
                  {t.resourceType} · {t.url}
                </label>
              )}
            </For>
          </Show>
          <Show when={choices.length > 0}>
            <section class="guide-examples">
              <strong>Examples · {chosen().length} selected</strong>
              <p>
                Choose synthetic resources only. Selected JSON goes into this download after offline
                validation. Selections are never saved.
              </p>
              <For each={choices}>
                {(entry, i) => (
                  <div class="guide-example">
                    <label class="guide-term">
                      <input
                        type="checkbox"
                        disabled={busy()}
                        onChange={(e) => {
                          const n = i()
                          const checked = e.currentTarget.checked
                          setChosen((prev) =>
                            checked ? [...prev, n].sort((a, b) => a - b) : prev.filter((v) => v !== n)
                          )
                        }}
                      />
                      {entry.name} · Example {entry.index + 1} · {entry.resource.id ?? 'Auto ID'}
                    </label>
                    <details>
                      <summary>Review JSON</summary>
                      <pre>{JSON.stringify(entry.resource, null, 2)}</pre>
                    </details>
                  </div>
                )}
              </For>
            </section>
          </Show>
          <Show when={report()} keyed>
            {(r) => (
              <div class="guide-report" role="status">
                <strong>
                  {!r.ok
                    ? 'Export blocked'
                    : r.terminologyWarnings.length || r.checks.some((c) => c.warnings)
                    ? 'Ready with warnings'
                    : 'Checks passed'}{' '}
                  · {r.resources} resources
                </strong>
                <Show when={r.terminologyWarnings.length > 0}>
                  <p>
                    Review terminology. Include the matching resource or verify that a dependency supplies it.
                  </p>
                  <For each={r.terminologyWarnings}>
                    {(w) => (
                      <div class="guide-warning">
                        {w.source} · {w.type} {w.url}{' '}
                        {w.reason === 'omitted'
                          ? 'is not included'
                          : 'needs ' + w.requested + ', included ' + w.available}
                      </div>
                    )}
                  </For>
                </Show>
                <For each={r.checks}>
                  {(row) => (
                    <div>
                      {row.name} · Example {row.index + 1} · {row.status} · {row.errors} errors ·{' '}
                      {row.warnings} warnings
                    </div>
                  )}
                </For>
                <details>
                  <summary>Definitions and terminology</summary>
                  <For each={r.artifacts}>{(path) => <div>{path}</div>}</For>
                </details>
              </div>
            )}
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
          <button type="submit" value="check" disabled={busy()}>
            Check package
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
