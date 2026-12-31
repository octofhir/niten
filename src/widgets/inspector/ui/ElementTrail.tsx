import { createEffect, For, Show } from 'solid-js'
import { ancestors, label, sliceName } from '../../../entities/profile/index.ts'
import { I } from '../../../shared/ui/index.ts'
import { sd, key, choose, previousElement, nextElement, retrace, view, toast } from '../../../entities/workspace/index.ts'

export function ElementTrail() {
  let trail!: HTMLDivElement
  createEffect(
    () => [sd().url, key(), view()],
    () => {
      trail.scrollLeft = trail.scrollWidth
      const fields = trail.closest('.inspector')?.querySelector('.fields')
      if (fields) fields.scrollTop = 0
    }
  )
  async function copy() {
    try {
      await navigator.clipboard.writeText(key())
      toast('Element ID copied')
    } catch {
      window.prompt('Copy element ID', key())
    }
  }
  return (
    <div class="breadcrumb">
      <button
        aria-label="Previous element"
        title={previousElement() ? 'Back to ' + previousElement() : 'Previous element'}
        disabled={!previousElement()}
        onClick={() => retrace()}
      >
        <I n="ArrowLeft" s={14} />
      </button>
      <button
        aria-label="Next element"
        title={nextElement() ? 'Forward to ' + nextElement() : 'Next element'}
        disabled={!nextElement()}
        onClick={() => retrace(true)}
      >
        <I n="ArrowRight" s={14} />
      </button>
      <div class="element-trail" ref={trail}>
        <button class="crumb-profile" title={'Profile · ' + sd().name} onClick={() => choose(sd().type)}>
          <I n="Box" s={14} />
          <span>{sd().name}</span>
        </button>
        <For each={[...ancestors(key()), key()]}>
          {(id) => (
            <>
              <I n="ChevronRight" s={12} />
              <Show
                when={id !== key()}
                fallback={
                  <span class={sliceName(id) ? 'crumb-slice' : ''} aria-current="location">
                    {sliceName(id) ? '[' + label(id) + ']' : label(id)}
                  </span>
                }
              >
                <button
                  title={'View element · ' + id}
                  class={sliceName(id) ? 'crumb-slice' : ''}
                  onClick={() => choose(id)}
                >
                  {sliceName(id) ? '[' + label(id) + ']' : label(id)}
                </button>
              </Show>
            </>
          )}
        </For>
      </div>
      <button title={'Copy element ID · ' + key()} aria-label="Copy element ID" onClick={copy}>
        <I n="Copy" s={14} />
      </button>
    </div>
  )
}
