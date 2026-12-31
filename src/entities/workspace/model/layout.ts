import { startup } from './folder.ts'
import { createSignal } from 'solid-js'

export const [bottom, setBottom] = createSignal('Changes'),
  [format, setFormat] = createSignal('FSH')
export const [dialog, show] = createSignal(startup ? 'Open IG folder' : '')
export const [left, setLeft] = createSignal(true),
  [right, setRight] = createSignal(true),
  [dock, setDock] = createSignal(true)
export const [message, notify] = createSignal(''),
  [mobile, setMobile] = createSignal('Design')
let timeout: number
export function toast(s: string) {
  notify(s)
  clearTimeout(timeout)
  timeout = window.setTimeout(() => notify(''), 3700)
}
