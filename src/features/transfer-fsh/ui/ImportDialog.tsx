import { postJson } from '../../../shared/api/index.ts'
import { createSignal, For, Show, untrack } from 'solid-js'
import {
  fhirVersion,
  release,
  all,
  work,
  load,
  validateLoad,
  toast,
  checkUrl,
  validate,
  reviewAgentEdit,
  addTerms,
  isTerm,
  resources,
  terms,
  validateTerms,
} from '../../../entities/workspace/index.ts'
import { I } from '../../../shared/ui/index.ts'
import { entries } from '../../../entities/profile/index.ts'
import { type SD } from '../../../shared/fhir/index.ts'
import { type SourceFile, defaultCanonical, validateFiles } from '../../../entities/fsh/index.ts'
import { type Diagnostic, type Comparison } from '../model/comparison.ts'
import { Compatibility, Reference, Preparation, Diagnostics } from './Compatibility.tsx'
import { close, count, focusDialog, trap } from '../lib/dialog.ts'

type ImportResult = {
  compatibility?: Comparison
  profiles: SD[]
  warnings?: Diagnostic[]
  diagnostics?: Diagnostic[]
  needsCore?: boolean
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
      const result: ImportResult = await postJson('fsh', {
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
