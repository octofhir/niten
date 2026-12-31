import { show } from '../../../entities/workspace/index.ts'

export const close = () => show('')
export const count = (n: number, label: string) => n + ' ' + label + (n === 1 ? '' : 's')
export function focusDialog(form: HTMLElement) {
  requestAnimationFrame(
    () => form.isConnected && form.querySelector<HTMLElement>('textarea,select,button.primary')?.focus()
  )
}
export function trap(e: KeyboardEvent) {
  if (e.key !== 'Tab') return
  const items = [
    ...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>(
      'button:enabled, input:enabled, select:enabled, textarea, summary'
    ),
  ].filter((el) => el.getClientRects().length)
  if (document.activeElement === (e.shiftKey ? items[0] : items.at(-1))) {
    e.preventDefault()
    const next = e.shiftKey ? items.at(-1) : items[0]
    next?.focus()
  }
}
