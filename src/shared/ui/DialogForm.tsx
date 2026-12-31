import { type JSX } from '@solidjs/web'
import { createSignal, Show } from 'solid-js'
import { I } from './Icon.tsx'

type DialogFormProps = {
  title: string
  children: JSX.Element
  wide?: boolean
  busy?: boolean
  error?: string
  submitLabel?: string
  onSave?: (data: FormData) => void
  onClose: () => void
}

export function DialogForm(props: DialogFormProps) {
  const [error, setError] = createSignal('')

  function submit(e: SubmitEvent) {
    e.preventDefault()
    if (props.busy || !props.onSave) return
    setError('')
    try {
      props.onSave(new FormData(e.currentTarget as HTMLFormElement))
      props.onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div
      class="overlay"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget && !props.busy) props.onClose()
      }}
    >
      <form
        class={props.wide ? 'modal component-modal' : 'modal'}
        role="dialog"
        aria-modal="true"
        aria-label={props.title}
        onSubmit={submit}
      >
        <div class="modalhead">
          <h2>{props.title}</h2>
          <button type="button" aria-label="Close" onClick={() => props.onClose()}>
            <I n="X" />
          </button>
        </div>
        <div class="modalbody scroll">
          {props.children}
          <Show when={error() || props.error}>
            <div class="errorline">{error() || props.error}</div>
          </Show>
        </div>
        <Show when={!!props.onSave}>
          <div class="actions">
            <button type="button" onClick={() => props.onClose()}>
              Cancel
            </button>
            <button type="submit" class="primary" disabled={props.busy}>
              {props.busy ? 'Working…' : props.submitLabel || 'Apply'}
            </button>
          </div>
        </Show>
      </form>
    </div>
  )
}
