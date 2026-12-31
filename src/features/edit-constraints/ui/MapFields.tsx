import { createMemo, createSignal, For, Show, untrack } from 'solid-js'
import {
  equivalences,
  relationships,
  sourceRow,
  targetRow,
  mapGroup,
  unmatched,
  translateMap,
  systemFor,
  codeIndex,
} from '../../../entities/terminology/index.ts'
import { type SD } from '../../../shared/fhir/index.ts'
import { I } from '../../../shared/ui/index.ts'

type Editor = { draft: SD; systems: SD[]; r4: boolean; touch: () => void; revision: () => number }

export function MapFields(p: Editor) {
  const r4 = untrack(() => p.r4)
  const rel = r4 ? 'equivalence' : 'relationship'
  const rows = (row: SD, key: string): SD[] => {
    p.revision()
    return [...(row[key] || [])]
  }
  let serial = 0
  function append(row: SD, key: string, value: SD) {
    ;(row[key] ??= []).push(value)
    p.touch()
  }
  function drop(row: SD, key: string, index: number) {
    if (!confirm('Remove this mapping entry from the draft?')) return
    row[key].splice(index, 1)
    p.touch()
  }
  function field(row: SD, key: string, label: string, list?: string) {
    return (
      <label>
        {label}
        <input
          list={list}
          defaultValue={row[key] ?? ''}
          onInput={(e) => {
            const value = e.currentTarget.value
            if (value) row[key] = value
            else delete row[key]
            p.touch()
          }}
        />
      </label>
    )
  }
  function remove(row: SD, key: string, index: () => number, label: string) {
    return (
      <button
        type="button"
        title={'Remove ' + label}
        aria-label={'Remove ' + label}
        onClick={() => drop(row, key, index())}
      >
        <I n="Trash2" s={14} />
      </button>
    )
  }
  function Group(props: { group: SD; index: number }) {
    const g = untrack(() => props.group)
    const prefix = 'map-' + ++serial
    function side(key: string, label: string) {
      const system = createMemo(() => {
        p.revision()
        return systemFor(p.systems, g[key] || '', g[key + 'Version'])
      })
      const options = createMemo(() => [...codeIndex(system()).entries.values()])
      return (
        <div class="tx-list">
          {field(g, key, label + ' system', 'map-systems')}
          <Show when={r4}>{field(g, key + 'Version', label + ' version')}</Show>
          <datalist id={prefix + key}>
            <For each={options()}>{(c) => <option value={c.code}>{c.display || c.code}</option>}</For>
          </datalist>
        </div>
      )
    }
    function toggle(e: SD, i: number) {
      if (
        !unmatched(e) &&
        e.target?.some((t) => t.code || t.display || t.comment) &&
        !confirm('Replace the targets for this code with an explicit unmapped assertion?')
      )
        return
      const next = { ...e }
      if (unmatched(e)) {
        delete next.noMap
        next.target = [targetRow(r4)]
      } else if (r4) next.target = [{ equivalence: 'unmatched' }]
      else {
        delete next.target
        next.noMap = true
      }
      g.element[i] = next
      p.touch()
    }
    return (
      <section class="tx-rules">
        <div class="tx-heading">
          <strong>Group {props.index + 1}</strong>
          {remove(p.draft, 'group', () => props.index, 'group')}
        </div>
        <div class="tx-grid">
          {side('source', 'Source')}
          {side('target', 'Target')}
        </div>
        <For each={rows(g, 'element')}>
          {(e, i) => (
            <div class="tx-rule">
              <div class="tx-heading">
                <strong>Source {i() + 1}</strong>
                <button type="button" class="link" onClick={() => toggle(e, i())}>
                  {unmatched(e) ? 'Map this code' : 'Mark unmapped'}
                </button>
                {remove(g, 'element', i, 'source')}
              </div>
              <div class="tx-grid">
                {field(e, 'code', 'Source code', prefix + 'source')}
                {field(e, 'display', 'Source display')}
              </div>
              <Show when={!unmatched(e)} fallback={<p>No target mapping for this code.</p>}>
                <For each={rows(e, 'target')}>
                  {(t, j) => (
                    <div class="tx-list tx-target">
                      <div class="tx-heading">
                        <label>
                          {r4 ? 'Equivalence' : 'Relationship'}
                          <select
                            value={t[rel]}
                            onChange={(ev) => {
                              t[rel] = ev.currentTarget.value
                              p.touch()
                            }}
                          >
                            <For each={r4 ? equivalences : relationships}>
                              {(name) => <option value={name}>{name}</option>}
                            </For>
                          </select>
                        </label>
                        {remove(e, 'target', j, 'target')}
                      </div>
                      <div class="tx-grid">
                        {field(t, 'code', 'Target code', prefix + 'target')}
                        {field(t, 'display', 'Target display')}
                      </div>
                      {field(t, 'comment', 'Mapping comment')}
                    </div>
                  )}
                </For>
                <button type="button" class="link" onClick={() => append(e, 'target', targetRow(r4))}>
                  Add target
                </button>
              </Show>
            </div>
          )}
        </For>
        <button type="button" class="border" onClick={() => append(g, 'element', sourceRow(r4))}>
          Add source
        </button>
      </section>
    )
  }
  return (
    <>
      <p>
        Map source codes to one or more targets.{' '}
        {r4 ? 'Enter versions separately.' : 'Append |version to pin a system.'}
      </p>
      <datalist id="map-systems">
        <For each={p.systems}>{(s) => <option value={s.url}>{s.title || s.name || s.url}</option>}</For>
      </datalist>
      <For each={rows(p.draft, 'group')}>{(g, i) => <Group group={g} index={i()} />}</For>
      <button type="button" class="border" onClick={() => append(p.draft, 'group', mapGroup(r4))}>
        Add group
      </button>
    </>
  )
}

export function MapPreview(p: { map: SD; systems: SD[] }) {
  const map = untrack(() => p.map)
  const [which, setGroup] = createSignal(0)
  const group = () => map.group[which()]
  const [code, setCode] = createSignal(map.group[0].element[0].code)
  const [language, setLanguage] = createSignal('')
  const results = () =>
    translateMap({ ...map, group: [group()] }, p.systems, group().source, code(), language())
  const langs = new Set<string>()
  for (const s of untrack(() => p.systems))
    for (const c of codeIndex(s).entries.values())
      for (const d of c.designation ?? []) if (d.language) langs.add(d.language)
  return (
    <>
      <label>
        Mapping group
        <select
          value={which().toString()}
          onChange={(e) => {
            const i = Number(e.currentTarget.value)
            setGroup(i)
            setCode(map.group[i].element[0].code)
          }}
        >
          <For each={map.group}>
            {(g, i) => (
              <option value={String(i())}>
                {g.source} → {g.target}
              </option>
            )}
          </For>
        </select>
      </label>
      <div class="tx-grid">
        <label>
          Look up source code
          <input value={code()} list="map-keys" onInput={(e) => setCode(e.currentTarget.value)} />
        </label>
        <datalist id="map-keys">
          <For each={group().element}>{(e) => <option value={e.code}>{e.display || e.code}</option>}</For>
        </datalist>
        <label>
          Display language
          <select
            aria-label="Display language"
            value={language()}
            onChange={(e) => setLanguage(e.currentTarget.value)}
          >
            <option value="">Default</option>
            <For each={[...langs]}>{(l) => <option value={l}>{l}</option>}</For>
          </select>
        </label>
      </div>
      <p>Direct assertions only. Negative relationships do not supply a translation.</p>
      <For each={results()} fallback={<p>No mapping entry.</p>}>
        {(r) => (
          <div class="tx-rule">
            <strong>{r.noMap ? 'Explicitly unmapped' : r.relationship}</strong>
            <code>{r.target}</code>
            <Show when={r.code}>
              <div>
                {r.code} · {r.display}
              </div>
            </Show>
            {r.comment}
          </div>
        )}
      </For>
    </>
  )
}
