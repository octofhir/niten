import { createEffect, createMemo, createSignal, For, Show, untrack } from 'solid-js'
import {
  revision,
  status,
  type Version,
  sd,
  work,
  core,
  focusProfile,
  compareVersions,
  release,
} from '../../../entities/workspace/index.ts'
import { download } from '../../../shared/lib/index.ts'
import { model, parent } from '../../../entities/profile/index.ts'
import { I } from '../../../shared/ui/index.ts'

import './comparison.css'

type Option = { name: string; type: string; url: string }
type Side = {
  name: string
  version?: string
  generated: boolean
  sampleCount: number
  issues: { profile: string; id: string; message: string }[]
  lineage: { name: string; version?: string; pin?: { name: string; version: string } }[]
}
type Change = {
  severity: 'breaking' | 'warning' | 'info'
  path: string
  rule: string
  message: string
  old?: string
  new?: string
}
type Field = { profile: string; url: string; id: string; field: string; before?: unknown; after?: unknown }
type Verdict = {
  status: 'failed' | 'passed' | 'incomplete' | 'warnings'
  baseValid: boolean | null
  diagnostics: {
    severity: string
    code: string
    path?: string
    key?: string
    message?: string
    delta?: string
  }[]
}
const outcomes = {
  regression: 'New failure',
  fixed: 'Fixed',
  changed: 'Changed checks',
  'still-failing': 'Still failing',
  unchanged: 'Unchanged',
  incomplete: 'Incomplete',
  unavailable: 'One side only',
}
type Example = {
  beforeIndex?: number
  afterIndex?: number
  change: keyof typeof outcomes
  before: Verdict | null
  after: Verdict | null
}
type Report = {
  url: string
  from: number
  to: number
  before: Side | null
  after: Side | null
  semantic: { changes: Change[]; notes: string[]; status: string }
  declarations: Field[]
  terminology: { url: string; resourceType: string; status: string; before?: string; after?: string }[]
  impact: {
    examplesFrom: string
    counts: Record<keyof typeof outcomes, number>
    beforeError?: string
    afterError?: string
    examples: Example[]
  }
}

const date = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
const rank = { breaking: 0, warning: 1, info: 2 }
const pretty = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2))
const label = (s: string) => s[0].toUpperCase() + s.slice(1).replaceAll('-', ' ')

function Values(props: { a?: unknown; b?: unknown }) {
  return (
    <div class="cmp-values">
      <code data-side="old">{pretty(props.a) ?? '—'}</code>
      <I n="ArrowRight" s={13} />
      <code data-side="new">{pretty(props.b) ?? '—'}</code>
    </div>
  )
}

function Rules(props: { report: Report; close: () => void }) {
  const r = props.report
  const changes = [...r.semantic.changes].sort((a, b) => rank[a.severity] - rank[b.severity])
  const [tab, setTab] = createSignal(
    changes.length
      ? 'Effective'
      : r.declarations.length
      ? 'Definitions'
      : r.terminology.length
      ? 'Context'
      : 'Effective'
  )
  const [filter, setFilter] = createSignal('all')
  const [query, setQuery] = createSignal('')
  const matches = (s: string) => s.toLowerCase().includes(query().trim().toLowerCase())
  const filtered = createMemo(() =>
    changes.filter(
      (c) =>
        (filter() === 'all' || c.severity === filter()) && matches(c.path + ' ' + c.message + ' ' + c.rule)
    )
  )
  const fields = createMemo(() =>
    r.declarations.filter((c) => matches(c.id + ' ' + c.field + ' ' + c.profile))
  )
  const selected = () => work().profiles.find((p) => p.url === r.url && !work().dependencies?.[p.url])
  const current = () => status() === 'saved' && revision() === r.to && selected()
  // Only jump into a matching editor revision, never restore a historical workspace.
  function open(id: string) {
    const profile = current()
    if (!profile) return
    const ancestors: string[] = []
    for (let k = parent(id); k; k = parent(k)) ancestors.push(k)
    const tree = model(profile, work().profiles, core, ancestors)
    focusProfile(profile, [id, ...ancestors].find((k) => tree.elements.has(k)) ?? profile.type)
    props.close()
  }
  const path = (id: string) => (
    <Show when={current()} fallback={<code>{id}</code>}>
      <button class="cmp-jump" title={'Open ' + id + ' in editor'} onClick={() => open(id)}>
        <code>{id}</code>
        <I n="ArrowUpRight" s={13} />
      </button>
    </Show>
  )
  const parents = new Map<string, Set<string>>()
  for (const d of r.declarations) {
    if (d.url === r.url) continue
    if (!parents.has(d.id)) parents.set(d.id, new Set())
    parents.get(d.id)!.add(d.profile)
  }
  const origin = (path: string) => [...(parents.get(path) ?? [])].join(', ')
  const context = () => (
    <div class="cmp-context">
      <For each={[r.before, r.after]}>
        {(side, i) => (
          <div>
            <b>{i() ? 'After · #' + r.to : 'Before · #' + r.from}</b>
            <Show when={side} fallback={<p>Profile absent</p>}>
              <For each={side?.lineage}>
                {(p) => (
                  <div class="cmp-source">
                    <I n={p.pin ? 'Package' : 'GitBranch'} s={14} />
                    {p.name}
                    {p.version ? ' v' + p.version : ''}
                    {p.pin && (
                      <small>
                        {p.pin.name}#{p.pin.version}
                      </small>
                    )}
                  </div>
                )}
              </For>
            </Show>
          </div>
        )}
      </For>
      <b>Workspace terminology · {r.terminology.length} changes</b>
      <p>Includes changes outside the selected profile. Each check uses its own revision’s terminology.</p>
      <For each={r.terminology}>
        {(t) => (
          <div class="cmp-source">
            {label(t.status)} · {t.resourceType}
            <code>{t.url}</code>
            <Show when={t.before !== t.after}>
              <Values a={t.before} b={t.after} />
            </Show>
          </div>
        )}
      </For>
    </div>
  )
  return (
    <div class="cmp-rules">
      <div class="cmp-tabs">
        <For each={['Effective', 'Definitions', 'Context']}>
          {(t, i) => (
            <button aria-pressed={tab() === t ? 'true' : 'false'} onClick={() => setTab(t)}>
              {t}{' '}
              <Show when={i() !== 2 || r.terminology.length}>
                <span>{[changes.length, r.declarations.length, r.terminology.length][i()]}</span>
              </Show>
            </button>
          )}
        </For>
      </div>
      <Show when={tab() !== 'Context'}>
        <div class="cmp-search">
          <input
            aria-label="Filter changes"
            placeholder="Filter by path or rule…"
            value={query()}
            onInput={(e) => setQuery(e.currentTarget.value)}
          />
          <Show when={tab() === 'Effective'}>
            <select aria-label="Severity" value={filter()} onChange={(e) => setFilter(e.currentTarget.value)}>
              <option value="all">All severities</option>
              <For each={Object.keys(rank)}>
                {(s) => (
                  <option value={s}>
                    {label(s)} · {changes.filter((c) => c.severity === s).length}
                  </option>
                )}
              </For>
            </select>
          </Show>
        </div>
      </Show>
      <div class="scroll cmp-list">
        <Show when={tab() === 'Effective'}>
          <For
            each={filtered()}
            fallback={
              <p class="cmp-empty">
                {changes.length ? 'No matching changes.' : 'FHIR Diff found no effective rule changes.'}
              </p>
            }
          >
            {(c) => (
              <div class="cmp-rule">
                <div class="cmp-line">
                  {path(c.path)}
                  <span class={'cmp-state ' + c.severity}>{label(c.severity)}</span>
                </div>
                <div class="cmp-rule-title">
                  {label(c.rule)}
                  <Show when={origin(c.path)}> · Parent edits in {origin(c.path)}</Show>
                </div>
                <Show when={c.old != null || c.new != null}>
                  <Values a={c.old} b={c.new} />
                </Show>
                <Show when={!c.old || !c.new || !c.message.includes(' → ')}>
                  <small>{c.message}</small>
                </Show>
              </div>
            )}
          </For>
        </Show>
        <Show when={tab() === 'Definitions'}>
          <For
            each={fields()}
            fallback={
              <p class="cmp-empty">
                {r.declarations.length ? 'No matching fields.' : 'No definition changes in the parent chain.'}
              </p>
            }
          >
            {(c) => (
              <div class="cmp-rule">
                <div class="cmp-line">
                  {path(c.id)}
                  <small>{c.profile}</small>
                </div>
                <div class="cmp-rule-title">{c.field}</div>
                <Values a={c.before} b={c.after} />
              </div>
            )}
          </For>
        </Show>
        <Show when={tab() === 'Context'}>{context()}</Show>
      </div>
    </div>
  )
}

function Result(props: { side: Verdict | null; revision: number }) {
  const side = props.side
  return (
    <div class="cmp-result">
      <b>
        #{props.revision} · {side ? label(side.status) : 'Unavailable'}
      </b>
      <Show when={side}>
        <small>Parent {side?.baseValid == null ? 'unknown' : side.baseValid ? 'passed' : 'failed'}</small>
        <For each={side?.diagnostics}>
          {(d) => (
            <div class="cmp-diagnostic">
              <Show when={d.delta}>
                <small class={'cmp-delta ' + d.delta}>{d.delta === 'added' ? '+ New' : '− Removed'}</small>
              </Show>
              <code class={d.severity === 'error' ? 'pink' : 'gold'}>
                {d.key || d.code} {d.path}
              </code>
              {d.message}
            </div>
          )}
        </For>
      </Show>
    </div>
  )
}

function Impact(props: { report: Report }) {
  const r = props.report
  const { examples, counts } = r.impact
  const [changed, setChanged] = createSignal(false)
  const generatedBefore = r.before?.generated && r.impact.examplesFrom !== 'after'
  const generatedAfter = r.after?.generated && r.impact.examplesFrom !== 'before'
  const rows = createMemo(() =>
    examples.filter((e) => !changed() || !['still-failing', 'unchanged'].includes(e.change))
  )
  const first =
    examples.find((e) => e.change === 'regression') ?? examples.find((e) => e.change !== 'unchanged')
  function source(e: Example) {
    if (e.beforeIndex === e.afterIndex) return 'Example ' + (e.beforeIndex! + 1)
    const ref = (rev: number, i?: number) => (i == null ? '' : '#' + rev + ' · Example ' + (i + 1))
    return [ref(r.from, e.beforeIndex), ref(r.to, e.afterIndex)].filter(Boolean).join(' / ')
  }
  return (
    <div class="cmp-impact">
      <div class="cmp-line cmp-impact-head">
        <strong>
          Example impact <span>{examples.length}</span>
        </strong>
        <button aria-pressed={changed() ? 'true' : 'false'} onClick={() => setChanged(!changed())}>
          <I n="Filter" s={13} /> Hide unchanged
        </button>
      </div>
      <div class="cmp-stats">
        <span class={counts.regression ? 'pink' : ''}>
          {counts.regression} new failure{counts.regression === 1 ? '' : 's'}
        </span>
        <span class={counts.fixed ? 'green' : ''}>{counts.fixed} fixed</span>
        <span>{counts.incomplete + counts.unavailable} unverified</span>
      </div>
      <div class="scroll cmp-list">
        <Show when={generatedBefore || generatedAfter}>
          <p class="cmp-generated">
            Using starter examples{' '}
            {generatedBefore && generatedAfter
              ? 'on both sides'
              : 'from #' + (generatedBefore ? r.from : r.to)}
            .
          </p>
        </Show>
        <For
          each={rows()}
          fallback={
            <p class="cmp-empty">
              {examples.length ? 'No changed checks.' : 'No examples in this selection. Impact is unknown.'}
            </p>
          }
        >
          {(e) => (
            <details class="cmp-example" open={e === first}>
              <summary>
                <I n="ChevronRight" s={14} />
                <span>{source(e)}</span>
                <span class={'cmp-state ' + e.change}>
                  {!e.before && !e.after ? 'Unavailable' : outcomes[e.change]}
                </span>
                <small>
                  {label(e.before?.status ?? 'unavailable')} → {label(e.after?.status ?? 'unavailable')}
                </small>
              </summary>
              <div class="cmp-pair">
                <Result side={e.before} revision={r.from} />
                <Result side={e.after} revision={r.to} />
              </div>
            </details>
          )}
        </For>
      </div>
    </div>
  )
}

export function Comparison(props: { items: Version[]; from: number; back: () => void; close: () => void }) {
  const [from, setFrom] = createSignal(untrack(() => props.from))
  const [to, setTo] = createSignal(untrack(() => props.items[0].revision))
  const [profile, select] = createSignal<string>(untrack(sd).url)
  const [cohort, setCohort] = createSignal('both')
  const [choices, setChoices] = createSignal<Option[]>([])
  const [report, setReport] = createSignal<Report | null>(null)
  const [error, setError] = createSignal('')
  const [retry, refresh] = createSignal(0)
  const [mobile, setMobile] = createSignal('Rules')
  const severityCount = (r: Report, severity: Change['severity']) =>
    r.semantic.changes.filter((c) => c.severity === severity).length
  const notes = createMemo(() => {
    const r = report()
    if (!r) return []
    const warnings = [...r.semantic.notes]
    if (!r.before || !r.after)
      warnings.push('Profile ' + r.semantic.status + '. Only one side can be checked.')
    for (const [rev, side, failure] of [
      [r.from, r.before, r.impact.beforeError],
      [r.to, r.after, r.impact.afterError],
    ] as const) {
      if (failure) warnings.push('#' + rev + ' · ' + failure)
      for (const i of side?.issues ?? [])
        warnings.push('#' + rev + ' · ' + i.profile + ' · ' + i.id + ' · ' + i.message)
    }
    return warnings
  })
  const options = createMemo(() => ({
    from: from(),
    to: to(),
    url: profile(),
    examplesFrom: cohort(),
    retry: retry(),
  }))
  createEffect(options, (args) => {
    let stale = false
    setReport(null)
    setError('')
    const timer = setTimeout(async () => {
      try {
        const data = await compareVersions(args)
        if (stale) return
        setChoices(data.profiles)
        if (data.problem) setError(data.problem)
        else setReport(data.report)
      } catch (err: any) {
        if (!stale) setError(err.message)
      }
    }, 100)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  })
  function pick(which: 'from' | 'to', value: number) {
    if (which === 'from') {
      if (value === to()) setTo(from())
      setFrom(value)
    } else {
      if (value === from()) setFrom(to())
      setTo(value)
    }
  }
  const version = (which: 'from' | 'to') => (
    <label>
      {which === 'from' ? 'Before' : 'After'}
      <select
        value={String(which === 'from' ? from() : to())}
        onChange={(e) => pick(which, Number(e.currentTarget.value))}
      >
        <For each={props.items}>
          {(v) => (
            <option value={String(v.revision)}>
              #{v.revision} · {date(v.updatedAt)}
            </option>
          )}
        </For>
      </select>
    </label>
  )
  const save = () => {
    const r = report()
    if (r) download('niten-' + (r.after ?? r.before)?.name + '-' + r.from + '-' + r.to + '.json', r)
  }
  let modal!: HTMLElement
  requestAnimationFrame(() => modal?.querySelector<HTMLButtonElement>('button')?.focus())
  function trap(e: KeyboardEvent) {
    if (e.key !== 'Tab') return
    const nodes = [
      ...modal.querySelectorAll<HTMLElement>('button:enabled, input:enabled, select:enabled, summary'),
    ].filter((el) => el.getClientRects().length)
    if (document.activeElement === (e.shiftKey ? nodes[0] : nodes.at(-1))) {
      e.preventDefault()
      const target = e.shiftKey ? nodes.at(-1) : nodes[0]
      target?.focus()
    }
  }
  return (
    <section
      class="modal comparison"
      role="dialog"
      aria-modal="true"
      aria-label="Compare revisions"
      ref={modal}
      onKeyDown={trap}
    >
      <div class="modalhead">
        <button title="Back to version history" onClick={props.back}>
          <I n="ArrowLeft" />
        </button>
        <h2>Compare revisions</h2>
        <span class="cmp-release">{release} · Offline</span>
        <div class="spacer" />
        <button
          class="border"
          disabled={!report()}
          onClick={save}
          title="Download report JSON with diagnostics"
        >
          <I n="Download" s={14} /> JSON
        </button>
        <button aria-label="Close" onClick={props.close}>
          <I n="X" />
        </button>
      </div>
      <div class="cmp-controls">
        {version('from')}
        <button title="Swap revisions" onClick={() => pick('from', to())}>
          <I n="GitCompareArrows" />
        </button>
        {version('to')}
        <label>
          Profile
          <select
            value={report()?.url ?? profile()}
            disabled={!choices().length}
            onChange={(e) => select(e.currentTarget.value)}
          >
            <For each={choices()} keyed={(p) => p.url} fallback={<option>{sd().name}</option>}>
              {(p) => (
                <option selected={p().url === (report()?.url ?? profile())} value={p().url}>
                  {p().name} · {p().type}
                </option>
              )}
            </For>
          </select>
        </label>
        <label>
          Test examples
          <select value={cohort()} onChange={(e) => setCohort(e.currentTarget.value)}>
            <option value="both">Both revisions</option>
            <option value="before">Before only</option>
            <option value="after">After only</option>
          </select>
        </label>
      </div>
      <Show when={error()}>
        <div class="cmp-empty" role="alert">
          {error()}{' '}
          <button class="border" onClick={() => refresh((n) => n + 1)}>
            Retry
          </button>
        </div>
      </Show>
      <Show when={!report() && !error()}>
        <div class="cmp-empty" role="status">
          Comparing rules and checking examples…
        </div>
      </Show>
      <Show when={report()} keyed>
        {(r) => (
          <>
            <div class="cmp-meta">
              <code title={r.url}>{r.url}</code>
              <div class="spacer" />
              <span class={r.semantic.changes.some((c) => c.severity === 'breaking') ? 'pink' : 'muted'}>
                {severityCount(r, 'breaking')} breaking
              </span>
              <span class="muted">
                {severityCount(r, 'warning')} warning{severityCount(r, 'warning') === 1 ? '' : 's'}
              </span>
            </div>
            <Show when={notes().length}>
              <details class="cmp-notes" open={notes().length < 3}>
                <summary>
                  Review {notes().length} comparison {notes().length === 1 ? 'note' : 'notes'}
                </summary>
                <For each={notes()}>{(note) => <div>{note}</div>}</For>
              </details>
            </Show>
            <div class="cmp-mobile cmp-tabs">
              <For each={['Rules', 'Examples']}>
                {(t) => (
                  <button aria-pressed={mobile() === t ? 'true' : 'false'} onClick={() => setMobile(t)}>
                    {t}
                  </button>
                )}
              </For>
            </div>
            <div class="cmp-body" data-mobile={mobile()}>
              <Rules report={r} close={props.close} />
              <Impact report={r} />
            </div>
          </>
        )}
      </Show>
      <div class="cmp-footer">
        <I n="GitCompareArrows" s={14} /> FHIR Diff <span>Read-only · Same inputs on both sides</span>
      </div>
    </section>
  )
}
