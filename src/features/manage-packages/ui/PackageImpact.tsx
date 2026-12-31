import { For, Show } from 'solid-js'
import { type packageImpact } from '../../../entities/package/index.ts'

const display = (value: unknown) => (value === undefined ? '—' : JSON.stringify(value, null, 2))
export function PackageImpact(props: { impact: NonNullable<ReturnType<typeof packageImpact>> }) {
  return (
    <div class="impact">
      <strong>Compare with workspace</strong>
      <p>
        These definitions are already pinned. This preview checks local rules against the proposed parents.
        Examples and terminology have not been revalidated.
      </p>
      <For each={props.impact.updates}>
        {(update) => (
          <details class="source-rules">
            <summary>
              {update.name} · {update.changes.length} rule{' '}
              {update.changes.length === 1 ? 'change' : 'changes'}
            </summary>
            <p>
              {update.from.name}#{update.from.version} → {update.to.name}#{update.to.version}
            </p>
            <Show when={update.changes.length}>
              <div class="delta">
                <small>Pinned</small>
                <small>Proposed</small>
              </div>
            </Show>
            <For each={update.changes}>
              {(change) => (
                <article>
                  <b>
                    {change.id} · {change.field}
                  </b>
                  <div class="delta">
                    <pre aria-label="Pinned">{display(change.before)}</pre>
                    <pre aria-label="Proposed">{display(change.after)}</pre>
                  </div>
                </article>
              )}
            </For>
          </details>
        )}
      </For>
      <For each={props.impact.affected}>
        {(item) => (
          <div class="impact-child">
            <b>{item.name}</b> · {item.issues.length} new authoring{' '}
            {item.issues.length === 1 ? 'issue' : 'issues'}
            <For each={item.issues}>
              {(issue) => (
                <p class="errorline">
                  {issue.id} · {issue.message}
                </p>
              )}
            </For>
          </div>
        )}
      </For>
      <Show when={!props.impact.affected.length}>
        <small>No local children reference the changed definitions.</small>
      </Show>
    </div>
  )
}
