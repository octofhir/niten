import { onCleanup } from 'solid-js'
import { dialog, historyEdit, setLeft, setMobile, show } from '../../../entities/workspace/index.ts'

export function useEditorShortcuts() {
  function handleKey(e: KeyboardEvent) {
    if (document.querySelector('.package-dialog[inert]')) return
    if (e.defaultPrevented) return
    if (e.key === 'Escape') {
      const closeEditor = document.querySelector<HTMLButtonElement>(
        '.folder-modal [aria-label="Close"], .guide-modal [aria-label="Close"], .tx-editor [aria-label="Close"]'
      )
      if (closeEditor) return closeEditor.click()
      show('')
      return
    }
    if (dialog() || /INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement)?.tagName)) return
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault()
      historyEdit(e.shiftKey)
    }
    if (e.key === '/') {
      e.preventDefault()
      setMobile('Explorer')
      setLeft(true)
      requestAnimationFrame(() => document.getElementById('search')?.focus())
    }
  }
  window.addEventListener('keydown', handleKey)
  onCleanup(() => window.removeEventListener('keydown', handleKey))
}
