import { type DemoSession } from '../model/session.ts'
import { For } from 'solid-js'
import { I } from '../../../shared/ui/index.ts'
import { concepts } from '../config/concepts.ts'

export function Rule(props: { session: DemoSession }) {
  const { selection, scenario, choose } = props.session
  const concept = () => concepts[scenario().id]
  return (
    <section class="rule">
      <div class="intro">
        <div class="path">
          <span>{concept().name}</span>
          <I n="ChevronRight" s={13} />
          <code>{scenario().path}</code>
        </div>
        <h1>{scenario().question}</h1>
        <p>{scenario().explanation}</p>
      </div>
      <div class="switch" role="group" aria-label="Compare rule versions">
        <For each={['before', 'after'] as const}>
          {(rev) => (
            <button
              aria-pressed={selection().revision === rev ? 'true' : 'false'}
              onClick={() => choose({ revision: rev })}
            >
              <span>{rev === 'before' ? 'Original' : 'Proposed'}</span>
              <strong>{rev === 'before' ? scenario().beforeLabel : scenario().afterLabel}</strong>
              <I n={selection().revision === rev ? 'CheckCircle2' : 'Dot'} />
            </button>
          )}
        </For>
      </div>
    </section>
  )
}
