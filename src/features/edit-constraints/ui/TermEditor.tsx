import { postJson } from '../../../shared/api/index.ts'
import { MapFields, MapPreview } from './MapFields.tsx'
import {
  codeIndex,
  localized,
  systemFor,
  blankTerm,
  flatCodes,
  prepareTerm,
  termId,
  type TermKind,
} from '../../../entities/terminology/index.ts'
import { createSignal, For, Show, untrack } from 'solid-js'
import {
  terms,
  termName,
  validateTerms,
  commit,
  work,
  release,
  fhirVersion,
} from '../../../entities/workspace/index.ts'
import { type SD } from '../../../shared/fhir/index.ts'
import { I } from '../../../shared/ui/index.ts'

import './termEditor.css'

export function TermEditor(props: { kind: TermKind; original?: SD; done: (saved?: SD) => void }) {
  const previous = untrack(() => props.original)
  const workspace = untrack(work)
  const local = untrack(terms)
  const rest = local.filter((r) => r !== previous)
  const systems = rest.filter((r) => r.resourceType === 'CodeSystem')
  const sets = rest.filter((r) => r.resourceType === 'ValueSet')
  const base = workspace.guide?.canonical || 'https://example.org/fhir'
  const t: SD = previous
    ? structuredClone(previous)
    : blankTerm(
        untrack(() => props.kind),
        release === 'R4'
      )
  if (!previous && t.resourceType === 'CodeSystem') t.hierarchyMeaning = 'is-a'
  const map = t.resourceType === 'ConceptMap'
  const cs = t.resourceType === 'CodeSystem'
  t.status ??= 'draft'
  if (cs) t.content ??= 'complete'
  function count(parent: SD, key: string, noun: string) {
    revision()
    const n = key === 'concept' ? flatCodes(parent.concept).length : parent[key]?.length ?? 0
    return n + ' ' + noun + (n === 1 ? '' : 's')
  }
  const content = map ? 'Mappings' : cs ? 'Concepts' : 'Composition'
  const [tab, select] = createSignal('Details')
  const [error, fail] = createSignal('')
  const [revision, bump] = createSignal(0)
  const [members, setMembers] = createSignal<SD[]>([])
  const [locale, setLocale] = createSignal('')
  const [labels, setLabels] = createSignal(new Map<SD, SD[]>())
  const [languages, setLanguages] = createSignal<string[]>([])
  const [total, setTotal] = createSignal(0)
  const [busy, wait] = createSignal(false)
  const [preview, render] = createSignal('')
  function touch() {
    bump((n) => n + 1)
    fail('')
  }
  function rows(parent: SD, key: string): SD[] {
    revision()
    return [...(parent[key] ?? [])]
  }
  function add(parent: SD, key: string, value: SD | string) {
    ;(parent[key] ??= []).push(value)
    touch()
  }
  function remove(parent: SD, key: string, i: number) {
    if (!confirm('Remove this entry and its children from the draft?')) return
    parent[key].splice(i, 1)
    if (
      !parent[key].length &&
      (key === 'designation' || key === 'exclude' || (cs && key === 'concept' && parent !== t))
    )
      delete parent[key]
    touch()
  }
  function write(row: SD, key: string, value: string) {
    if (value === '') delete row[key]
    else row[key] = value
    touch()
  }
  function cancel() {
    if (!revision() || confirm('Discard unsaved terminology changes?')) props.done()
  }
  function collect() {
    const resource = prepareTerm(t, rest, base, previous, release === 'R4')
    validateTerms([resource], rest)
    return resource
  }
  async function expand() {
    const current = revision()
    wait(true)
    try {
      const resource = collect()
      const result = await postJson('check', {
        expand: true,
        fhirVersion,
        url: resource.url,
        profiles: [],
        examples: [],
        terminology: [...rest.filter((r) => r.resourceType !== 'ConceptMap'), resource],
      })
      if (current !== revision()) return
      if (!Array.isArray(result.members)) throw Error('Rebuild the Rust engine to preview expansion.')
      const translations = new Map<SD, SD[]>()
      const langs = new Set<string>()
      const indexes = new Map<string, ReturnType<typeof codeIndex>>()
      for (const m of result.members) {
        const id = m.system + '|' + (m.version || '')
        if (!indexes.has(id)) indexes.set(id, codeIndex(systemFor(systems, m.system, m.version)))
        const candidates = resource.compose.include
          .filter((c) => c.system === m.system && (!c.version || c.version === m.version))
          .flatMap((c) => c.concept ?? [])
          .filter((c) => c.code === m.code)
        const localCode = indexes.get(id)!.get(m.code)
        if (localCode) candidates.push(localCode)
        for (const c of candidates) for (const d of c.designation ?? []) if (d.language) langs.add(d.language)
        translations.set(m, candidates)
      }
      setLocale('')
      setLabels(translations)
      setLanguages([...langs])
      setTotal(result.total)
      setMembers(result.members)
      select('Expansion')
    } catch (e) {
      if (current === revision()) fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  function open(name: string) {
    fail('')
    if (name === 'Expansion') {
      void expand()
      return
    }
    if (name === 'FHIR JSON' || name === 'Lookup') {
      try {
        render(JSON.stringify(collect(), null, 2))
      } catch (e) {
        fail((e as Error).message)
        return
      }
    }
    select(name)
  }
  function save(e: SubmitEvent) {
    e.preventDefault()
    try {
      if (work() !== workspace) throw Error('Workspace changed. Reopen the terminology editor.')
      const resource = collect()
      commit((w) => {
        if (previous) w.terminology[local.indexOf(previous)] = resource
        else w.terminology.push(resource)
      })
      props.done(resource)
    } catch (e) {
      fail((e as Error).message)
    }
  }
  const canonical = () => {
    revision()
    return base.replace(/\/+$/, '') + '/' + t.resourceType + '/' + (termId(t.name) || '…')
  }
  function Field(p: { row: SD; k: string; label: string; hint?: string; list?: string; locked?: boolean }) {
    return (
      <label>
        {p.label}
        <input
          disabled={p.locked}
          list={p.list}
          placeholder={p.hint}
          defaultValue={p.row[p.k] ?? ''}
          onInput={(e) => write(p.row, p.k, e.currentTarget.value)}
        />
      </label>
    )
  }
  function pick(row: SD, key: string, label: string, options: string[]) {
    const current = row[key] ?? ''
    return (
      <label>
        {label}
        <select value={current} onChange={(e) => write(row, key, e.currentTarget.value)}>
          <For each={[...new Set([...options, current])]}>
            {(o) => <option value={o}>{o || 'Unspecified'}</option>}
          </For>
        </select>
      </label>
    )
  }
  function del(row: SD, k: string, index: () => number, label: string) {
    return (
      <button
        type="button"
        aria-label={'Remove ' + label}
        title={'Remove ' + label}
        onClick={() => remove(row, k, index())}
      >
        <I n="Trash2" s={15} />
      </button>
    )
  }
  function Concepts(p: { parent: SD; depth: number }) {
    const system = () => {
      revision()
      return systems.find(
        (s) => s.url === p.parent.system && (!p.parent.version || p.parent.version === s.version)
      )
    }
    const list = 'choices-' + ++serial
    return (
      <div class="tx-list">
        <Show when={!cs && system()} keyed>
          {(s) => (
            <datalist id={list}>
              <For each={flatCodes(s.concept)}>
                {(c) => <option value={c.code}>{c.display || c.code}</option>}
              </For>
            </datalist>
          )}
        </Show>
        <For each={rows(p.parent, 'concept')}>
          {(c, i) => (
            <div class="tx-concept">
              <div class="tx-pair">
                <Field row={c} k="code" label="Code" list={cs ? undefined : list} />
                <Field row={c} k="display" label="Display" />
                {del(p.parent, 'concept', i, 'concept')}
              </div>
              <For each={rows(c, 'designation')}>
                {(d, j) => (
                  <div class="tx-pair">
                    <Field row={d} k="language" label="Language tag" hint="es" />
                    <Field row={d} k="value" label="Designation" hint="Localized display" />
                    {del(c, 'designation', j, 'designation')}
                  </div>
                )}
              </For>
              <button
                type="button"
                class="link"
                onClick={() => add(c, 'designation', { language: '', value: '' })}
              >
                Add designation
              </button>
              <Show when={cs}>
                <Field row={c} k="definition" label="Definition" />
                <Show when={rows(c, 'concept').length > 0}>
                  <Concepts parent={c} depth={p.depth + 1} />
                </Show>
                <button
                  type="button"
                  class="link"
                  disabled={p.depth >= 50}
                  onClick={() => add(c, 'concept', { code: '' })}
                >
                  <I n="GitBranch" s={14} />
                  Add child code
                </button>
              </Show>
            </div>
          )}
        </For>
        <Show when={!p.depth}>
          <button type="button" class="border" onClick={() => add(p.parent, 'concept', { code: '' })}>
            <I n="Plus" />
            Add code
          </button>
        </Show>
      </div>
    )
  }
  let serial = 0
  function Rules(p: { kind: 'include' | 'exclude' }) {
    const compose = t.compose
    const label = p.kind === 'include' ? 'Include' : 'Exclude'
    function append(mode: string) {
      add(
        compose,
        p.kind,
        mode === 'set'
          ? { valueSet: [''] }
          : mode === 'codes'
          ? { system: '', concept: [{ code: '' }] }
          : mode === 'filter'
          ? { system: '', filter: [{ property: 'concept', op: 'is-a', value: '' }] }
          : { system: '' }
      )
    }
    return (
      <section class="tx-rules">
        <div class="tx-heading">
          <strong>{label}</strong>
          <span>{count(compose, p.kind, 'rule')}</span>
        </div>
        <For each={rows(compose, p.kind)}>
          {(part, i) => {
            const hasSystem = !part.valueSet || part.system !== undefined || !!part.concept || !!part.filter
            return (
              <div class="tx-rule">
                <div class="tx-heading">
                  <strong>
                    {label} {i() + 1} ·{' '}
                    {part.filter
                      ? 'Filter'
                      : part.concept
                      ? 'Codes'
                      : part.valueSet
                      ? 'Value set'
                      : 'Entire system'}
                  </strong>
                  {del(compose, p.kind, i, 'rule')}
                </div>
                <Show when={hasSystem}>
                  <div class="tx-system">
                    <Field row={part} k="system" label="System URI" list="tx-systems" />
                    <Field row={part} k="version" label="System version" hint="Any" />
                  </div>
                </Show>
                <Show when={part.valueSet}>
                  <For each={Object.keys(part.valueSet ?? {})}>
                    {(k) => (
                      <label>
                        Value set canonical
                        <input
                          list="tx-sets"
                          defaultValue={part.valueSet[k]}
                          onInput={(e) => {
                            part.valueSet[k] = e.currentTarget.value
                            touch()
                          }}
                        />
                      </label>
                    )}
                  </For>
                </Show>
                <Show when={part.concept}>
                  <Concepts parent={part} depth={0} />
                </Show>
                <Show when={part.filter}>
                  <For each={rows(part, 'filter')}>
                    {(f, j) => (
                      <div class="tx-filter">
                        <Field row={f} k="property" label="Property" />
                        {pick(f, 'op', 'Operator', [
                          '=',
                          'is-a',
                          'descendent-of',
                          'is-not-a',
                          'regex',
                          'in',
                          'not-in',
                          'generalizes',
                          'exists',
                        ])}
                        <Field row={f} k="value" label="Value" />
                        <Show when={rows(part, 'filter').length > 1}>{del(part, 'filter', j, 'filter')}</Show>
                      </div>
                    )}
                  </For>
                  <button
                    class="link"
                    type="button"
                    onClick={() => add(part, 'filter', { property: 'concept', op: 'is-a', value: '' })}
                  >
                    Add filter
                  </button>
                </Show>
              </div>
            )
          }}
        </For>
        <div class="author-buttons">
          <For each={['codes', 'system', 'filter', 'set']}>
            {(mode) => (
              <button class="border" type="button" onClick={() => append(mode)}>
                <I n="Plus" s={14} />
                {label} {mode === 'set' ? 'value set' : mode}
              </button>
            )}
          </For>
        </div>
      </section>
    )
  }
  return (
    <div class="overlay">
      <form
        class="modal author tx-editor"
        role="dialog"
        aria-modal="true"
        aria-label={'Edit ' + t.resourceType}
        onSubmit={save}
      >
        <div class="modalhead">
          <h2>
            {previous ? 'Edit' : 'New'} {t.resourceType}
          </h2>
          <small>{release} · Local draft</small>
          <button type="button" aria-label="Close" onClick={cancel}>
            <I n="X" />
          </button>
        </div>
        <div class="ig-tabs">
          <For each={['Details', content, ...(map ? ['Lookup'] : cs ? [] : ['Expansion']), 'FHIR JSON']}>
            {(name) => (
              <button
                type="button"
                disabled={busy()}
                aria-pressed={tab() === name ? 'true' : 'false'}
                onClick={() => open(name)}
              >
                {name}
              </button>
            )}
          </For>
        </div>
        <div class="modalbody scroll">
          <Show when={tab() === 'Details'}>
            <div class="tx-grid">
              <Field
                row={t}
                k="name"
                label="Name"
                hint={map ? 'VisitMapping' : cs ? 'VisitCodes' : 'VisitModes'}
              />
              <Field row={t} k="title" label="Title" />
              <Field row={t} k="version" label="Version" hint="1.0.0" />
              {pick(t, 'status', 'Status', ['draft', 'active', 'retired', 'unknown'])}
            </div>
            <Field row={t} k="language" label="Resource language" hint="en, fr, pt-BR…" />
            <Field row={t} k="url" label="Canonical URL" locked={!!previous} hint={canonical()} />
            <label>
              Description
              <textarea
                rows={3}
                defaultValue={t.description ?? ''}
                onInput={(e) => write(t, 'description', e.currentTarget.value)}
              />
            </label>
            <Show when={cs}>
              <div class="tx-grid">
                {pick(t, 'content', 'Content', ['complete', 'fragment'])}
                {pick(t, 'hierarchyMeaning', 'Hierarchy meaning', [
                  '',
                  'is-a',
                  'part-of',
                  'grouped-by',
                  'classified-with',
                ])}
              </div>
              <label class="guide-term">
                <input
                  type="checkbox"
                  defaultChecked={t.caseSensitive === true}
                  onChange={(e) => {
                    t.caseSensitive = e.currentTarget.checked
                    touch()
                  }}
                />{' '}
                Case sensitive
              </label>
            </Show>
            <p>
              Canonical URLs stay fixed after creation. Save to update this workspace and its revision
              history.
            </p>
          </Show>
          <Show when={tab() === 'Mappings'}>
            <MapFields draft={t} systems={systems} touch={touch} revision={revision} r4={release === 'R4'} />
          </Show>
          <Show when={tab() === 'Lookup'}>
            <MapPreview map={JSON.parse(preview())} systems={systems} />
          </Show>
          <Show when={!map && tab() === content}>
            <Show
              when={cs}
              fallback={
                <>
                  <datalist id="tx-systems">
                    <For each={systems}>{(r) => <option value={r.url}>{termName(r)}</option>}</For>
                  </datalist>
                  <datalist id="tx-sets">
                    <For each={sets}>{(r) => <option value={r.url}>{termName(r)}</option>}</For>
                  </datalist>
                  <p>
                    Combine inclusion rules, then subtract exclusions. Multiple filters in one rule must all
                    match. Filter evaluation depends on the terminology service.
                  </p>
                  <Rules kind="include" />
                  <Rules kind="exclude" />
                </>
              }
            >
              <div class="tx-heading">
                <strong>Concept tree</strong>
                <span>{count(t, 'concept', 'code')}</span>
              </div>
              <Concepts parent={t} depth={0} />
            </Show>
          </Show>
          <Show when={busy()}>
            <p role="status">Expanding locally…</p>
          </Show>
          <Show when={tab() === 'Expansion'}>
            <div class="tx-heading">
              <strong>
                Local expansion · {total()} {total() === 1 ? 'code' : 'codes'}
              </strong>
              <span>Offline</span>
            </div>
            <p>
              Preview only. Uses local terminology and embedded definitions.{' '}
              {total() > 500 ? 'Showing the first 500 entries.' : ''}
            </p>
            <Show when={languages().length}>
              <label>
                Display language
                <select
                  aria-label="Display language"
                  value={locale()}
                  onChange={(e) => setLocale(e.currentTarget.value)}
                >
                  <option value="">Default</option>
                  <For each={languages()}>{(l) => <option value={l}>{l}</option>}</For>
                </select>
              </label>
            </Show>
            <For each={members()}>
              {(m) => (
                <div class="tx-rule">
                  <div class="tx-heading">
                    <strong>{m.code}</strong>
                    <span>
                      {labels()
                        .get(m)
                        ?.map((c) => localized(c, locale()))
                        .find(Boolean) || m.display}
                    </span>
                  </div>
                  <code>
                    {m.system}
                    {m.version ? ' | ' + m.version : ''}
                  </code>
                  <Show when={m.abstract || m.inactive}>
                    <span>
                      {m.abstract ? 'Abstract ' : ''}
                      {m.inactive ? 'Inactive' : ''}
                    </span>
                  </Show>
                </div>
              )}
            </For>
          </Show>
          <Show when={tab() === 'FHIR JSON'}>
            <pre class="tx-json">{preview()}</pre>
          </Show>
        </div>
        <Show when={error()}>
          <div role="alert" class="errorline">
            {error()}
          </div>
        </Show>
        <div class="actions">
          <button type="button" onClick={cancel}>
            Cancel
          </button>
          <Show when={tab() === 'Details'}>
            <button type="button" class="border" onClick={() => open(content)}>
              Edit {content.toLowerCase()}
            </button>
          </Show>
          <button type="submit" class="primary">
            Save {t.resourceType}
          </button>
        </div>
      </form>
    </div>
  )
}
