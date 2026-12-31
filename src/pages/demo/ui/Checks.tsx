import { type DemoSession } from '../model/session.ts'
import { For, Show } from 'solid-js'
import { newlyFailing, outcome } from '../../../entities/scenario/index.ts'
import { I } from '../../../shared/ui/index.ts'
import { concepts } from '../config/concepts.ts'

function Verdict(props: { label: string }) {
  return (
    <span class={'verdict ' + props.label}>
      <I
        n={
          props.label === 'Passed'
            ? 'CheckCircle2'
            : props.label === 'Warning'
            ? 'TriangleAlert'
            : 'AlertCircle'
        }
        s={14}
      />
      {props.label}
    </span>
  )
}

export function Checks(props: { session: DemoSession }) {
  const { selection, scenario, proposed, version, row, choose } = props.session
  const count = () => version().results.filter((r) => r.valid).length
  const i = () => selection().example
  const trial = () => i() === scenario().trial.index
  const isNew = () => newlyFailing(scenario(), i())
  const heading = () =>
    !row().valid
      ? isNew()
        ? 'New failure'
        : proposed()
        ? 'Already failing'
        : 'Failed before the change'
      : row().warnings.length
      ? 'Passed with a warning'
      : isNew()
      ? 'Passes the original rule'
      : 'Passes both versions'
  const why = () => {
    if (trial() && selection().adjusted)
      return 'The adjusted example now passes both checks. The profile rules are unchanged.'
    if (isNew())
      return proposed()
        ? concepts[scenario().id].note
        : 'Switch to Proposed to see why this example will fail.'
    if (!row().valid)
      return 'This example fails both versions. The proposed rule did not introduce this error.'
    if (row().warnings.length)
      return 'This warning applies to both versions and does not prevent the example from passing.'
    return 'This resource meets both the original and proposed requirements.'
  }
  function selectExample(index: number) {
    choose({ example: index, view: 'Example JSON' })
  }
  return (
    <section class="checks" aria-label="Example checks">
      <div class="title-bar">
        <I n="ShieldCheck" s={18} />
        <h2>Example checks</h2>
        <div class="space" />
        <span aria-live="polite">
          {proposed() ? 'Proposed' : 'Original'} · {count()} of {scenario().examples.length} valid
        </span>
      </div>
      <div class="columns labels">
        <span>Example</span>
        <span class={!proposed() ? 'current' : ''}>Original</span>
        <span class={proposed() ? 'current' : ''}>Proposed</span>
      </div>
      <For each={scenario().examples}>
        {(item, index) => (
          <button
            class="columns example"
            aria-pressed={i() === index() ? 'true' : 'false'}
            onClick={() => selectExample(index())}
          >
            <span class="resource">
              <b>{item.name}</b>
              <small>
                {item.resource.resourceType}/{item.resource.id}
              </small>
            </span>
            <Verdict label={outcome(scenario().before.results[index()])} />
            <Verdict label={outcome(scenario().after.results[index()])} />
          </button>
        )}
      </For>
      <div class="detail" aria-live="polite">
        <div class={'finding ' + outcome(row())}>
          <I n={!row().valid ? 'AlertCircle' : row().warnings.length ? 'TriangleAlert' : 'CheckCircle2'} />
          <strong>{heading()}</strong>
        </div>
        <p>{why()}</p>
        <For each={[...row().errors, ...row().warnings]}>
          {(issue) => (
            <div class="issue">
              <code>{issue.path?.join('.') || scenario().path}</code>
              <p>{issue.message}</p>
            </div>
          )}
        </For>
        <div class="try-actions">
          <Show when={trial() && (proposed() || selection().adjusted)}>
            <button
              class="trial"
              onClick={() => choose({ adjusted: !selection().adjusted, view: 'Example JSON' })}
            >
              {selection().adjusted ? 'Undo example change' : concepts[scenario().id].action}
            </button>
          </Show>
          <button
            class="link"
            onClick={() => {
              selectExample(i())
              document.getElementById('source')?.scrollIntoView({ block: 'nearest' })
              document.getElementById('source-text')?.focus({ preventScroll: true })
            }}
          >
            View example JSON <I n="ArrowRight" s={14} />
          </button>
        </div>
      </div>
    </section>
  )
}
