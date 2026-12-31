import { release } from './activeRelease'
import { createMemo, createEffect, createSignal, For, Show } from 'solid-js'
import { I } from './icons'
import {
  api,
  sd,
  all,
  work,
  tree,
  base,
  element,
  key,
  own,
  view,
  setView,
  edit,
  commit,
  active,
  show,
  choose,
  remove,
  bottom,
  setBottom,
  issues,
  results,
  editImpact,
  samples,
  txServer,
  format,
  setFormat,
  toast,
  setDock,
  validate,
  download,
  types,
} from './state'
import { label, last, parent, entries, HL7 } from './model'
import { editInvariant } from './author'
const card = (e: any) => (e?.min ?? 0) + '..' + (e?.max ?? '*')
const typeNames = (e: any) => (e?.type || []).map((t) => t.code)
const textFor = (f: string) =>
  JSON.stringify(f === 'SD JSON' ? active() : results()?.schema, null, 2) ||
  results()?.error ||
  'Compiling schema…'
export function saveAs(f: string) {
  if (f === 'FSH') return show('Export FSH')
  if (f === 'FHIRSchema' && !results()?.schema) {
    toast('Schema unavailable')
    return
  }
  download(
    sd().id + ({ FSH: '.fsh', 'SD JSON': '.json', FHIRSchema: '.fhirschema.json' }[f] || '.txt'),
    textFor(f)
  )
}
function Code(props: { text: string }) {
  const lines = createMemo(() => props.text.split('\n'))
  return (
    <pre>
      <For each={lines()}>
        {(line, i) => (
          <div class="line">
            <em>{i() + 1}</em>
            <code>
              {line.trim().startsWith('//') ? (
                <span class="muted">{line}</span>
              ) : (
                line
                  .split(
                    /("(?:[^"\\]|\\.)*"|^[A-Za-z]+:|\b(?:true|false|MS|only|contains|from|obeys|and|or)\b|\b\d+\.\.[\d*]+|\*|\b\d+\b)/g
                  )
                  .map((token, j, a) =>
                    j % 2 ? (
                      <span
                        class={
                          token.startsWith('"')
                            ? a[j + 1]?.startsWith(':')
                              ? 'blue'
                              : 'green'
                            : token.endsWith(':') || token === '*'
                            ? 'violet'
                            : token === 'MS'
                            ? 'gold'
                            : 'pink'
                        }
                      >
                        {token}
                      </span>
                    ) : (
                      token
                    )
                  )
              )}
            </code>
          </div>
        )}
      </For>
    </pre>
  )
}
export function Preview() {
  const [preview, setPreview] = createSignal('')
  createEffect(
    () =>
      format() === 'FSH'
        ? { url: sd().url, profile: active(), profiles: all(), dependencies: work().dependencies }
        : undefined,
    (request) => {
      if (!request) return
      let stale = false
      setPreview('')
      const timer = setTimeout(async () => {
        const { profile, profiles, dependencies, url } = request
        try {
          const result = await api('fsh/preview', {
            profiles: profiles.map((p) => (p.url === url ? profile : p)),
            dependencies,
            url,
          })
          if (!stale) setPreview(result.text)
        } catch (e: any) {
          if (!stale) setPreview('// Preview unavailable. ' + e.message)
        }
      }, 90)
      return () => {
        stale = true
        clearTimeout(timer)
      }
    }
  )
  const output = () => (format() === 'FSH' ? preview() || '// Preparing FSH…' : textFor(format()))
  return (
    <section class="previewInside">
      <div class="panelhead">
        <span class="section">
          <I n="CodeXml" s={16} />
          Output
        </span>
        <span class="spacer" />
        <span class="green live">
          <i />
          Live
        </span>
        <button
          title="Copy output"
          disabled={format() === 'FHIRSchema' && !results()?.schema}
          onClick={async () => {
            try {
              if (format() === 'FSH') return show('Copy FSH')
              await navigator.clipboard.writeText(textFor(format()))
              toast('Copied ' + format())
            } catch {
              toast('Clipboard unavailable')
            }
          }}
        >
          <I n="Copy" s={15} />
        </button>
        <button
          title="Download current format"
          disabled={format() === 'FHIRSchema' && !results()?.schema}
          onClick={() => saveAs(format())}
        >
          <I n="Download" s={15} />
        </button>
      </div>
      <div class="modes">
        <For each={['FSH', 'SD JSON', 'FHIRSchema']}>
          {(f) => (
            <button class={f === format() ? 'on' : ''} onClick={() => setFormat(f)}>
              {f}
            </button>
          )}
        </For>
      </div>
      <div class="fileline">
        <I n="FileCode2" s={14} />
        {sd().id}
        {format() === 'FSH' ? '.fsh' : format() === 'SD JSON' ? '.json' : '.fhirschema.json'}
        <Show when={format() === 'FSH'}>
          <span class="spacer" />
          <button class="link" onClick={() => show('Export FSH')} title="Check the generated FSH with Maki">
            <I n="FileCheck2" s={14} /> Check FSH
          </button>
        </Show>
      </div>
      <div class="scroll listing">
        <Code text={output()} />
      </div>
      <div class="codefoot">
        <span>{output().trim().split('\n').length} lines</span>
        <span>UTF-8</span>
        <span class="spacer" />
        {format() === 'FSH'
          ? 'FHIR Shorthand'
          : format() === 'SD JSON'
          ? 'StructureDefinition'
          : 'FHIRSchema'}
      </div>
    </section>
  )
}
const changed = (k: string) => Object.hasOwn(own(), k)
function RuleSources() {
  const layers = createMemo(() =>
    tree().chain.flatMap((p) => {
      const rule = entries(p).find((e) => e.id === key())
      if (!rule) return []
      const { id, path, ...values } = rule
      if (!Object.keys(values).length) return []
      const pin = work().dependencies?.[p.url]
      return [{ profile: p.name, source: pin ? pin.name + '#' + pin.version : p.url, values }]
    })
  )
  return (
    <Show when={layers().length}>
      <details class="source-rules trace">
        <summary>Rule sources · {layers().length}</summary>
        <For each={layers()}>
          {(row) => (
            <section>
              <strong>{row.profile}</strong>
              <p>{row.source}</p>
              <pre>{JSON.stringify(row.values, null, 2)}</pre>
            </section>
          )}
        </For>
      </details>
    </Show>
  )
}
function Rules() {
  const limit = (n: string, v: string, el: HTMLInputElement) => {
    const max = v === '*' ? Infinity : Number(v)
    if (
      (n === 'min' && v === '*') ||
      (!/^\d+$/.test(v) && v !== '*') ||
      (n === 'min' && (max < base().min || max > Number(element().max))) ||
      (n === 'max' && (max < element().min || max > Number(base().max)))
    ) {
      toast('Use a range within ' + card(base()))
      el.value = element()[n]
      return
    }
    edit({ [n]: v === String(base()[n]) ? null : n === 'min' ? Number(v) : v })
  }
  return (
    <>
      <Show when={tree().chain.length > 1}>
        <div class="parentline">
          <I n="GitBranch" s={13} /> Extends {tree().chain.at(-2)?.name} · {card(base())}{' '}
          {base().mustSupport ? ' · Must Support' : ''}
        </div>
        <RuleSources />
      </Show>
      <div class="subheading">
        <I n="SlidersHorizontal" s={15} />
        Cardinality
        <span class="spacer" />
        <small>
          Base <code>{card(base())}</code>
        </small>
      </div>
      <div class="two">
        <For each={['min', 'max']}>
          {(n) => (
            <label>
              {n === 'min' ? 'Minimum' : 'Maximum'}
              <input
                aria-label={n}
                class={changed(n) ? 'over' : ''}
                list={n + 'list'}
                value={element()[n]}
                onChange={(e) => limit(n, e.currentTarget.value, e.currentTarget)}
              />
              <datalist id={n + 'list'}>
                <option value="0" />
                <option value="1" />
                <Show when={n === 'max'}>
                  <option value="*" />
                </Show>
              </datalist>
            </label>
          )}
        </For>
      </div>
      <div class="subheading">
        <I n="Tag" s={15} />
        Flags
      </div>
      <div class="flags">
        <label class="check">
          <input
            type="checkbox"
            checked={!!element().mustSupport}
            disabled={!!base().mustSupport}
            onChange={(e) => edit({ mustSupport: e.currentTarget.checked || null })}
          />
          <b class="ms">S</b>Must Support
        </label>
        <label class="check">
          <input type="checkbox" checked={!!element().isModifier} disabled />
          <b class="mod">!</b>Is Modifier
          <I n="Lock" s={12} />
        </label>
      </div>
      <div class="subheading">
        <I n="Layers" s={15} />
        Data type <span class="spacer" />
        <Show
          when={
            typeNames(base()).length > 1 ||
            typeNames(element()).some((t) => ['Reference', 'CodeableReference'].includes(t))
          }
        >
          <button class="link" onClick={() => show('Restrict types')}>
            Restrict types
          </button>
        </Show>
      </div>
      <div class="tags">
        <For each={element().type || []}>
          {(t) => (
            <span class="type">
              <I n="Box" s={14} />
              {t.code}
              <For each={t.profile || t.targetProfile || []}>
                {(v) => <small title={v}>{v.split('/').pop()}</small>}
              </For>
            </span>
          )}
        </For>
        <Show when={element().type?.length === 1 && element().type[0].code !== 'BackboneElement'}>
          <button class="link" onClick={() => show('Fixed or pattern value')}>
            <I n="Plus" s={13} />
            Fixed / pattern
          </button>
        </Show>
      </div>
      <For each={Object.keys(element()).filter((n) => /^(fixed|pattern)[A-Z]/.test(n))}>
        {(n) => (
          <div class="lineitem">
            <code>
              {n} = {JSON.stringify(element()[n])}
            </code>
            <Show when={changed(n)}>
              <button title="Clear value" onClick={() => edit({ [n]: null })}>
                <I n="X" />
              </button>
            </Show>
          </div>
        )}
      </For>
      <div class="subheading">
        <I n="AlignLeft" s={15} />
        Documentation
      </div>
      <For each={['short', 'definition']}>
        {(n) => (
          <label>
            {n === 'short' ? 'Short description' : 'Definition'}
            <textarea
              rows={n === 'short' ? 1 : 3}
              value={element()[n] || ''}
              onChange={(e) =>
                edit({ [n]: e.currentTarget.value === base()[n] ? null : e.currentTarget.value })
              }
            />
          </label>
        )}
      </For>
    </>
  )
}
function Metadata() {
  const source = () => work().dependencies?.[sd().baseDefinition.split('|')[0]]
  return (
    <>
      <div class="subheading">
        Profile details
        <button class="link" disabled={sd().type === 'Extension'} onClick={() => show('New child profile')}>
          <I n="GitBranch" s={14} />
          Derive profile
        </button>
      </div>
      <div class="two">
        <label>
          Name
          <input value={sd().name} readonly />
        </label>
        <label>
          Status
          <select
            value={sd().status}
            onChange={(e) => {
              const status = e.currentTarget.value
              commit((_, p) => (p.status = status))
            }}
          >
            <For each={['draft', 'active', 'retired', 'unknown']}>
              {(v) => <option value={v}>{v}</option>}
            </For>
          </select>
        </label>
      </div>
      <For each={['title', 'version', 'publisher', 'description']}>
        {(n) => (
          <label>
            {n[0].toUpperCase() + n.slice(1)}
            <input
              value={sd()[n] || ''}
              onChange={(e) => {
                const value = e.currentTarget.value
                commit((_, p) => {
                  if (value) p[n] = value
                  else delete p[n]
                })
              }}
            />
          </label>
        )}
      </For>
      <label>
        Canonical URL
        <input value={sd().url} readonly />
      </label>
      <label>
        Extends
        <input readonly value={sd().baseDefinition} />
      </label>
      <Show when={source()}>
        <button class="link" onClick={() => show('Package source')}>
          <I n="Package" s={14} /> {source()?.name}#{source()?.version} · View source
        </button>
      </Show>
    </>
  )
}
function Special() {
  const repeat = () => element().max === '*' || Number(element().max) > 1
  const extensionPath = () =>
    key() === sd().type
      ? sd().type + '.extension'
      : element().type?.[0]?.code === 'Extension'
      ? key()
      : key() + '.extension'
  return (
    <>
      <Show when={view() === 'Binding'}>
        <div class="subheading">Terminology binding</div>
        <p>Constrain the permitted values for coded elements.</p>
        <Show when={element().binding}>
          <label>
            Value set<div class="block">{element().binding.valueSet || element().binding.description}</div>
          </label>
          <label>
            Strength<div class="block">{element().binding.strength}</div>
          </label>
        </Show>
        <Show
          when={typeNames(element()).some((t) =>
            ['code', 'Coding', 'CodeableConcept', 'CodeableReference', 'Quantity', 'string', 'uri'].includes(
              t
            )
          )}
          fallback={<p class="empty">Select a coded element to add a binding.</p>}
        >
          <button class="border" onClick={() => show('Value set binding')}>
            {element().binding ? 'Edit binding' : 'Add binding'}
          </button>
        </Show>
        <Show when={own().binding}>
          <button onClick={() => edit({ binding: null })}>Reset binding</button>
        </Show>
      </Show>
      <Show when={view() === 'Slicing'}>
        <div class="subheading">Slice group</div>
        <p>Differentiate entries of a repeating element using a discriminator.</p>
        <Show when={element().slicing}>
          <div class="block">
            {element().slicing.rules} ·{' '}
            {element()
              .slicing.discriminator?.map((d) => d.type + ' on ' + d.path)
              .join(', ')}
          </div>
        </Show>
        <For each={(tree().children.get(key()) || []).filter((id) => tree().elements.get(id)?.sliceName)}>
          {(id) => (
            <button class="lineitem" onClick={() => choose(id)}>
              <I n="Split" />
              {label(id)} <small>{card(tree().elements.get(id))}</small>
              <I n="ChevronRight" />
            </button>
          )}
        </For>
        <Show
          when={repeat() && key() !== sd().type}
          fallback={<p class="empty">Select a repeating field such as identifier or telecom.</p>}
        >
          <button class="border" onClick={() => show('Add slice')}>
            <I n="Plus" />
            {element().sliceName ? 'Add reslice' : 'Add slice'}
          </button>
        </Show>
      </Show>
      <Show when={view() === 'Extensions'}>
        <div class="subheading">Extensions</div>
        <Show
          when={
            sd().type === 'Extension' &&
            key() === 'Extension' &&
            tree().elements.get('Extension.value[x]')?.max === '0'
          }
        >
          <button class="border" onClick={() => show('Add components')}>
            <I n="Plus" s={14} />
            Add components
          </button>
          <p>Select an existing component to edit its cardinality, binding or value restrictions.</p>
        </Show>
        <p>Attach a reusable extension to this element. Its own definition stays in the workspace.</p>
        <For
          each={tree().ids.filter(
            (k) => k.startsWith(extensionPath() + ':') && parent(k) === extensionPath()
          )}
        >
          {(k) => (
            <button class="lineitem" onClick={() => choose(k)}>
              <I n="Puzzle" />
              {label(k)}
              <I n="ChevronRight" />
            </button>
          )}
        </For>
        <button class="border" onClick={() => show('Add extension')}>
          <I n="Plus" />
          Add extension
        </button>
      </Show>
      <Show when={view() === 'Invariants'}>
        <div class="subheading">FHIRPath invariants</div>
        <p>Examples run against local and inherited FHIRPath rules. Warnings are shown separately.</p>
        <For each={element().constraint || []}>
          {(c) => (
            <div class="block">
              <b>
                {c.key} · {c.severity}
              </b>
              <p>{c.human}</p>
              <code>{c.expression}</code>
              <Show when={own().constraint?.some((x) => x.key === c.key)}>
                <button class="link" onClick={() => editInvariant(c.key)}>
                  Edit
                </button>
                <button
                  onClick={() => {
                    const rest = own().constraint.filter((x) => x.key !== c.key)
                    edit({ constraint: rest.length ? rest : null })
                  }}
                >
                  Remove
                </button>
              </Show>
            </div>
          )}
        </For>
        <button class="border" onClick={() => show('Add invariant')}>
          <I n="Plus" />
          Add invariant
        </button>
      </Show>
    </>
  )
}
export function Inspector() {
  const root = () => key() === sd().type
  const tabs = () =>
    root()
      ? ['Profile', 'Extensions', 'Invariants']
      : ['Rules', 'Binding', 'Slicing', 'Extensions', 'Invariants']
  return (
    <section class="inspector">
      <div class="breadcrumb">
        <button onClick={() => choose(sd().type)}>
          <I n="Box" s={14} />
          {sd().name}
        </button>
        <I n="ChevronRight" s={13} />
        <button onClick={() => choose(sd().type)}>{sd().type}</button>
        <Show when={!root()}>
          <I n="ChevronRight" s={13} />
          <span>{key().slice(sd().type.length + 1)}</span>
        </Show>
      </div>
      <div class="intro">
        <div class="heading">
          <span class="bigicon">
            <I n={root() ? 'Box' : 'Layers'} s={21} />
          </span>
          <h1>{root() ? sd().name : label(key())}</h1>
          <Show when={!root()}>
            <code class="range">{card(element())}</code>
          </Show>
          <Show when={tree().local.has(key())}>
            <span class="override">Override</span>
            <div class="spacer" />
            <button title="Reset element overrides" onClick={() => show('Reset element')}>
              <I n="RotateCcw" s={15} />
              Reset
            </button>
          </Show>
        </div>
        <p>{root() ? sd().title || sd().baseDefinition : element().short || element().definition || key()}</p>
      </div>
      <nav>
        <For each={tabs()}>
          {(v) => (
            <button class={v === view() ? 'active' : ''} onClick={() => setView(v)}>
              {v}
            </button>
          )}
        </For>
      </nav>
      <div class="scroll fields">
        <Show when={view() === 'Rules' && !root()}>
          <Rules />
        </Show>
        <Show when={view() === 'Profile' || (root() && view() === 'Rules')}>
          <Metadata />
        </Show>
        <Special />
      </div>
    </section>
  )
}
function desc(e: any) {
  const b = tree().base(e.id)
  return [
    e.sliceName ? 'Slice' : null,
    e.min != null || e.max != null ? card(b) + ' → ' + card(tree().elements.get(e.id)) : null,
    e.mustSupport ? 'Must Support' : null,
    ...Object.keys(e).filter((n) => !['id', 'path', 'min', 'max', 'sliceName', 'mustSupport'].includes(n)),
  ]
    .filter(Boolean)
    .join('  ·  ')
}
function Diagnostic(props: { issue: any; warning?: boolean }) {
  const path = () => props.issue.path?.join('.') || ''
  // FS1011 points at the containing object because the field doesn't exist.
  // Prefer the missing field only if the current model confirms the rule.
  const missingPath = () => {
    if (props.issue.type !== 'FS1011') return ''
    const name = /^Required element '([a-zA-Z0-9]+(?:\[x\])?)' is missing$/.exec(props.issue.message)?.[1]
    if (!name) return ''
    const full = path() + '.' + name
    return tree().elements.get(full.replace(/\[\d+\]/g, ''))?.min > 0 ? full : ''
  }
  const target = () => {
    const constraint = props.issue['constraint-key']
    const normalized = (missingPath() || path()).replace(/\[\d+\]/g, '')
    const matches =
      constraint && entries(active()).filter((e) => e.constraint?.some((c) => c.key === constraint))
    if (matches?.length === 1) return matches[0].id
    if (tree().elements.has(normalized)) return normalized
    for (const [id, el] of tree().elements) {
      if (
        id.endsWith('[x]') &&
        el.type?.some((t) => id.slice(0, -3) + t.code[0]?.toUpperCase() + t.code.slice(1) === normalized)
      )
        return id
    }
    return ''
  }
  function reveal() {
    const id = target()
    choose(id)
    if (props.issue['constraint-key']) setView('Invariants')
    else if (id !== sd().type && (props.issue.type === 'FS1012' || props.issue.type?.startsWith('VS')))
      setView('Binding')
  }
  return (
    <div class={props.warning ? 'gold' : 'errorline'}>
      <Show when={target()} fallback={path()}>
        <button class="diagnostic-path" title={'Go to ' + target()} onClick={reveal}>
          {missingPath() || path() || target()}
        </button>
      </Show>{' '}
      {props.issue.message || props.issue.type}
    </div>
  )
}
export function Bottom() {
  return (
    <section class="dock">
      <nav>
        <For each={['Changes', 'Checks', 'Examples']}>
          {(v) => (
            <button class={v === bottom() ? 'active' : ''} onClick={() => setBottom(v)}>
              {v}
              <b>
                {v === 'Changes'
                  ? entries(active()).length
                  : v === 'Examples'
                  ? samples().length
                  : issues().length +
                    (results()?.results || []).filter((x) => !x.valid || x.incomplete || x.warnings?.length)
                      .length +
                    (results()?.error ? 1 : 0)}
              </b>
            </button>
          )}
        </For>
        <div class="spacer" />
        <button title="Hide bottom panel" onClick={() => setDock(false)}>
          <I n="X" s={14} />
        </button>
      </nav>
      <div class="scroll">
        <Show when={bottom() === 'Changes'}>
          <For
            each={entries(active())}
            keyed={(e) => e.id}
            fallback={<p class="empty">This profile inherits all rules.</p>}
          >
            {(e) => (
              <button class="diff" onClick={() => choose(e().id)}>
                <I n="SquarePen" s={13} />
                <code>{e().id}</code>
                <span>{desc(e())}</span>
              </button>
            )}
          </For>
        </Show>
        <Show when={bottom() === 'Checks'}>
          <For each={issues()}>
            {(x) => (
              <button class="lineitem pink" onClick={() => choose(x.id)}>
                {x.id} · {x.message}
              </button>
            )}
          </For>
          <Show when={sd().type === 'Extension'}>
            <div class="note">Check attached extensions using examples on the containing profile.</div>
          </Show>
          <div class="note">
            {results()?.error ||
              (!results()
                ? 'Running Rust validator…'
                : release + ' structure · FHIRPath · Required bindings')}
          </div>
          <button class="link" onClick={() => show('Terminology')}>
            {txServer() ? 'Local + ' + txServer() : 'Local terminology'}
          </button>
          <For each={results()?.results || []}>
            {(r, i) => (
              <div class="test">
                <span class={!r.valid ? 'pink' : r.incomplete || r.warnings?.length ? 'gold' : 'green'}>
                  {!r.valid
                    ? '× Failed'
                    : r.incomplete
                    ? 'Incomplete'
                    : r.warnings?.length
                    ? 'With warnings'
                    : '✓ Passed'}
                </span>{' '}
                Example {i() + 1}{' '}
                <Show when={editImpact()[i()]}>
                  <small
                    title="Compared with the same example before the last rule edit"
                    class={r.valid ? 'green' : editImpact()[i()] === 'New failure' ? 'pink' : 'muted'}
                  >
                    · {editImpact()[i()]}{' '}
                  </small>
                </Show>
                <small>
                  {results()?.baseValidity?.[i()] == null
                    ? ''
                    : results().baseValidity[i()]
                    ? r.incomplete
                      ? '· base passed'
                      : r.valid
                      ? '· also passes base'
                      : '· passes base, fails profile'
                    : '· fails base'}
                </small>
                <For each={r.warnings || []}>{(w) => <Diagnostic issue={w} warning />}</For>
                <For each={r.errors}>{(err) => <Diagnostic issue={err} />}</For>
              </div>
            )}
          </For>
        </Show>
        <Show when={bottom() === 'Examples'}>
          <button class="link" onClick={() => show('Edit examples')}>
            <I n="SquarePen" s={15} />
            Edit JSON examples
          </button>
          <For each={samples()}>
            {(s, i) => (
              <div class="test">
                <small>Example {i() + 1}</small> <code>{JSON.stringify(s)}</code>
              </div>
            )}
          </For>
        </Show>
      </div>
    </section>
  )
}
