import { createMemo, createSignal, createEffect, For, Show, untrack } from 'solid-js'
import { fhirVersion, packageName, release } from './activeRelease'
import { I } from './icons'
import {
  all,
  work,
  core,
  sd,
  load,
  validateLoad,
  api,
  show,
  download,
  checkUrl,
  focusProfile,
  validate,
  toast,
} from './state'
import { ordered, entries, type SD } from './model'
import { reviewAgentEdit } from './agentReview'
import { addTerms, isTerm, resources, terms, validateTerms } from './authorTerms'
import type { FSHIssue } from './fsh'
import { type SourceFile, defaultCanonical, validateFiles } from './fshSource'
import './fshDialogs.css'

type Diagnostic = { file?: number; line?: number; message: string }
type Comparison = {
  warnings?: Diagnostic[]
  diagnostics?: Diagnostic[]
  notes?: string[]
  changes?: Difference[]
}
const mismatch = (r?: Comparison) =>
  !!(r?.warnings?.length || r?.diagnostics?.length || r?.notes?.length || r?.changes?.length)
function Compatibility(props: { value?: SD[]; set: (value?: SD[]) => void; busy: (value: boolean) => void }) {
  let input!: HTMLInputElement
  const [problem, fail] = createSignal('')
  const [loading, read] = createSignal(false)
  async function choose(files: File[]) {
    if (!files.length) return
    props.busy(true)
    read(true)
    fail('')
    try {
      if (files.length > 100 || files.reduce((sum, f) => sum + f.size, 0) > 16 * 1024 * 1024)
        throw Error('Choose up to 100 JSON files, at most 16 MB in total.')
      const definitions: SD[] = []
      for (const file of files) {
        let data
        try {
          data = JSON.parse(await file.text())
        } catch {
          throw Error(file.name + ' could not be read as JSON.')
        }
        const items =
          data?.resourceType === 'Bundle' && Array.isArray(data.entry)
            ? data.entry
                .map((e: any) => e?.resource)
                .filter((r: any) => r?.resourceType === 'StructureDefinition')
            : [data]
        if (
          !items.length ||
          items.some(
            (sd: any) => sd?.resourceType !== 'StructureDefinition' || !sd.url || !sd.differential?.element
          )
        )
          throw Error('Choose StructureDefinition JSON with a differential. Check ' + file.name + '.')
        definitions.push(...items)
      }
      if (definitions.length > 100) throw Error('Compare up to 100 definitions at a time.')
      props.set(definitions)
    } catch (e: any) {
      fail(e.message)
    } finally {
      props.busy(false)
      read(false)
    }
  }
  return (
    <div class="fsh-compat">
      <input
        hidden
        type="file"
        ref={input}
        accept=".json"
        multiple
        aria-label="SUSHI output JSON"
        onChange={(e) => {
          const picked = Array.from(e.currentTarget.files ?? [])
          e.currentTarget.value = ''
          void choose(picked)
        }}
      />
      <button type="button" class="link" disabled={loading()} onClick={() => input.click()}>
        <I n="FileCheck2" s={15} />{' '}
        {loading() ? 'Reading…' : props.value ? 'Change comparison' : 'Compare with SUSHI output'}
      </button>
      <Show
        when={props.value}
        fallback={
          <small>Optional · Choose the matching StructureDefinition JSON files from your guide.</small>
        }
      >
        <span>{count(props.value?.length ?? 0, 'definition')} · for comparison only</span>
        <button
          class="link"
          type="button"
          disabled={loading()}
          onClick={() => {
            fail('')
            props.set(undefined)
          }}
        >
          Remove comparison
        </button>
      </Show>
      <Show when={problem()}>
        <p class="pink" role="alert">
          {problem()}
        </p>
      </Show>
    </div>
  )
}
function Reference(props: { report?: Comparison; files: SourceFile[] }) {
  return (
    <Show when={props.report} keyed>
      {(r) => (
        <Show
          when={mismatch(r)}
          fallback={
            <div class="green">
              <I n="Check" s={14} /> The selected SUSHI output matches these rules.
            </div>
          }
        >
          <strong class="gold">Differences from SUSHI output</strong>
          <p>Compare the two versions below. Your project keeps the Niten definitions.</p>
          <Diagnostics items={r.diagnostics} files={props.files} />
          <Diagnostics items={r.warnings} files={props.files} warning />
          <For each={r.notes}>{(note) => <p class="gold">{note}</p>}</For>
          <For each={r.changes}>
            {(c) => (
              <details class="fsh-preview">
                <summary>
                  {c.id} · {fields[c.field] ?? c.field} ·{' '}
                  {c.layer === 'definition' ? 'Definition' : 'After inheritance'}
                </summary>
                <p>{c.url}</p>
                <div class="fsh-pair">
                  <div>
                    <small>In Niten</small>
                    <pre>{detail(c.before)}</pre>
                  </div>
                  <div>
                    <small>In SUSHI output</small>
                    <pre>{detail(c.after)}</pre>
                  </div>
                </div>
              </details>
            )}
          </For>
        </Show>
      )}
    </Show>
  )
}
type ImportResult = {
  compatibility?: Comparison
  profiles: SD[]
  warnings?: Diagnostic[]
  diagnostics?: Diagnostic[]
  needsCore?: boolean
}
const close = () => show('')
const count = (n: number, label: string) => n + ' ' + label + (n === 1 ? '' : 's')
function focusDialog(form: HTMLElement) {
  requestAnimationFrame(
    () => form.isConnected && form.querySelector<HTMLElement>('textarea,select,button.primary')?.focus()
  )
}
function trap(e: KeyboardEvent) {
  if (e.key !== 'Tab') return
  const items = [
    ...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>(
      'button:enabled, input:enabled, select:enabled, textarea, summary'
    ),
  ].filter((el) => el.getClientRects().length)
  if (document.activeElement === (e.shiftKey ? items[0] : items.at(-1))) {
    e.preventDefault()
    const next = e.shiftKey ? items.at(-1) : items[0]
    next?.focus()
  }
}
function Preparation(props: { retry: () => void; onBusy?: (busy: boolean) => void }) {
  const [busy, wait] = createSignal(false)
  const [error, fail] = createSignal('')
  let box!: HTMLDivElement
  async function prepare() {
    wait(true)
    props.onBusy?.(true)
    fail('')
    try {
      await api('fsh/prepare', { fhirVersion })
      if (box.isConnected) props.retry()
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Check your connection and available space, then try again.')
    } finally {
      wait(false)
      props.onBusy?.(false)
    }
  }
  return (
    <div
      class="fsh-notice"
      role="group"
      aria-labelledby="fsh-setup"
      tabindex={-1}
      ref={(el) => {
        box = el
        // The notice can appear below the fold after submitting a long input.
        requestAnimationFrame(() => {
          if (!el.isConnected) return
          el.focus({ preventScroll: true })
          el.scrollIntoView({ block: 'nearest' })
        })
      }}
    >
      <strong id="fsh-setup">FHIR {release} definitions needed to check FSH</strong>
      <p>
        Download the {fhirVersion} definitions from HL7 once. Maki can then check your FSH offline.
        Your files stay on this computer.
      </p>
      <div class="fsh-setup-actions">
        <button type="button" class="primary" disabled={busy()} onClick={prepare}>
          <I n="Download" s={15} />
          {busy() ? 'Getting definitions…' : 'Download and check'}
        </button>
        <button type="button" class="link" disabled={busy()} onClick={() => props.retry()}>
          Check again locally
        </button>
      </div>
      <Show when={error()}>
        <p role="alert" class="gold">Could not install the definitions. {error()}</p>
      </Show>
      <details>
        <summary>Working offline?</summary>
        <p>
          Ask your team for <code>{packageName}#{fhirVersion}</code>. Once it is installed in the standard
          FHIR package cache on this computer, choose <b>Check again locally</b>.
        </p>
      </details>
    </div>
  )
}
function Diagnostics(props: {
  items?: Diagnostic[]
  files: SourceFile[]
  jump?: (file: number, line: number) => void
  warning?: boolean
}) {
  return (
    <For each={props.items}>
      {(d) => {
        const at = d.file ?? 0
        const location = () =>
          [props.files[at]?.name, d.line ? 'Line ' + d.line : ''].filter(Boolean).join(' · ')
        const friendly = d.message.match(/^(?:Unknown path|No element found at path) (\S+)/)
        return (
          <div class={'fsh-diagnostic ' + (props.warning ? 'gold' : 'pink')}>
            <I n={props.warning ? 'TriangleAlert' : 'AlertCircle'} s={16} />
            <div>
              <Show when={d.line}>
                <Show when={props.jump} fallback={<b>{location()}</b>}>
                  <button type="button" class="link" onClick={() => props.jump?.(at, d.line!)}>
                    {location()} <I n="ArrowUpRight" s={13} />
                  </button>
                </Show>
              </Show>
              <div>
                {friendly
                  ? 'Check the spelling of “' +
                    friendly[1] +
                    '”. We could not find this element on the parent profile.'
                  : d.message}
              </div>
              <Show when={friendly}>
                <details>
                  <summary>Compiler message</summary>
                  {d.message}
                </details>
              </Show>
            </div>
          </div>
        )
      }}
    </For>
  )
}

export function ImportDialog() {
  const [reference, setReference] = createSignal<SD[]>()
  const [comparing, compare] = createSignal(false)
  const [files, setFiles] = createSignal<SourceFile[]>([{ name: 'profiles.fsh', text: '' }])
  const [index, select] = createSignal(0)
  const [base, setBase] = createSignal(untrack(work).guide?.canonical || defaultCanonical)
  const [proposal, setProposal] = createSignal<Awaited<ReturnType<typeof reviewAgentEdit>>>()
  const [preview, setPreview] = createSignal<ImportResult>()
  const [error, fail] = createSignal('')
  const [busy, wait] = createSignal(false)
  const [reading, read] = createSignal(false)
  const current = () => files()[index()] ?? files()[0]
  const json = () =>
    files().length === 1 && (/^\s*[\[{]/.test(current().text) || /\.json$/i.test(current().name))
  const ready = () => preview()?.profiles?.length
  let form!: HTMLFormElement, editor!: HTMLTextAreaElement, chooser!: HTMLInputElement
  let sequence = 0
  function reset() {
    sequence++
    wait(false)
    read(false)
    setPreview(undefined)
    fail('')
  }
  function edit(text: string) {
    reset()
    // A textarea normalizes CRLF. Keep a dropped file’s original convention.
    if (current().text.includes('\r\n')) text = text.replace(/\r?\n/g, '\r\n')
    setFiles(files().map((file, i) => (i === index() ? { ...file, text } : file)))
  }
  async function picked(list: File[]) {
    if (!list.length) return
    reset()
    const token = sequence
    read(true)
    try {
      const singleJSON = list.length === 1 && /\.json$/i.test(list[0].name)
      if (!singleJSON && list.some((f) => !f.name.toLowerCase().endsWith('.fsh')))
        throw Error('Choose FSH files together, or one JSON file separately.')
      if (
        list.length > 100 ||
        list.reduce((n, f) => n + f.size, 0) > (singleJSON ? 32 * 1024 * 1024 : 2000000)
      )
        throw Error('Choose fewer files or a smaller project.')
      const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
      const next = await Promise.all(
        list.map(async (f) => ({ name: f.name, text: decoder.decode(await f.arrayBuffer()) }))
      )
      if (!singleJSON) validateFiles(next)
      if (token !== sequence) return
      select(0)
      setFiles(next)
    } catch (e: any) {
      if (token === sequence)
        fail(e instanceof TypeError ? 'Save the file as UTF-8 and try again.' : e.message)
    } finally {
      if (token === sequence) read(false)
    }
  }
  function jump(file: number, line: number) {
    if (!files()[file]) return
    select(file)
    requestAnimationFrame(() => {
      if (!editor?.isConnected) return
      const lines = editor.value.split('\n')
      const start = lines.slice(0, line - 1).reduce((n, s) => n + s.length + 1, 0)
      editor.focus()
      editor.setSelectionRange(start, start + (lines[line - 1]?.length ?? 0))
      editor.scrollTop = Math.max(0, (line - 3) * parseFloat(getComputedStyle(editor).lineHeight))
    })
  }
  async function submit(event?: Event) {
    event?.preventDefault()
    if (busy() || reading() || comparing()) return
    const token = ++sequence
    const active = () => form.isConnected && token === sequence
    fail('')
    try {
      if (proposal()) {
        proposal()!.apply()
        close()
        validate()
        return
      }
      if (ready()) {
        const profiles = preview()!.profiles
        const original = { files: files(), canonical: base().trim(), urls: profiles.map((p) => p.url) }
        load(profiles, false, {}, [], undefined, undefined, [original])
        toast('Added ' + count(profiles.length, 'definition') + ' · Original FSH saved')
        return
      }
      if (json()) {
        let data
        try {
          data = JSON.parse(current().text.trim())
        } catch {
          throw Error('This JSON file is incomplete or unreadable. Check the file before importing.')
        }
        if (data.workspace && 'applied' in data) {
          wait(true)
          const result = await reviewAgentEdit(data)
          if (active()) setProposal(result)
        } else if (data.niten === 1) {
          if (!confirm('Replace this workspace with the imported project? You can undo this action.')) return
          load(
            data.profiles,
            true,
            data.samples || {},
            validateTerms(data.terminology ?? []),
            data.dependencies,
            data.guide,
            data.fshSources
          )
        } else {
          const items = resources(data)
          const definitions = items.filter((item) => !isTerm(item))
          const terminology = items.filter(isTerm)
          if (definitions.length) load(definitions, false, {}, validateTerms(terminology, terms()))
          else addTerms(terminology)
          close()
        }
        return
      }
      validateFiles(files())
      checkUrl(base().trim())
      wait(true)
      setPreview(undefined)
      const result: ImportResult = await api('fsh', {
        files: files(),
        canonical: base().trim(),
        fhirVersion,
        reference: reference(),
      })
      if (!active()) return
      if (result.profiles) {
        const duplicate = result.profiles.find((p) => all().some((q) => q.url === p.url || q.name === p.name))
        if (duplicate)
          throw Error(
            duplicate.name +
              ' already exists in this project. Use a different name and URL to keep both versions. Nothing was replaced.'
          )
        validateLoad(result.profiles)
      }
      setPreview(result)
      if (result.profiles)
        requestAnimationFrame(() => form.querySelector<HTMLButtonElement>('[type=submit]')?.focus())
    } catch (e: any) {
      if (active()) fail(e.message)
    } finally {
      if (active()) wait(false)
    }
  }
  return (
    <div
      class="overlay"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget && !busy()) close()
      }}
    >
      <form
        class="modal fsh-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Import"
        ref={(el) => {
          form = el
          focusDialog(el)
        }}
        onSubmit={submit}
        onKeyDown={trap}
      >
        <div class="modalhead">
          <I n="Upload" />
          <h2>{ready() ? 'Review import' : 'Import'}</h2>
          <span class="fsh-release">
            FHIR {release}
            {!json() ? ' · Maki' : ''}
          </span>
          <div class="spacer" />
          <button type="button" aria-label="Close" onClick={close}>
            <I n="X" />
          </button>
        </div>
        <div class="modalbody scroll">
          <Show when={proposal()} keyed>
            {(r) => (
              <>
                <div class="subheading">Review agent edit</div>
                <strong>
                  {r.name} · {r.id}
                </strong>
                <For each={r.diff}>
                  {(item) => (
                    <div class="block">
                      <b>{item.field}</b>
                      <div class="agent-value pink">− {JSON.stringify(item.from)}</div>
                      <div class="agent-value green">+ {JSON.stringify(item.to)}</div>
                    </div>
                  )}
                </For>
                <Show when={r.dropped.length}>
                  <p>Remove stale snapshots for {r.dropped.join(', ')}.</p>
                </Show>
                <p>Examples and terminology stay unchanged. Applying this edit runs validation.</p>
              </>
            )}
          </Show>
          <Show when={!proposal() && !ready()}>
            <div
              class="fsh-pick"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault()
                picked([...(e.dataTransfer?.files ?? [])])
              }}
            >
              <button class="border" type="button" onClick={() => chooser.click()}>
                <I n="FolderOpen" s={16} />
                Choose files
              </button>
              <input
                type="file"
                multiple
                hidden
                accept=".json,.fsh"
                ref={chooser}
                onChange={(e) => {
                  picked([...(e.currentTarget.files ?? [])])
                  e.currentTarget.value = ''
                }}
              />
              <div>
                Drop FSH files here or paste below.
                <p>
                  Include related profiles and shared rules together. You can also open one FHIR or workspace
                  JSON file.
                </p>
              </div>
            </div>
            <div class="fsh-editor">
              <div class="fsh-tabs scroll">
                <For each={files().map((f) => f.name)}>
                  {(name, i) => (
                    <button
                      type="button"
                      aria-pressed={i() === index() ? 'true' : 'false'}
                      onClick={() => select(i())}
                    >
                      <I n="FileText" s={14} />
                      {name}
                    </button>
                  )}
                </For>
              </div>
              <textarea
                rows={8}
                aria-label="File contents"
                ref={editor}
                spellcheck={false}
                value={current()?.text ?? ''}
                placeholder={'Profile: ClinicPatient\nParent: Patient\n* name 1..* MS'}
                onInput={(e) => edit(e.currentTarget.value)}
              />
            </div>
            <Show when={!json()}>
              <label>
                Base URL for new definitions
                <input
                  type="url"
                  value={base()}
                  onInput={(e) => {
                    reset()
                    setBase(e.currentTarget.value)
                  }}
                />
                <small>Use your guide’s canonical URL. Explicit URLs in FSH take precedence.</small>
              </label>
              <Compatibility
                busy={compare}
                value={reference()}
                set={(v) => {
                  reset()
                  setReference(v)
                }}
              />
            </Show>
            <Show when={preview()?.needsCore}>
              <Preparation retry={() => submit()} />
            </Show>
            <Show when={preview()?.diagnostics?.length}>
              <strong role="alert">Nothing imported. Check these details first.</strong>
              <Diagnostics items={preview()?.diagnostics} files={files()} jump={jump} />
            </Show>
          </Show>
          <Show when={ready()}>
            <strong>{count(ready()!, 'definition')} to add</strong>
            <div class="fsh-definitions">
              <For each={preview()?.profiles}>
                {(p) => (
                  <div>
                    <I n={p.type === 'Extension' ? 'Puzzle' : 'FileCheck2'} s={17} />
                    <div>
                      <b>{p.name}</b>
                      <small>{p.url}</small>
                    </div>
                    <span>
                      {p.type}
                      <small>{count(entries(p).length, 'element')}</small>
                    </span>
                  </div>
                )}
              </For>
            </div>
            <p>
              Niten keeps{' '}
              {files().length === 1 ? 'the original file' : 'all ' + files().length + ' original files'},
              including comments and shared rules. Your existing profiles and examples stay in place.
            </p>
            <Reference report={preview()?.compatibility} files={files()} />
          </Show>
          <Show when={preview()?.warnings?.length}>
            <strong class="gold">Review these warnings from Maki</strong>
            <Diagnostics
              items={preview()?.warnings}
              files={files()}
              warning
              jump={(file, line) => {
                reset()
                jump(file, line)
              }}
            />
          </Show>
          <Show when={error()}>
            <div role="alert" class="errorline">
              {error()}
            </div>
          </Show>
        </div>
        <div class="actions">
          <Show when={ready()}>
            <button type="button" onClick={reset}>
              <I n="ArrowLeft" s={15} />
              Edit input
            </button>
          </Show>
          <div class="spacer" />
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button
            type="submit"
            class="primary"
            disabled={comparing() || reading() || busy() || !!preview()?.needsCore}
          >
            {reading()
              ? 'Reading…'
              : busy()
              ? 'Checking…'
              : proposal()
              ? 'Apply edit'
              : ready()
              ? 'Add to project'
              : json()
              ? 'Import'
              : 'Review import'}
          </button>
        </div>
      </form>
    </div>
  )
}

type Difference = {
  url: string
  id: string
  field: string
  before?: unknown
  after?: unknown
  layer: 'definition' | 'effective'
}
type Check = {
  compatibility?: Comparison
  issues?: FSHIssue[]
  combined?: boolean
  files: SourceFile[]
  mode: 'updated' | 'original' | 'generated'
  warnings?: Diagnostic[]
  diagnostics?: Diagnostic[]
  needsCore?: boolean
  changes?: Difference[]
  notes?: string[]
}
async function saveFiles(files: SourceFile[], name: string) {
  if (files.length === 1) return download(files[0].name, files[0].text)
  const result = await api('fsh/archive', { files })
  const archive = Uint8Array.from(atob(result.contentBase64), (c) => c.charCodeAt(0))
  download(name + '.zip', new Blob([archive.buffer], { type: 'application/zip' }))
}
function detail(value: unknown) {
  if (value === undefined) return 'Not set'
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
}
const fields: Record<string, string> = {
  min: 'Minimum',
  max: 'Maximum',
  type: 'Allowed types',
  mustSupport: 'Must Support',
  element: 'Element',
  binding: 'Value set binding',
  constraint: 'Invariant',
  sliceOrder: 'Slice order',
  definition: 'Definition',
  short: 'Short description',
  text: 'Narrative',
}
export function ExportFsh(props: { initial: string }) {
  const workspace = untrack(work)
  const [reference, setReference] = createSignal<SD[]>()
  const [comparing, compare] = createSignal(false)
  const [preparing, setPreparing] = createSignal(false)
  const copy = props.initial === 'Copy FSH'
  const selected = untrack(sd)
  const group = workspace.fshSources?.find((s) => s.urls.includes(selected.url))
  const [scope, setScope] = createSignal(
    props.initial === 'Project FSH'
      ? 'all'
      : props.initial === 'Copy FSH'
      ? 'profile'
      : group && group.urls.length > 1
      ? 'group'
      : 'profile'
  )
  const [report, setReport] = createSignal<Check>()
  const [error, fail] = createSignal('')
  const [accepted, accept] = createSignal(false)
  const [retry, refresh] = createSignal(0)
  const [file, select] = createSignal(0)
  const local: SD[] = workspace.profiles
    .filter((p) => !workspace.dependencies?.[p.url])
    .map((p) => ordered(p, workspace.profiles, core))
  const sources = workspace.fshSources ?? []
  const target = createMemo(() => {
    const profiles = local.filter(
      (p) => scope() === 'all' || (scope() === 'group' ? group?.urls.includes(p.url) : p.url === selected.url)
    )
    const imported = sources.filter((s) => s.urls.every((url) => profiles.some((p) => p.url === url)))
    const covered = new Set(imported.flatMap((s) => s.urls))
    const other = profiles.filter((p) => !covered.has(p.url))
    const originalFiles = imported.flatMap((s) => s.files)
    // Preserve whole source groups when other profiles were created locally.
    // A combined candidate must still pass a complete compile and comparison.
    const combined = !copy && !workspace.dependencies && other.length > 0
    const original =
      imported.length &&
      (!copy || originalFiles.length === 1) &&
      (other.length === 0 || combined) &&
      imported.every((s) => s.canonical === imported[0].canonical)
        ? { files: originalFiles, canonical: imported[0].canonical, additional: combined ? other : undefined }
        : undefined
    const pins = workspace.dependencies
    const context =
      scope() === 'profile'
        ? workspace.profiles.map((p) => (p.url === selected.url ? profiles[0] : p))
        : [...profiles, ...workspace.profiles.filter((p) => pins?.[p.url])]
    return {
      profiles,
      original,
      context,
      dependencies: pins,
      url: scope() === 'profile' ? selected.url : undefined,
    }
  })
  createEffect(
    () => ({ target: target(), retry: retry(), reference: reference() }),
    ({ target: t, reference }) => {
      let stale = false
      setReport(undefined)
      fail('')
      accept(false)
      select(0)
      const timer = setTimeout(async () => {
        try {
          const result = await api('fsh/export', {
            ...t,
            canonical: workspace.guide?.canonical || defaultCanonical,
            fhirVersion,
            reference,
          })
          if (!stale) setReport(result)
        } catch (e: any) {
          if (!stale) fail(e.message)
        }
      }, 80)
      return () => {
        stale = true
        clearTimeout(timer)
      }
    }
  )

  const issues = () => report()?.issues ?? []
  const files = () => report()?.files ?? []
  const archive = () => files().length > 1
  const checking = () => !report() && !error()
  const changed = () => report()?.changes ?? []
  const problems = () => !!(issues().length || changed().length || report()?.diagnostics?.length)
  const regenerated = () => report()?.mode === 'generated' && matching().length > 0
  const uncertain = () =>
    regenerated() ||
    mismatch(report()?.compatibility) ||
    !!(report()?.notes?.length || report()?.warnings?.length || error() || report()?.needsCore)
  const draft = () => problems() || uncertain()
  const action = () => (copy ? 'Copy FSH' : archive() ? 'Download ZIP' : 'Download FSH')
  const name = (url: string) => target().profiles.find((p) => p.url === url)?.name
  function jump(url: string, id: string) {
    const p = workspace.profiles.find((p) => p.url === url)
    if (!p || work() !== workspace) return
    focusProfile(p, id)
    close()
  }
  async function save() {
    if (!files().length || comparing() || checking() || preparing() || (draft() && !accepted())) return
    if (work() !== workspace) {
      fail('The profile changed. Close this window and check the new version.')
      return
    }
    if (copy) {
      try {
        await navigator.clipboard.writeText(files()[0].text)
        toast('Copied FSH')
      } catch {
        toast('Clipboard unavailable. Select the text in Preview instead.')
        return
      }
    } else {
      try {
        await saveFiles(files(), 'definitions')
      } catch (e: any) {
        toast(e.message)
        return
      }
    }
    close()
  }
  const matching = () => sources.filter((s) => target().profiles.some((p) => s.urls.includes(p.url)))
  return (
    <div
      class="overlay"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <section
        class="modal fsh-dialog fsh-export"
        role="dialog"
        aria-modal="true"
        aria-label="Export FSH"
        ref={focusDialog}
        onKeyDown={trap}
      >
        <div class="modalhead">
          <I n="FileCheck2" />
          <h2>{copy ? 'Copy FSH' : 'Export FSH'}</h2>
          <span class="fsh-release">FHIR {release} · Maki</span>
          <div class="spacer" />
          <button aria-label="Close" onClick={close}>
            <I n="X" />
          </button>
        </div>
        <div class="modalbody scroll">
          <label>
            Include
            <select value={scope()} onChange={(e) => setScope(e.currentTarget.value)}>
              <option value="profile">Current profile · {selected.name}</option>
              <Show when={group && group.urls.length > 1}>
                <option value="group">
                  Imported together · {count(group?.urls.length ?? 0, 'definition')}
                </option>
              </Show>
              <option value="all">All profiles and extensions · {local.length}</option>
            </select>
          </label>
          <Compatibility busy={compare} value={reference()} set={setReference} />
          <Show when={!report()?.needsCore}>
            <div
              class={'fsh-overview ' + (checking() ? 'pending' : draft() ? 'attention' : 'matched')}
              role="status"
            >
              <I n={checking() ? 'FileCheck2' : draft() ? 'TriangleAlert' : 'CheckCircle2'} s={21} />
              <div>
                <strong>
                  {checking()
                    ? 'Checking your rules with Maki…'
                    : problems()
                    ? 'Some rules may change'
                    : uncertain()
                    ? 'Review before sharing'
                    : 'All checked rules match'}
                </strong>
                <p>
                  {checking()
                    ? 'Comparing the definitions and inherited rules after reopening the FSH.'
                    : problems()
                    ? 'Keep a workspace backup. A rule shown only in a comment has no effect when compiled.'
                    : regenerated()
                    ? 'Your edits need a new file. Keep the originals below for comments, aliases and shared rules.'
                    : uncertain()
                    ? 'Check the details below. The full result could not be confirmed without warnings.'
                    : report()?.mode === 'original'
                    ? report()?.combined
                      ? 'Original files are unchanged. New definitions are in niten-profiles.fsh.'
                      : 'The original files still match. Formatting, comments and shared rules are preserved.'
                    : report()?.mode === 'updated'
                    ? 'Your changes fit the original files. Comments and shared rules are preserved.'
                    : 'Maki recreated the definitions and Niten found no differences in the inherited rules.'}
                </p>
              </div>
            </div>
          </Show>
          <Show when={report()?.needsCore}>
            <Preparation onBusy={setPreparing} retry={() => refresh((n) => n + 1)} />
          </Show>
          <Show when={error()}>
            <div role="alert" class="errorline">
              {error()}{' '}
              <button class="link" onClick={() => refresh((n) => n + 1)}>
                Retry
              </button>
            </div>
          </Show>
          <Show when={issues().length}>
            <strong>These fields will appear only as comments</strong>
            <For each={issues()}>
              {(issue) => (
                <div class="fsh-change">
                  <button class="link" onClick={() => jump(issue.url, issue.id)}>
                    {name(issue.url)} · {issue.id} <I n="ArrowUpRight" s={14} />
                  </button>
                  <b>{fields[issue.field] ?? issue.field}</b>
                  <pre>{detail(issue.value)}</pre>
                </div>
              )}
            </For>
          </Show>
          <For each={['definition', 'effective']}>
            {(layer) => (
              <Show when={changed().some((c) => c.layer === layer)}>
                <strong>
                  {layer === 'definition' ? 'Changes to your definitions' : 'Changes after inheritance'}
                </strong>
                <For each={changed().filter((c) => c.layer === layer)}>
                  {(c) => (
                    <div class="fsh-change">
                      <button class="link" onClick={() => jump(c.url, c.id)}>
                        {name(c.url)} · {c.id}
                        <I n="ArrowUpRight" s={14} />
                      </button>
                      <b>{fields[c.field] ?? c.field}</b>
                      <div class="fsh-pair">
                        <div>
                          <small>In Niten</small>
                          <pre>{detail(c.before)}</pre>
                        </div>
                        <div>
                          <small>After Maki</small>
                          <pre>{detail(c.after)}</pre>
                        </div>
                      </div>
                    </div>
                  )}
                </For>
              </Show>
            )}
          </For>
          <Show when={report()?.diagnostics?.length}>
            <strong>Could not reopen this FSH</strong>
            <Show when={scope() !== 'all' && local.length > 1}>
              <button class="border" onClick={() => setScope('all')}>
                Check with all local definitions
              </button>
            </Show>
          </Show>
          <Diagnostics items={report()?.diagnostics} files={files()} />
          <Diagnostics items={report()?.warnings} files={files()} warning />
          <For each={report()?.notes}>{(note) => <p class="gold">{note}</p>}</For>
          <Reference report={report()?.compatibility} files={files()} />
          <Show when={!checking()}>
            <Show
              when={report()?.mode === 'generated' && matching().length && (!regenerated() || problems())}
            >
              <p class="gold">
                This is regenerated FSH. Comments, aliases, RuleSets and formatting may differ. Keep the
                originals below.
              </p>
            </Show>
            <details class="fsh-preview" hidden={!files().length}>
              <summary>
                Preview · {count(files().length, 'file')} · {count(target().profiles.length, 'definition')}
              </summary>
              <Show when={archive()}>
                <select
                  aria-label="Preview file"
                  value={String(file())}
                  onChange={(e) => select(Number(e.currentTarget.value))}
                >
                  <For each={files()}>{(f, i) => <option value={String(i())}>{f.name}</option>}</For>
                </select>
              </Show>
              <pre class="scroll">{files()[file()]?.text}</pre>
            </details>
          </Show>
          <div class="fsh-keep">
            <strong>Keep a complete copy</strong>
            <p>
              FSH covers profiles and extensions. A backup also keeps your examples, terminology, guide and
              original files.
            </p>
            <button class="link" onClick={() => download('niten-backup.json', { niten: 1, ...workspace })}>
              <I n="Download" s={15} />
              Save workspace backup
            </button>
            <For each={matching()}>
              {(s) => (
                <button
                  class="link"
                  onClick={() => saveFiles(s.files, 'originals').catch((e) => toast(e.message))}
                >
                  <I n="Download" s={15} />
                  Original · {s.files[0].name}
                  {s.files.length > 1 ? ' + ' + (s.files.length - 1) : ''} (before edits)
                </button>
              )}
            </For>
          </div>
        </div>
        <div class="actions">
          <Show when={files().length && draft() && !checking() ? true : false}>
            <label class="fsh-accept">
              <input type="checkbox" checked={accepted()} onChange={(e) => accept(e.currentTarget.checked)} />
              {report()?.needsCore ? 'Use this draft without checking the FSH' : 'Use this draft despite the issues'}
            </label>
          </Show>
          <div class="spacer" />
          <button onClick={close}>Cancel</button>
          <button
            class="primary"
            disabled={
              !files().length ||
              comparing() ||
              checking() ||
              preparing() ||
              (draft() && !accepted()) ||
              (copy && archive())
            }
            onClick={save}
          >
            <I n={copy ? 'Copy' : 'Download'} s={15} />
            {action()}
          </button>
        </div>
      </section>
    </div>
  )
}
