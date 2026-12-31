import { createEffect, createMemo, createSignal } from 'solid-js'

// Keep small lists native. Above this size the two spacers preserve scroll
// geometry while only the viewport and a buffer on either side are mounted.
export function windowRows(
  list: () => HTMLElement | undefined,
  count: () => number,
  size: number | (() => number)
) {
  const [offset, setOffset] = createSignal(0)
  const [height, setHeight] = createSignal(600)
  const row = typeof size === 'number' ? () => size : size
  function onScroll() {
    const el = list()
    if (el) setOffset(Math.max(0, el.scrollTop))
  }
  createEffect(list, (el) => {
    if (!el) return
    const watch = new ResizeObserver(() => {
      if (el.clientHeight) setHeight(el.clientHeight)
      onScroll()
    })
    watch.observe(el)
    return () => watch.disconnect()
  })
  const capacity = () => Math.ceil(height() / row())
  const start = createMemo(() =>
    count() <= 120 ? 0 : Math.max(0, Math.min(Math.floor(offset() / row()), count() - capacity()) - 10)
  )
  const end = createMemo(() => (count() <= 120 ? count() : Math.min(count(), start() + capacity() + 22)))
  function reveal(index: number) {
    const el = list()
    if (!el || index < 0 || index >= count() || !el.clientHeight) return
    const y = index * row()
    if (y < el.scrollTop) el.scrollTop = y
    else if (y + row() > el.scrollTop + el.clientHeight) el.scrollTop = y + row() - el.clientHeight
    onScroll()
  }
  return {
    start,
    end,
    top: () => start() * row(),
    bottom: () => (count() - end()) * row(),
    reveal,
    onScroll,
    height,
  }
}
