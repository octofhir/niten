import { createEffect, createMemo, createSignal, For } from 'solid-js'
import { I } from './icons'
import { entries, type Element } from './model'
import { active, choose, key } from './state'
import { windowRows } from './windowRows'
import './largeOutput.css'

// Count physical lines without splitting several megabytes of pretty JSON.
// A final newline terminates the previous line.
export function outputSize(text: string) {
  let count = 1
  for (let i = text.indexOf('\n'); i >= 0 && i < text.length - 1; i = text.indexOf('\n', i + 1)) count++
  return { count, large: count > 350 || text.length > 50000 }
}

// One native, selectable text node keeps browser Find and copy working across
// the whole file. Only the visible line numbers need updating on scroll.
export function LargeOutput(props: {
  text: string
  count: number
  identity: string
  position: { identity: string; top: number; left: number }
}) {
  let code!: HTMLPreElement
  let numbers!: HTMLPreElement
  const lineHeight = 23
  let previous = ''
  function sync() {
    const top = Math.max(0, code.scrollTop)
    const first = Math.floor(top / lineHeight)
    const end = Math.min(props.count, first + Math.ceil(code.clientHeight / lineHeight) + 1)
    const range = first + '-' + end
    if (range !== previous) {
      const visible: number[] = []
      for (let i = first; i < end; i++) visible.push(i + 1)
      numbers.textContent = visible.join('\n')
      previous = range
    }
    numbers.style.transform = 'translateY(' + (first * lineHeight - top) + 'px)'
    Object.assign(props.position, { identity: props.identity, top, left: code.scrollLeft })
  }
  createEffect(
    () => ({ identity: props.identity, text: props.text }),
    ({ identity }) => {
      const same = props.position.identity === identity
      code.scrollTop = same ? props.position.top : 0
      code.scrollLeft = same ? props.position.left : 0
      sync()
      const observer = new ResizeObserver(sync)
      observer.observe(code)
      return () => observer.disconnect()
    }
  )
  return (
    <div class="listing plain-listing" style={{ '--line-height': lineHeight + 'px' }}>
      <div
        aria-hidden="true"
        class="large-gutter"
        style={{ width: Math.max(3, String(props.count).length) + 'ch' }}
      >
        <pre ref={numbers} />
      </div>
      <pre
        class="large-output scroll"
        tabindex={0}
        ref={code}
        onScroll={sync}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
            e.preventDefault()
            window.getSelection()?.selectAllChildren(code)
          }
        }}
      >
        {props.text}
      </pre>
    </div>
  )
}

const rowHeight = 32
export function Changes(props: { describe: (e: Element) => string }) {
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
            const summary = createMemo(() => props.describe(e()))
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
