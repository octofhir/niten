import { postJson } from '../../../shared/api/index.ts'
import { createSignal, For, Show } from 'solid-js'
import {
  folder,
  folderRequest,
  project,
  setFolder,
  startup,
  type Folder,
  key,
  sd,
  work,
  show,
  toast,
  syncFolder,
  draftRevision,
  status,
  fhirVersion,
  release,
} from '../../../entities/workspace/index.ts'
import { releases, type Release } from '../../../shared/fhir/index.ts'
import { I } from '../../../shared/ui/index.ts'

import './folder.css'

type Change = { id: string; line: number; before: string; after: string }
type Plan = { ticket: string; file: string; changes: Change[]; profile: string }
const inSync = () => ['ready', 'saved'].includes(status())
const stale = () => work().folderFingerprint !== folder()?.fingerprint
function locationIn(f: Folder) {
  const profile = f.profiles?.find((p) => p.url === sd().url)
  if (!profile) return
  const path = key().slice(profile.type.length + 1)
  const defs = f.files.flatMap((file, index) => file.definitions.map((d) => ({ d, index })))
  const owner = defs.find(({ d }) => d.name === profile.name && ['Profile', 'Extension'].includes(d.kind))
  if (!owner) return
  const matches = defs.flatMap(({ d, index }) => {
    if (d !== owner.d && !(d.kind === 'RuleSet' && owner.d.inserts?.some((i) => i.path === d.name))) return []
    return (d.rules ?? [])
      .filter((r) => r.path === path)
      .map(({ line }) => ({
        index,
        line,
        shared: d.kind === 'RuleSet',
      }))
  })
  const at = matches.length === 1 ? matches[0] : { index: owner.index, line: owner.d.line, shared: false }
  return {
    ...at,
    label: (at.shared ? 'Shared RuleSet · ' : '') + f.files[at.index].path + ' · Line ' + at.line,
  }
}
function leave() {
  if (!inSync()) return show('Version history')
  location.assign('/?release=' + release)
}
export function FolderBar() {
  return (
    <div class="folder-bar">
      <button class="folder-path" onClick={() => show('Guide folder')} title="Guide folder">
        <I n="FolderOpen" />
        Guide folder
      </button>
      <button class="folder-path source-path" onClick={() => show('View source')} title="View original FSH">
        <I n="FileCode2" s={14} />
        <span>{locationIn(folder()!)?.label || 'No linked FSH'}</span>
      </button>
      <span class={stale() ? 'gold' : ''}>
        {stale() ? 'Folder and draft differ' : 'Edits stay in your draft'}
      </span>
      <div class="spacer" />
      <Show when={folder()?.undoFile && !stale()}>
        <button title="Undo file save" aria-label="Undo file save" onClick={() => show('Undo file save')}>
          <I n="Undo2" s={14} />
          <span>Undo file save</span>
        </button>
      </Show>
      <Show
        when={folder()?.writable && !stale()}
        fallback={
          <button class="border" onClick={() => show('Guide folder')}>
            View folder
          </button>
        }
      >
        <button class="border violet" onClick={() => show('Review changes')}>
          <I n="FileDiff" s={15} />
          Review changes
        </button>
      </Show>
      <button title="Close folder" aria-label="Close folder" onClick={leave}>
        <I n="X" s={15} />
      </button>
    </div>
  )
}

function Inventory(props: { info: Folder; reveal: boolean }) {
  const f = props.info
  const [selected, select] = createSignal<{ index: number; line: number }>()
  const [tab, setTab] = createSignal(0)
  function reveal(index: number, line = 1) {
    setTab(0)
    select({ index, line })
    requestAnimationFrame(() =>
      document.querySelector('.folder-source mark')?.scrollIntoView({ block: 'center' })
    )
  }
  if (props.reveal) {
    const at = locationIn(f)
    if (at) queueMicrotask(() => reveal(at.index, at.line))
  }
  const groups = ['FSH', 'Resources', 'Pages', 'Dependencies']
  const counts = [f.files.length, f.resources.length, f.pages.length, f.dependencies.length]
  return (
    <>
      <div class="folder-title">
        <I n="FolderOpen" s={25} />
        <div>
          <strong>{f.title}</strong>
          <small>{f.canonical}</small>
        </div>
        <div class="spacer" />
        <b>FHIR {releases[f.fhirVersion as Release] || f.fhirVersion}</b>
      </div>
      <div class="folder-meta">
        <span>{f.location}</span>
        <span>{[f.config, f.packageId, f.version].filter(Boolean).join(' · ')}</span>
      </div>
      <For each={f.notes}>{(note) => <div class="gold">{note}</div>}</For>
      <For each={[...(f.diagnostics || []), ...(f.warnings || [])]}>
        {(issue) => (
          <div class="folder-note gold">
            <I n="TriangleAlert" />
            <div>
              <Show when={issue.line && f.files[issue.file ?? 0]}>
                <button class="link" onClick={() => reveal(issue.file ?? 0, issue.line)}>
                  {f.files[issue.file ?? 0]?.path} · Line {issue.line}
                </button>
              </Show>
              <div>{issue.message}</div>
            </div>
          </div>
        )}
      </For>
      <div class="folder-list">
        <div class="folder-tabs">
          <For each={groups}>
            {(name, i) => (
              <button aria-pressed={tab() === i() ? 'true' : 'false'} onClick={() => setTab(i())}>
                {name} <span>{counts[i()]}</span>
              </button>
            )}
          </For>
        </div>
        <Show when={!counts[tab()]}>
          <p>No {groups[tab()].toLowerCase()} found in this guide.</p>
        </Show>
        <Show when={tab() === 0}>
          <Show
            when={selected()}
            keyed
            fallback={
              <For each={f.files}>
                {(file, i) => (
                  <div class="folder-entry">
                    <button onClick={() => reveal(i())}>
                      <I n="FileCode2" />
                      {file.path}
                    </button>
                    <For each={file.definitions}>
                      {(d) => (
                        <button class="folder-definition" onClick={() => reveal(i(), d.line)}>
                          <span>{d.kind}</span>
                          {d.name}
                          <small>Line {d.line}</small>
                        </button>
                      )}
                    </For>
                  </div>
                )}
              </For>
            }
          >
            {(at) => (
              <div class="folder-entry">
                <button onClick={() => select(undefined)}>
                  <I n="ArrowLeft" />
                  {f.files[at.index].path}
                </button>
                <pre class="folder-source">
                  <For each={f.files[at.index].text.split(/\r?\n/)}>
                    {(row, i) => (
                      <Show
                        when={i() + 1 === at.line}
                        fallback={
                          <div>
                            {i() + 1} {row}
                          </div>
                        }
                      >
                        <mark>
                          {i() + 1} {row}
                        </mark>
                      </Show>
                    )}
                  </For>
                </pre>
              </div>
            )}
          </Show>
        </Show>
        <Show when={tab() === 1}>
          <For each={f.resources}>
            {(r) => (
              <div class="folder-entry">
                <I n="FileJson2" /> {r.example ? 'Example · ' : ''}
                {r.resourceType}/{r.id}
                <small>{r.path}</small>
              </div>
            )}
          </For>
        </Show>
        <Show when={tab() === 2}>
          <For each={f.pages}>
            {(page) => (
              <div class="folder-entry">
                <I n="BookOpen" /> {page.title || 'Page'}
                <small>{page.path}</small>
              </div>
            )}
          </For>
        </Show>
        <Show when={tab() === 3}>
          <For each={f.dependencies}>
            {(dep) => (
              <div class="folder-entry">
                <I n="Package" /> {dep.name} · {dep.version}
              </div>
            )}
          </For>
        </Show>
      </div>
      <Show when={!f.writable}>
        <div class="gold">Folder saves are unavailable on this system. Use Export for your edits.</div>
      </Show>
      <Show when={f.profiles?.length}>
        <div class="folder-note">
          <I n="ShieldCheck" />
          <div>
            <b>
              {f.profiles?.length} {f.profiles?.length === 1 ? 'definition' : 'definitions'} checked by Maki
            </b>
            <p>
              Edit profiles and extensions in a separate draft. Only reviewed FSH lines can be saved to this
              folder. Other files are listed for reference.
            </p>
          </div>
        </div>
      </Show>
      <Show when={!f.profiles?.length && !f.needsCore}>
        <p>This guide is open for reading only. Check the source files before opening a draft.</p>
      </Show>
    </>
  )
}

function describe(change: Change) {
  const parts = (rule: string) => rule.split('//')[0].trim().split(/\s+/).slice(2)
  const before = parts(change.before),
    after = parts(change.after)
  const flags =
    before.includes('MS') === after.includes('MS')
      ? ''
      : after.includes('MS')
      ? 'Add Must Support'
      : 'Remove Must Support'
  const bounds = (words: string[]) => words.find((w) => w.includes('..'))
  const card = bounds(before) === bounds(after) ? '' : 'Cardinality ' + (bounds(after) || 'inherited')
  return [card, flags].filter(Boolean).join(' · ')
}

function Review(props: { plan: Plan }) {
  return (
    <>
      <div class="folder-title">
        <I n="FileDiff" s={24} />
        <div>
          <strong>{props.plan.profile}</strong>
          <small>{props.plan.file}</small>
        </div>
      </div>
      <For each={props.plan.changes}>
        {(change) => (
          <div class="folder-diff">
            <b>
              {change.id}
              <small>
                {describe(change)} · Line {change.line}
              </small>
            </b>
            <Show when={change.before}>
              <pre class="old">
                <span>Before</span>
                {change.before}
              </pre>
            </Show>
            <pre class="new">
              <span>{change.before ? 'After' : 'Add'}</span>
              {change.after}
            </pre>
          </div>
        )}
      </For>
      <div class="folder-note">
        <I n="ShieldCheck" />
        <div>
          <b>Maki checked the updated profiles</b>
          <p>
            Only the lines shown above will change. Other profiles stay in your draft. You can undo the last
            file save while the folder remains unchanged in this session.
          </p>
        </div>
      </div>
    </>
  )
}

export function FolderDialog(props: { mode: string }) {
  let modal!: HTMLElement
  const [info, update] = createSignal<Folder>()
  const [plan, setPlan] = createSignal<Plan>()
  const [busy, wait] = createSignal('')
  const [error, fail] = createSignal('')
  const [confirm, ask] = createSignal(false)
  const review = props.mode === 'Review changes'
  const undo = props.mode === 'Undo file save'
  const here = () => !!project && info()?.project === project
  const changed = () => here() && info()?.fingerprint !== work().folderFingerprint
  function close() {
    if (!busy()) show('')
  }
  async function run(message: string, task: () => Promise<void>) {
    if (busy()) return
    wait(message)
    fail('')
    try {
      await task()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait('')
    }
  }
  function read(action: 'start' | 'choose' | 'read' | 'prepare') {
    void run(
      action === 'choose'
        ? 'Choose a folder on your computer…'
        : action === 'prepare'
        ? 'Downloading the FHIR definitions…'
        : 'Checking the guide with Maki…',
      async () => {
        const prev = info()
        if (action === 'prepare') await postJson('fsh/prepare', { fhirVersion: prev!.fhirVersion })
        const next = await folderRequest<Folder & { cancelled?: boolean }>(
          action === 'prepare' ? 'read' : action,
          { project: prev?.project || project }
        )
        if (next.cancelled) return
        update(next)
        ask(false)
        if (next.project === project && next.fhirVersion === fhirVersion) setFolder(next)
      }
    )
  }
  function preview() {
    setPlan(undefined)
    void run('Checking the original and edited rules with Maki…', async () => {
      const revision = await draftRevision()
      setPlan(
        await folderRequest<Plan>('preview', {
          revision,
          fingerprint: work().folderFingerprint,
          url: sd().url,
        })
      )
    })
  }
  function save() {
    void run('Checking the folder and saving…', async () => {
      const request = undo ? { fingerprint: folder()!.fingerprint } : { ticket: plan()!.ticket }
      setPlan(undefined)
      const next = await folderRequest(undo ? 'undo' : 'apply', request)
      syncFolder(next)
      toast(undo ? 'Original FSH restored. Your edits are still in the draft.' : 'FSH saved to the folder.')
    })
  }
  function enter(f: Folder) {
    if (!inSync()) return show('Version history')
    if (!here() || f.fhirVersion !== fhirVersion)
      return location.assign('/?ig=' + f.project + '&release=' + releases[f.fhirVersion as Release])
    if (!confirm()) return ask(true)
    try {
      syncFolder(f, true)
      toast('Draft reloaded from the guide folder.')
    } catch (e) {
      fail((e as Error).message)
    }
  }
  queueMicrotask(() => {
    if (!modal?.isConnected) return
    modal.focus()
    if (review) preview()
    else if (['Guide folder', 'View source'].includes(props.mode)) read('read')
    else if (startup && new URL(location.href).searchParams.has('open')) {
      const url = new URL(location.href)
      const fromCommand = url.searchParams.get('open') === 'ig'
      url.searchParams.delete('open')
      history.replaceState(null, '', url)
      if (fromCommand) read('start')
    }
  })
  function trap(e: KeyboardEvent) {
    if (e.key !== 'Tab') return
    const buttons = [...modal.querySelectorAll<HTMLButtonElement>('button:enabled')]
    const first = buttons.at(0),
      last = buttons.at(-1)
    if (
      !first ||
      document.activeElement === modal ||
      document.activeElement === (e.shiftKey ? first : last)
    ) {
      e.preventDefault()
      ;(e.shiftKey ? last : first)?.focus()
    }
  }
  return (
    <div class="overlay">
      <section
        ref={modal}
        role="dialog"
        aria-modal="true"
        tabindex={-1}
        aria-label={props.mode}
        class="modal folder-modal"
        onKeyDown={trap}
      >
        <div class="modalhead">
          <strong>{props.mode}</strong>
          <button aria-label="Close" disabled={!!busy()} onClick={close}>
            <I n="X" />
          </button>
        </div>
        <div class="modalbody" aria-live="polite">
          <Show when={!info() && !review && !undo && !busy()}>
            <div class="folder-title">
              <I n="FolderOpen" s={26} />
              <div>
                <strong>Open an implementation guide</strong>
                <small>Choose the folder containing sushi-config.yaml or sushi-config.yml.</small>
              </div>
            </div>
            <p>
              See the profiles, resources and pages first. Opening a folder leaves your files and current
              workspace unchanged.
            </p>
          </Show>
          <Show when={info()} keyed>
            {(f) => <Inventory info={f} reveal={props.mode === 'View source'} />}
          </Show>
          <Show when={info()?.needsCore}>
            <p>
              Maki needs the FHIR {info()?.fhirVersion} definitions to check these profiles. Only the core
              package is downloaded.
            </p>
          </Show>
          <Show when={plan()} keyed>
            {(p) => <Review plan={p} />}
          </Show>
          <Show when={undo}>
            <strong>{folder()?.undoFile}</strong>
            <p>
              Restore the file as it was before the last save. Your draft keeps your edits. This also restores
              the original comments and spacing.
            </p>
          </Show>
          <Show when={changed()}>
            <div class="gold">The folder differs from this draft. Review the files before reloading.</div>
          </Show>
          <Show when={confirm()}>
            <div class="folder-note gold">
              Replace this entire draft, including local examples, with the profiles from disk? Your previous
              saved draft remains in version history.
            </div>
          </Show>
          <Show when={error()}>
            <div role="alert" class="errorline">
              {error()}
            </div>
          </Show>
          <Show when={review && error()}>
            <p>
              Folder saves support direct cardinality and Must Support edits. Export a copy to keep other
              changes.
            </p>
          </Show>
          <Show when={busy()}>
            <div role="status" class="folder-note">
              <I n="RotateCcw" />
              {busy()}
            </div>
          </Show>
        </div>
        <div class="actions">
          <Show when={!review && !undo}>
            <button class={info() ? 'border' : 'primary'} onClick={() => read('choose')} disabled={!!busy()}>
              <I n="FolderOpen" />
              {info() ? 'Choose another' : 'Choose folder'}
            </button>
            <div class="spacer" />
            <Show when={info()?.needsCore}>
              <button disabled={!!busy()} class="primary" onClick={() => read('prepare')}>
                Download and check
              </button>
            </Show>
            <Show when={info()?.profiles?.length}>
              <button
                disabled={!!busy() || status() === 'saving'}
                class={here() && !confirm() ? 'border' : 'primary'}
                onClick={() => enter(info()!)}
              >
                {!here() || info()?.fhirVersion !== fhirVersion
                  ? 'Open profiles'
                  : confirm()
                  ? 'Replace draft'
                  : 'Reload from folder'}
              </button>
            </Show>
          </Show>
          <Show when={review || undo}>
            <button onClick={close} disabled={!!busy()}>
              Cancel
            </button>
            <Show when={error()}>
              <button class="border" onClick={() => show('Guide folder')}>
                View folder
              </button>
            </Show>
            <Show when={review && error()}>
              <button class="border" disabled={!!busy()} onClick={preview}>
                Check again
              </button>
            </Show>
            <Show when={plan() || (undo && !error())}>
              <button class="primary" disabled={!!busy() || status() !== 'saved'} onClick={save}>
                <I n={undo ? 'Undo2' : 'Save'} />
                {undo ? 'Restore original file' : 'Save to FSH file'}
              </button>
            </Show>
          </Show>
        </div>
      </section>
    </div>
  )
}
