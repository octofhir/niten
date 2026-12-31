import { postJson } from '../../../shared/api/index.ts'
import { createMemo, createSignal, createEffect, For, Show, untrack } from 'solid-js'
import { fhirVersion, release, work, sd, core, toast, focusProfile } from '../../../entities/workspace/index.ts'
import { I } from '../../../shared/ui/index.ts'
import { download } from '../../../shared/lib/index.ts'
import { ordered } from '../../../entities/profile/index.ts'
import { type SD } from '../../../shared/fhir/index.ts'
import { type FSHIssue, type SourceFile, defaultCanonical } from '../../../entities/fsh/index.ts'
import { type Difference, detail, fields, type Diagnostic, type Comparison, mismatch } from '../model/comparison.ts'
import { Compatibility, Reference, Preparation, Diagnostics } from './Compatibility.tsx'
import { close, count, focusDialog, trap } from '../lib/dialog.ts'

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
  const result = await postJson('fsh/archive', { files })
  const archive = Uint8Array.from(atob(result.contentBase64), (c) => c.charCodeAt(0))
  download(name + '.zip', new Blob([archive.buffer], { type: 'application/zip' }))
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
          const result = await postJson('fsh/export', {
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
