import { createMemo, For, Show } from 'solid-js'
import { I } from '../../../shared/ui/index.ts'
import {
  release,
  active,
  choose,
  issues,
  samples,
  setView,
  tree,
  bottom,
  setBottom,
  setDock,
  show,
  editImpact,
  results,
  txServer,
  sd,
} from '../../../entities/workspace/index.ts'
import { diagnosticTarget, entries } from '../../../entities/profile/index.ts'
import { Changes } from './Changes.tsx'

function Diagnostic(props: { issue: any; warning?: boolean }) {
  const location = createMemo(() => diagnosticTarget(tree(), props.issue))
  const path = () => location().path
  const target = () => location().id
  function reveal() {
    const id = target()
    choose(id)
    if (props.issue['constraint-key']) setView('Invariants')
    else if (id !== sd().type && (props.issue.type === 'FS1012' || props.issue.type?.startsWith('VS')))
      setView('Binding')
  }
  return (
    <div class={props.warning ? 'gold' : 'errorline'}>
      <Show when={target()} fallback={path()}>
        <button class="diagnostic-path" data-issue={target()} title={'Go to ' + target()} onClick={reveal}>
          {path() || target()}
        </button>
      </Show>{' '}
      {props.issue.message || props.issue.type}
    </div>
  )
}

export function Bottom() {
  return (
    <section class="dock">
      <nav>
        <For each={['Changes', 'Checks', 'Examples']}>
          {(v) => (
            <button class={v === bottom() ? 'active' : ''} onClick={() => setBottom(v)}>
              {v}
              <b>
                {v === 'Changes'
                  ? entries(active()).length
                  : v === 'Examples'
                  ? samples().length
                  : issues().length +
                    (results()?.results || []).filter((x) => !x.valid || x.incomplete || x.warnings?.length)
                      .length +
                    (results()?.error ? 1 : 0)}
              </b>
            </button>
          )}
        </For>
        <div class="spacer" />
        <button title="Hide bottom panel" onClick={() => setDock(false)}>
          <I n="X" s={14} />
        </button>
      </nav>
      <Show when={bottom() !== 'Changes'} fallback={<Changes />}>
        <div class="scroll">
          <Show when={bottom() === 'Checks'}>
            <For each={issues()}>
              {(x) => (
                <button class="lineitem pink" data-issue={x.id} onClick={() => choose(x.id)}>
                  {x.id} · {x.message}
                </button>
              )}
            </For>
            <Show when={sd().type === 'Extension'}>
              <div class="note">Check attached extensions using examples on the containing profile.</div>
            </Show>
            <div class="note">
              {results()?.error ||
                (!results()
                  ? 'Running Rust validator…'
                  : release + ' structure · FHIRPath · Required bindings')}
            </div>
            <button class="link" onClick={() => show('Terminology')}>
              {txServer() ? 'Local + ' + txServer() : 'Local terminology'}
            </button>
            <Show when={sd().type !== 'Extension' && !samples().length}>
              <p>No examples yet. Add a synthetic {sd().type} to check it against your rules.</p>
              <button class="link" onClick={() => show('Edit examples')}>
                <I n="Plus" s={14} /> Add examples
              </button>
            </Show>
            <For each={results()?.results || []}>
              {(r, i) => (
                <div class="test">
                  <span class={!r.valid ? 'pink' : r.incomplete || r.warnings?.length ? 'gold' : 'green'}>
                    {!r.valid
                      ? '× Failed'
                      : r.incomplete
                      ? 'Incomplete'
                      : r.warnings?.length
                      ? 'With warnings'
                      : '✓ Passed'}
                  </span>{' '}
                  Example {i() + 1}{' '}
                  <Show when={editImpact()[i()]}>
                    <small
                      title="Compared with the same example before the last rule edit"
                      class={r.valid ? 'green' : editImpact()[i()] === 'New failure' ? 'pink' : 'muted'}
                    >
                      · {editImpact()[i()]}{' '}
                    </small>
                  </Show>
                  <small>
                    {results()?.baseValidity?.[i()] == null
                      ? ''
                      : results().baseValidity[i()]
                      ? r.incomplete
                        ? '· base passed'
                        : r.valid
                        ? '· also passes base'
                        : '· passes base, fails profile'
                      : '· fails base'}
                  </small>
                  <For each={r.warnings || []}>{(w) => <Diagnostic issue={w} warning />}</For>
                  <For each={r.errors}>{(err) => <Diagnostic issue={err} />}</For>
                </div>
              )}
            </For>
          </Show>
          <Show when={bottom() === 'Examples'}>
            <button class="link" onClick={() => show('Edit examples')}>
              <I n="SquarePen" s={15} />
              Edit JSON examples
            </button>
            <For each={samples()}>
              {(s, i) => (
                <div class="test">
                  <small>Example {i() + 1}</small> <code>{JSON.stringify(s)}</code>
                </div>
              )}
            </For>
          </Show>
        </div>
      </Show>
    </section>
  )
}
