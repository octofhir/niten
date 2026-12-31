import {
  project,
  versions,
  revision,
  status,
  recover,
  drafts,
  problem,
  type Version,
  work,
  show,
  toast,
  installSnapshot,
} from '../../../entities/workspace/index.ts'
import { createSignal, For, Show } from 'solid-js'
import { download } from '../../../shared/lib/index.ts'
import { Comparison } from './Comparison.tsx'
import { I } from '../../../shared/ui/index.ts'

const labels = {
  ready: 'Local workspace',
  saving: 'Saving…',
  saved: project ? 'Draft saved' : 'Saved in SQLite',
  conflict: 'Resolve conflict',
  offline: 'Browser only',
  unsaved: 'Save failed',
}
export function SaveButton() {
  return (
    <button
      type="button"
      class={'save ' + (problem() ? 'attention' : '')}
      title="Version history"
      onClick={() => show('Version history')}
    >
      <I n={problem() ? 'TriangleAlert' : status() === 'saving' ? 'RotateCcw' : 'Database'} />
      {labels[status()]}
    </button>
  )
}
const date = (ms: number) => new Date(ms).toLocaleString()
export function Versions() {
  const [items, setItems] = createSignal<Version[]>([])
  const [loading, setLoading] = createSignal(true)
  const [error, setError] = createSignal('')
  const [busy, setBusy] = createSignal(false)
  const [comparison, compare] = createSignal(0)
  const backups = drafts()
  const close = () => {
    if (!busy()) show('')
  }
  const latest = () => items()[0]?.revision || 0
  versions()
    .then(setItems)
    .catch((e) => setError(e.message))
    .finally(() => setLoading(false))
  async function run(op: 'retry' | 'latest' | 'restore' | 'keep', version?: number) {
    if (busy()) return
    if (
      op === 'keep' &&
      !confirm(
        'Make this tab the new current version after revision ' + version + '? This will not merge the edits.'
      )
    )
      return
    if (
      op === 'restore' &&
      !confirm(
        'Restore revision ' +
          version +
          ' as a new version? The current revision will remain in history until the retention limit.'
      )
    )
      return
    if (op === 'latest' && !confirm('Open the latest saved version? You can undo this change in this tab.'))
      return
    setBusy(true)
    setError('')
    try {
      const w = await recover(op, version)
      if (w) installSnapshot(w)
      if (status() !== 'conflict' && !problem()) {
        show('')
        toast(op === 'restore' ? 'Restored revision ' + version : 'Workspace synchronized')
      } else setItems(await versions())
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div
      class="overlay"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <Show when={comparison()} keyed>
        {(from) => (
          <Comparison items={items()} from={from} back={() => compare(0)} close={close} />
        )}
      </Show>
      <Show when={!comparison()}>
        <section class="modal versions" role="dialog" aria-modal="true" aria-label="Version history">
          <div class="modalhead">
            <h2>Version history</h2>
            <button aria-label="Close" disabled={busy()} onClick={close}>
              <I n="X" />
            </button>
          </div>
          <div class="modalbody scroll">
            <Show when={problem()}>
              <div class="gold" role="alert">
                {problem()}
              </div>
            </Show>
            <Show when={error()}>
              <div class="errorline">{error()}</div>
            </Show>
            <Show when={status() === 'offline' || status() === 'unsaved'}>
              <button class="border" disabled={busy()} onClick={() => run('retry')}>
                Retry save
              </button>
            </Show>
            <Show when={status() === 'conflict' || latest() > revision()}>
              <button class="border" disabled={busy() || status() === 'saving'} onClick={() => run('latest')}>
                Open latest saved version
              </button>
            </Show>
            <Show when={status() === 'conflict' && latest() > 0}>
              <button class="primary" disabled={busy()} onClick={() => run('keep', latest())}>
                Save this tab as a new version
              </button>
            </Show>
            <button class="link" onClick={() => download('niten-backup.json', { niten: 1, ...work() })}>
              <I n="Download" s={14} />
              Export this tab as JSON
            </button>
            <Show when={backups.length}>
              <div class="subheading">Browser drafts</div>
              <For each={backups}>
                {(item) => (
                  <button
                    class="lineitem"
                    onClick={() =>
                      download('draft-' + item.draft.time + '.json', { niten: 1, ...item.draft.workspace })
                    }
                  >
                    <I n="Download" />
                    {date(item.draft.time)} · {item.draft.workspace.profiles.length} definitions
                  </button>
                )}
              </For>
            </Show>
            <div class="history-heading">
              <div class="subheading">Local SQLite history</div>
              <Show when={items().length > 1}>
                <button class="border" disabled={busy()} onClick={() => compare(items()[1].revision)}>
                  <I n="GitCompareArrows" s={15} /> Compare revisions
                </button>
              </Show>
            </div>
            <p>
              Up to 50 versions or 32 MiB on this computer. Restoring creates a new revision. Keep a separate
              backup for long-term storage.
            </p>
            <For
              each={items()}
              fallback={<p>{loading() ? 'Loading…' : 'Your first edit creates a saved version.'}</p>}
            >
              {(item) => (
                <div class="revision-row">
                  <I n="Database" s={15} />
                  <div>
                    <strong>Revision {item.revision}</strong> · {date(item.updatedAt)}
                    <small>
                      <Show when={item.beforeUpdate}>
                        <span class="gold">Before {item.beforeUpdate?.join(', ')} · </span>
                      </Show>
                      {item.profiles} definitions · {Math.ceil(item.bytes / 1024)} KiB
                    </small>
                  </div>
                  <div class="spacer" />
                  <Show when={item.revision !== latest()}>
                    <button
                      title={'Compare revision ' + item.revision + ' with latest'}
                      disabled={busy()}
                      onClick={() => compare(item.revision)}
                    >
                      <I n="GitCompareArrows" s={15} />
                    </button>
                  </Show>
                  <Show when={item.revision !== revision()} fallback={<span class="green">Current</span>}>
                    <button
                      class="border"
                      disabled={busy() || status() !== 'saved' || latest() !== revision()}
                      onClick={() => run('restore', item.revision)}
                    >
                      Restore
                    </button>
                  </Show>
                </div>
              )}
            </For>
          </div>
        </section>
      </Show>
    </div>
  )
}
