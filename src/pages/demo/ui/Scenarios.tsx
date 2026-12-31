import { type DemoSession } from '../model/session.ts'
import { For } from 'solid-js'
import { initial } from '../../../entities/scenario/index.ts'
import { I } from '../../../shared/ui/index.ts'
import { concepts } from '../config/concepts.ts'

export function Scenarios(props: { session: DemoSession }) {
  const { cases, original, choose } = props.session
  return (
    <nav class="wrap scenarios" aria-label="Review scenarios">
      <For each={cases}>
        {(c) => (
          <button
            aria-label={c.title}
            aria-pressed={original() === c ? 'true' : 'false'}
            onClick={() => choose(initial(c))}
          >
            <I n={concepts[c.id].icon} s={17} />
            {c.title}
          </button>
        )}
      </For>
    </nav>
  )
}
