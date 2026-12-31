import { createEffect } from 'solid-js'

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
