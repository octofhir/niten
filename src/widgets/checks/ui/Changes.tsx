import { createEffect, createMemo, createSignal, For } from 'solid-js'
import { I } from '../../../shared/ui/index.ts'
import { entries, card } from '../../../entities/profile/index.ts'
import { type Element } from '../../../shared/fhir/index.ts'
import { active, choose, key, tree } from '../../../entities/workspace/index.ts'
import { windowRows } from '../../../shared/lib/index.ts'

import './changes.css'

function describe(e: Element) {
  const b = tree().base(e.id)
  return [
    e.sliceName ? 'Slice' : null,
    e.min != null || e.max != null ? card(b) + ' → ' + card(tree().elements.get(e.id)) : null,
    e.mustSupport ? 'Must Support' : null,
    ...Object.keys(e).filter((n) => !['id', 'path', 'min', 'max', 'sliceName', 'mustSupport'].includes(n)),
  ]
    .filter(Boolean)
    .join('  ·  ')
}

const rowHeight = 32
export function Changes() {
  const [list, setList] = createSignal<HTMLDivElement>()
  const items = createMemo(() => entries(active()))
  const position = createMemo(() => {
    const id = key()
    return items().findIndex((e) => e.id === id)
  })
  const viewport = windowRows(list, () => items().length, rowHeight)
  const rows = createMemo(() => items().slice(viewport.start(), viewport.end()))
  const [cursor, setCursor] = createSignal(-1)
  const visible = (i: number) => i >= viewport.start() && i < viewport.end()
  const tabStop = createMemo(() =>
    visible(cursor()) ? cursor() : visible(position()) ? position() : viewport.start()
  )
  createEffect(
    () => ({ list: list(), index: position() }),
    ({ index }) => {
      setCursor(index)
      viewport.reveal(index)
    }
  )

  function navigate(e: KeyboardEvent, index: number) {
    const page = Math.max(1, Math.floor(viewport.height() / rowHeight))
    const last = items().length - 1
    let next = index
    switch (e.key) {
      case 'ArrowDown':
        next++
        break
      case 'ArrowUp':
        next--
        break
      case 'Home':
        next = 0
        break
      case 'End':
        next = last
        break
      case 'PageUp':
        next -= page
        break
      case 'PageDown':
        next += page
        break
      default:
        return
    }
    e.preventDefault()
    next = Math.max(0, Math.min(next, last))
    viewport.reveal(next)
    setCursor(next)
    requestAnimationFrame(() => {
      list()
        ?.querySelector<HTMLButtonElement>('[data-change="' + next + '"]')
        ?.focus({ preventScroll: true })
    })
  }
  return (
    <div
      class="scroll change-list"
      ref={(el) => {
        setList(el)
      }}
      onScroll={viewport.onScroll}
    >
      <div style={{ 'padding-top': viewport.top() + 'px', 'padding-bottom': viewport.bottom() + 'px' }}>
        <For
          each={rows()}
          keyed={(e) => e.id}
          fallback={<p class="empty">This profile inherits all rules.</p>}
        >
          {(e, i) => {
            const index = () => i() + viewport.start()
            const summary = createMemo(() => describe(e()))
            return (
              <button
                class="diff"
                data-change={index()}
                aria-current={e().id === key() ? 'true' : undefined}
                title={e().id + ' · ' + summary()}
                style={{ height: rowHeight + 'px' }}
                tabindex={tabStop() === index() ? 0 : -1}
                onKeyDown={(event) => navigate(event, index())}
                onFocus={() => setCursor(index())}
                onClick={() => choose(e().id)}
              >
                <I n="SquarePen" s={13} />
                <code>
                  <bdi dir="ltr">{e().id}</bdi>
                </code>
                <span>{summary()}</span>
              </button>
            )
          }}
        </For>
      </div>
    </div>
  )
}
