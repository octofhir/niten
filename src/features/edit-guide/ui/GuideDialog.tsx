import { postJson } from '../../../shared/api/index.ts'
import { GuideReport, type Report } from './GuideReport.tsx'
import { PageEditor } from './PageEditor.tsx'
import { validatePages, resolvePackages, type Guide } from '../../../entities/guide/index.ts'
import { For, Show, untrack, createSignal } from 'solid-js'
import {
  commit,
  authored,
  work,
  sd,
  show,
  toast,
  focusProfile,
  setView,
  agentWorkspace,
  fhirVersion,
} from '../../../entities/workspace/index.ts'
import { I } from '../../../shared/ui/index.ts'

import './guide.css'

export function GuideDialog(props: { editing: boolean }) {
  const [busy, setBusy] = createSignal(false)
  let form!: HTMLFormElement
  const [checking, setChecking] = createSignal(false)
  let checkedGuide: Guide
  function recheck() {
    invalidate()
    // Solid batches the selection change with the button click. Wait for
    // the controls and signals to agree before serializing the next request.
    const next = generation
    requestAnimationFrame(() => {
      if (form.isConnected && next === generation)
        form.requestSubmit(form.querySelector<HTMLButtonElement>('button[value="check"]')!)
    })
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
  const [included, setIncluded] = createSignal(saved?.terminology ?? [])
  const [editing, edit] = createSignal(props.editing)
  const [pages, setPages] = createSignal(saved?.pages ?? [])
  const changed = () => JSON.stringify(saved?.pages ?? []) !== JSON.stringify(pages())
  function close(target = '') {
    if (!busy() && (!changed() || confirm('Discard unsaved guide page changes?'))) show(target)
  }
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
    try {
      validatePages(pages())
    } catch (e) {
      edit(true)
      setError((e as Error).message)
      requestAnimationFrame(() =>
        document.querySelector('.guide-modal [role=alert]')?.scrollIntoView({ block: 'nearest' })
      )
      return
    }
    if (!event.currentTarget.checkValidity()) {
      edit(false)
      requestAnimationFrame(() => document.querySelector<HTMLFormElement>('.guide-modal')?.reportValidity())
      return
    }
    const data = new FormData(event.currentTarget)
    const mode = (event.submitter as HTMLButtonElement)?.value || 'save'
    const current = ++generation
    if (mode === 'check') setReport(null)
    setChecking(mode === 'check')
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
        ...(pages().length && { pages: pages() }),
        packageId: field('packageId'),
        version: field('version'),
        canonical: field('canonical'),
        title: field('title'),
        publisher: field('publisher'),
        description: field('description'),
        packages,
        terminology: included(),
      }
      resolvePackages(work(), fhirVersion, guide)
      if (original !== work()) throw Error('Workspace changed. Reopen the package dialog.')
      if (mode === 'save') {
        commit((w) => {
          w.guide = guide
        })
        show('')
        toast('Guide settings updated')
        return
      }
      const samples: Record<string, any[]> = {}
      const examples = chosen().map((i) => {
        const { url, index, resource } = choices[i]
        // Preserve the original numbering for validation errors without sending unselected data.
        samples[url] ??= Array.from({ length: original.samples[url].length }, () => ({}))
        samples[url][index] = resource
        return { url, index }
      })
      const result = await postJson('guide', {
        workspace: { ...agentWorkspace(), samples },
        guide,
        format: mode,
        examples,
      })
      if (current !== generation || original !== work())
        throw Error('The project or form changed. Run the check again.')
      if (mode === 'check' || (mode === 'tgz' && !report() && !result.verification.complete)) {
        edit(false)
        checkedGuide = guide
        // Do not keep the base64 payload or example bodies in the review.
        const { contentBase64, ...summary } = result
        setReport(summary)
        requestAnimationFrame(() => {
          form.querySelector<HTMLElement>('.guide-report')?.focus({ preventScroll: true })
          form.querySelector('.modalbody')?.scrollTo(0, 0)
        })
        return
      }
      if (
        mode === 'tgz' &&
        report() &&
        JSON.stringify(result.verification) !== JSON.stringify(report()!.verification)
      ) {
        invalidate()
        throw Error('The package or its checks changed. Check the package again before sharing.')
      }
      const bytes = Uint8Array.from(atob(result.contentBase64), (c) => c.charCodeAt(0))
      const link = document.createElement('a')
      link.href = URL.createObjectURL(
        new Blob([bytes], {
          type: mode === 'html' ? 'text/html' : mode === 'site' ? 'application/zip' : 'application/gzip',
        })
      )
      link.download = result.filename
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 30000)
      if (!changed()) show('')
      toast(
        result.filename +
          ' · ' +
          result.resources +
          ' resources' +
          ((result.verification ? !result.verification.complete : result.terminologyWarnings.length)
            ? ' · Review warnings with Check package'
            : '')
      )
    } catch (e) {
      setError((e as Error).message)
      requestAnimationFrame(() =>
        document.querySelector('.guide-modal [role=alert]')?.scrollIntoView({ block: 'nearest' })
      )
    } finally {
      setChecking(false)
      setBusy(false)
    }
  }
  return (
    <div class="overlay">
      <form
        ref={form}
        role="dialog"
        aria-modal="true"
        aria-label="Build IG package"
        class={editing() ? 'modal guide-modal editing-pages' : 'modal guide-modal'}
        novalidate
        onInput={invalidate}
        onSubmit={submit}
      >
        <div class="modalhead">
          <h2>
            Implementation Guide <small>FHIR {fhirVersion}</small>
          </h2>
          <button type="button" disabled={busy()} aria-label="Close" onClick={() => close()}>
            <I n="X" />
          </button>
        </div>
        <div class="ig-tabs">
          <button type="button" aria-pressed={!editing() ? 'true' : 'false'} onClick={() => edit(false)}>
            <I n="Box" />
            Package settings
          </button>
          <button type="button" aria-pressed={editing() ? 'true' : 'false'} onClick={() => edit(true)}>
            <I n="BookOpen" />
            Pages · {pages().length}
            {changed() ? ' *' : ''}
          </button>
        </div>
        <div class="modalbody scroll">
          <div class="ig-settings" hidden={editing()}>
            <Show when={report()} keyed>
              {(r) => (
                <GuideReport
                  report={r}
                  terms={original.terminology}
                  included={included()}
                  version={checkedGuide.version}
                  profiles={authored()}
                  openRule={(p, path, tab) => {
                    if (original !== work()) {
                      invalidate()
                      setError('The project changed. Reopen the package dialog.')
                      return
                    }
                    commit((w) => {
                      w.guide = checkedGuide
                    })
                    show('')
                    focusProfile(p, path)
                    if (tab) setView(tab)
                    toast('Guide settings saved · Example selections cleared')
                  }}
                  busy={busy()}
                  include={(url) => {
                    setIncluded((prev) => [...prev, url])
                    recheck()
                  }}
                  exclude={(url, index) => {
                    setChosen((prev) =>
                      prev.filter((n) => choices[n].url !== url || choices[n].index !== index)
                    )
                    recheck()
                  }}
                  dependencies={() => form.querySelector<HTMLTextAreaElement>('[name=packages]')?.focus()}
                />
              )}
            </Show>
            <div class="ig-columns">
              <section class="ig-metadata">
                <label>
                  Guide title
                  <input
                    name="title"
                    defaultValue={saved?.title ?? ''}
                    required
                    placeholder="Clinical Core"
                  />
                </label>
                <div class="ig-id">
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
                </div>
                <label>
                  Canonical base URL
                  <input type="url" name="canonical" required defaultValue={saved?.canonical ?? base} />
                </label>
                <p>Existing resource URLs stay unchanged.</p>
                <label>
                  Publisher
                  <input name="publisher" defaultValue={saved?.publisher ?? ''} />
                </label>
                <label>
                  Description
                  <textarea name="description" rows={2} defaultValue={saved?.description ?? ''} />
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
                <p>Enter one dependency per line. Use Browse packages to install it locally.</p>
                <Show when={pins.length}>
                  <p>From parent profiles · {pins.join(', ')}</p>
                </Show>
              </section>
              <section class="ig-contents">
                <strong>Definitions · {authored().length}</strong>
                <p>All local profiles and extensions include snapshots.</p>
                <details open={authored().length <= 4}>
                  <summary>Review definitions</summary>
                  <For each={authored()}>
                    {(p) => (
                      <div>
                        {p.name} · {p.type}
                      </div>
                    )}
                  </For>
                </details>
                <Show when={work().terminology.length}>
                  <strong>Terminology · {included().length} selected</strong>
                  <p>Include only terminology you can redistribute.</p>
                  <For each={work().terminology}>
                    {(t) => (
                      <label class="guide-term">
                        <input
                          type="checkbox"
                          name="terminology"
                          onChange={(e) => {
                            const selected = e.currentTarget.checked
                            setIncluded((prev) =>
                              selected ? [...prev, t.url] : prev.filter((url) => url !== t.url)
                            )
                          }}
                          checked={included().includes(t.url)}
                          value={t.url}
                        />
                        <span>
                          {t.resourceType} · {t.title || t.name || t.id}
                          <small>{t.url}</small>
                        </span>
                      </label>
                    )}
                  </For>
                </Show>
                <Show when={choices.length > 0}>
                  <section class="guide-examples">
                    <strong>Examples · {chosen().length} selected</strong>
                    <p>
                      Select synthetic examples only. This choice applies to this download and is never saved.
                    </p>
                    <For each={choices}>
                      {(entry, i) => (
                        <div class="guide-example">
                          <label class="guide-term">
                            <input
                              type="checkbox"
                              checked={chosen().includes(i())}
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
                <Show when={!choices.length}>
                  <strong>Examples · 0</strong>
                  <p>Save synthetic examples on a profile to include them here.</p>
                </Show>
              </section>
            </div>
          </div>
          <div hidden={!editing()}>
            <PageEditor
              resources={[...authored(), ...original.terminology.filter((t) => included().includes(t.url))]}
              pages={pages()}
              change={(next) => {
                invalidate()
                setPages(next)
              }}
            />
          </div>
          <Show when={error()}>
            <div class="errorline" role="alert">
              {error()}
            </div>
          </Show>
        </div>
        <div class="actions">
          <button type="button" disabled={busy()} onClick={() => close('Export')}>
            Back
          </button>
          <button type="submit" value="save" disabled={busy()}>
            Save settings
          </button>
          <button type="submit" value="check" class="ig-check" disabled={busy()}>
            <I n="ShieldCheck" />
            {checking() ? 'Checking…' : 'Check package'}
          </button>
          <button type="submit" value="html" disabled={busy()}>
            Download HTML
          </button>
          <button type="submit" value="site" disabled={busy()}>
            Download site
          </button>
          <button type="submit" value="tgz" class="primary" disabled={busy() || report()?.ok === false}>
            <I n="Download" />
            {busy() && !checking()
              ? 'Building…'
              : report()?.ok && !report()?.verification.complete
              ? 'Download draft .tgz'
              : 'Download .tgz'}
          </button>
        </div>
      </form>
    </div>
  )
}
