import { createSignal, createMemo, createEffect } from 'solid-js'
import { fhirVersion } from '../config/release.ts'
import { diagnosticTarget, type Findings, ordered, defaults } from '../../profile/@x/workspace.ts'
import { core } from '../config/catalog.ts'
import { work, sd } from './session.ts'
import { tree, active, issues } from './selection.ts'
import { setBottom, setDock, setMobile } from './layout.ts'
import { postJson } from '../../../shared/api/index.ts'

// Keep verdicts only. This comparison is local to a single rule edit and
// never needs another validation request or a change to workspace storage.
export type Verdict = { valid: boolean; incomplete?: boolean }
export const [priorCheck, setPriorCheck] = createSignal<{ url: string; passed: (boolean | null)[] } | null>(null)

const [response, setResponse] = createSignal<any>(null)
export const [request, setRequest] = createSignal(0)
export const [txServer, setTxServer] = createSignal('')
const input = createMemo(() => ({ txServer: txServer(), work: work(), url: sd().url, request: request() }))
export const results = createMemo(() => (response()?.token === input() ? response().value : null))
export const findings = createMemo(() => {
  const map: Findings = new Map()
  function add(id: string, text: string) {
    if (!id) return
    if (!map.has(id)) map.set(id, new Set())
    map.get(id)!.add(text)
  }
  for (const issue of issues()) add(issue.id, issue.message)
  for (const [i, row] of (results()?.results || []).entries()) {
    for (const issue of [...(row.errors || []), ...(row.warnings || [])])
      add(diagnosticTarget(tree(), issue).id, 'Example ' + (i + 1) + ' · ' + (issue.message || issue.type))
  }
  return map
})
export const editImpact = createMemo(() => {
  const prior = priorCheck()
  const rows: Verdict[] | undefined = results()?.results
  if (!prior || prior.url !== sd().url || txServer() || issues().length || rows?.length !== prior.passed.length)
    return []
  return rows.map((row, i) => {
    const passed = prior.passed[i]
    if (passed == null || row.incomplete) return ''
    if (!row.valid) return passed ? 'New failure' : 'Already failing'
    return passed ? '' : 'Now passes'
  })
})

export function validation() {
  createEffect(
    input,
    (token) => {
      let obsolete = false
      const t = setTimeout(async () => {
        try {
          // Order profiles only for the revision that survives the debounce.
          const { work, url, txServer } = token
          const selected = work.profiles.find((p) => p.url === url)!
          const value = await postJson('check', {
            fhirVersion,
            profiles: work.profiles
              .filter((p) => !work.dependencies?.[p.url]?.core)
              .map((p) => p === sd() ? active() : ordered(p, work.profiles, core)),
            url,
            terminology: work.terminology.filter((r) => r.resourceType !== 'ConceptMap'),
            txServer,
            examples: selected.type === 'Extension' ? [] : work.samples[url] || defaults(selected.type),
          })
          if (!obsolete) setResponse({ token, value })
        } catch (e: any) {
          if (!obsolete) setResponse({ token, value: { error: e.message } })
        }
      }, 250)
      return () => {
        obsolete = true
        clearTimeout(t)
      }
    }
  )
}
export function validate() {
  setRequest((n) => n + 1)
  setDock(true)
  setBottom('Checks')
  setMobile('Design')
}
