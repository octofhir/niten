import { TermEditor } from './TermEditor.tsx'
import { editableTerm, type TermKind } from '../../../entities/terminology/index.ts'
import {
  release,
  sd,
  key,
  base,
  own,
  element,
  edit,
  show,
  txServer,
  setTxServer,
  terms,
  termName,
  preview,
  newSet,
  resources,
  addTerms,
  removeTerm,
  checkCanonical,
} from '../../../entities/workspace/index.ts'
import { createMemo, createSignal, For, Show, untrack } from 'solid-js'
import { I } from '../../../shared/ui/index.ts'
import { type SD, slug } from '../../../shared/fhir/index.ts'
import { entries } from '../../../entities/profile/index.ts'
import { download } from '../../../shared/lib/index.ts'

import './author.css'

const [selectedInvariant, selectInvariant] = createSignal('')
export function editInvariant(invariantKey: string) {
  selectInvariant(invariantKey)
  show('Edit invariant')
}

const binding = 'Value set binding'
const library = 'Terminology'
const create = 'New value set'
const upload = 'Import terminology'
const server = 'Terminology server'
const preset = release === 'R6' ? '' : 'https://tx.fhir.org/' + release.toLowerCase()
const serverMode = () => (!txServer() ? 'local' : txServer() === preset ? 'preset' : 'custom')

function serverUrl(form: FormData) {
  if (form.get('mode') === 'local') return ''
  if (form.get('mode') === 'preset') return preset
  const value = String(form.get('server') || '').trim()
  if (!/^https?:\/\/[^/?#@\\\s]+(?:\/[^?#\\\s]*)?$/i.test(value))
    throw Error('Enter a server URL without credentials, query parameters or fragments.')
  const url = new URL(value)
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    throw Error('Use HTTPS for remote servers. HTTP is allowed only on localhost or loopback.')
  return url.href.replace(/\/+$/, '')
}

function ServerFields() {
  const [mode, change] = createSignal(untrack(serverMode))
  const [custom, address] = createSignal(untrack(() => (serverMode() === 'custom' ? txServer() : '')))
  return (
    <>
      <label>
        Validation mode
        <select name="mode" value={mode()} onChange={(e) => change(e.currentTarget.value)}>
          <option value="local">Local only</option>
          <Show when={preset}>
            <option value="preset">Local + {preset}</option>
          </Show>
          <option value="custom">Local + custom {release} server</option>
        </select>
      </label>
      <Show when={mode() === 'custom'}>
        <label>
          FHIR server URL
          <input
            name="server"
            type="url"
            value={custom()}
            spellcheck={false}
            autocomplete="off"
            onInput={(e) => address(e.currentTarget.value)}
            required
            placeholder="https://example.org/fhir"
          />
        </label>
        <p>Use HTTPS or local HTTP. Omit credentials, query parameters and fragments.</p>
      </Show>
      <Show when={mode() !== 'local'}>
        <div class="author-notice">
          <b>Use synthetic examples only.</b>
          <p>
            For value sets unavailable locally, validation sends the code, system and ValueSet URL and version
            to the selected server.
          </p>
        </div>
      </Show>
      <p>Apply changes for this session. Reloading the editor restores local-only validation.</p>
    </>
  )
}

const strengths = ['example', 'preferred', 'extensible', 'required']

function saveInvariant(form: FormData, current?: SD) {
  const field = (name: string) => String(form.get(name) || '').trim()
  const id = field('key')
  if (!/^[A-Za-z0-9.-]{1,64}$/.test(id))
    throw Error('Use a 1–64 character key with letters, digits, dots or hyphens.')
  if (!field('human') || !field('expression')) throw Error('Provide a message and a FHIRPath expression.')
  const duplicate = (c: SD) => c.key === id
  if (
    base().constraint?.some(duplicate) ||
    entries(sd()).some((e) => !(e.id === key() && current?.key === id) && e.constraint?.some(duplicate))
  ) {
    throw Error('Invariant key ' + id + ' is already in use.')
  }
  const next: SD = {
    ...current,
    key: id,
    severity: field('severity'),
    human: field('human'),
    expression: field('expression'),
  }
  for (const name of ['requirements', 'xpath']) {
    if (field(name)) next[name] = field(name)
    else delete next[name]
  }
  const local = own().constraint || []
  edit({ constraint: current ? local.map((c) => (c.key === current.key ? next : c)) : [...local, next] })
}

function InvariantFields(props: { current?: SD }) {
  return (
    <>
      <div class="two">
        <label>
          Key
          <input name="key" value={props.current?.key || ''} placeholder="pat-1" required />
        </label>
        <label>
          Severity
          <select name="severity" value={props.current?.severity || 'error'}>
            <option>error</option>
            <option>warning</option>
          </select>
        </label>
      </div>
      <label>
        Human-readable message
        <input name="human" value={props.current?.human || ''} required />
      </label>
      <label>
        FHIRPath
        <textarea
          rows={5}
          spellcheck={false}
          name="expression"
          value={props.current?.expression || ''}
          placeholder="$this.exists()"
          required
        />
      </label>
      <p>
        Use <code>$this</code> for the current element or <code>%resource</code> for the containing resource.
      </p>
      <details class="author-more">
        <summary>Requirements and XPath</summary>
        <label>
          Requirements
          <textarea name="requirements" rows={2} value={props.current?.requirements || ''} />
        </label>
        <label>
          XPath
          <textarea name="xpath" rows={2} value={props.current?.xpath || ''} />
        </label>
      </details>
    </>
  )
}

function TermRow(props: { resource: SD; edit: (r: SD) => void; choose?: (r: SD) => void }) {
  const r = () => props.resource
  const info = createMemo(() => preview(r()))
  return (
    <div class="author-row">
      <details>
        <summary>{termName(r())}</summary>
        <div class="author-url">{r().url}</div>
        <For each={info().examples}>{(text) => <div class="author-code">{text}</div>}</For>
        <Show when={info().complex}>
          <p>
            Membership depends on the engine, complete code systems and referenced value sets. The preview
            shows explicit includes before filtering or exclusions.
          </p>
        </Show>
        <Show when={info().count > 5}>
          <p>Showing the first five codes.</p>
        </Show>
        <button
          type="button"
          class="link"
          onClick={() => download(r().resourceType + '-' + (r().id || 'local') + '.json', r())}
        >
          <I n="Download" s={14} /> Download JSON
        </button>
      </details>
      <p>
        {r().resourceType} {r().version ? '· ' + r().version : ''} ·{' '}
        {info().count
          ? info().count + (info().count === 1 ? ' explicit code' : ' explicit codes')
          : 'By reference'}
      </p>
      <div class="author-tools">
        <Show when={editableTerm(r())} fallback={<small>Read only</small>}>
          <button
            type="button"
            aria-label={'Edit ' + termName(r())}
            title="Edit terminology"
            onClick={() => props.edit(r())}
          >
            <I n="SquarePen" s={15} />
          </button>
        </Show>
        <Show when={props.choose && r().resourceType === 'ValueSet'}>
          <button type="button" class="link" onClick={() => props.choose?.(r())}>
            Use
          </button>
        </Show>
        <button
          type="button"
          aria-label={'Remove ' + termName(r())}
          title="Remove"
          onClick={() => removeTerm(r())}
        >
          <I n="Trash2" s={15} />
        </button>
      </div>
    </div>
  )
}

function NewSet() {
  const [name, setName] = createSignal('')
  return (
    <>
      <label>
        Name
        <input
          name="name"
          value={name()}
          onInput={(e) => setName(e.currentTarget.value)}
          placeholder="ClinicStatus"
          required
        />
      </label>
      <label>
        Value set URL
        <input
          name="url"
          placeholder={
            'https://example.org/fhir/ValueSet/' + (slug(name()).replace(/_/g, '-') || 'clinic-status')
          }
        />
      </label>
      <label>
        Code system URI
        <input
          name="system"
          list="local-systems"
          placeholder="https://example.org/fhir/CodeSystem/status"
          required
        />
      </label>
      <datalist id="local-systems">
        <For each={terms().filter((t) => t.resourceType === 'CodeSystem')}>
          {(t) => <option value={t.url}>{termName(t)}</option>}
        </For>
      </datalist>
      <label>
        Codes · one per line
        <textarea
          name="codes"
          spellcheck={false}
          rows={6}
          placeholder={'active | Active\non-hold | On hold'}
          required
        />
      </label>
      <p>
        Use a vertical bar before the optional display text. This creates a draft ValueSet with explicit codes
        from one system.
      </p>
    </>
  )
}

export function AuthorDialog(props: { title: string }) {
  const [editor, openEditor] = createSignal<{ kind: TermKind; original?: SD } | null>(null)
  const origin = untrack(() => props.title)
  const [page, navigate] = createSignal(origin)
  const [error, fail] = createSignal('')
  const [raw, source] = createSignal('')
  const [nameFilter, filter] = createSignal('')
  const current = untrack(() =>
    origin === 'Edit invariant' ? own().constraint?.find((c) => c.key === selectedInvariant()) : undefined
  )
  const original = untrack(() => element().binding)
  const [uri, setUri] = createSignal<string>(original?.valueSet || '')
  const [strength, setStrength] = createSignal(original?.strength || 'required')
  const [description, describe] = createSignal(original?.description || '')
  const validStrengths = () => strengths.filter((_, i) => i >= strengths.indexOf(base().binding?.strength))
  const sets = () => terms().filter((t) => t.resourceType === 'ValueSet')
  const valueSet = () =>
    sets().find((r) => uri() === r.url || (r.version && uri() === r.url + '|' + r.version))
  const visible = () =>
    terms().filter((r) =>
      (termName(r) + ' ' + r.url).toLowerCase().includes(nameFilter().trim().toLowerCase())
    )
  const close = () => show('')
  function go(name: string) {
    fail('')
    filter('')
    source('')
    navigate(name)
  }
  function choose(resource: SD) {
    setUri(resource.url)
    go(binding)
  }
  function back() {
    if (page() === create || page() === upload || page() === server) go(library)
    else if (page() !== origin) go(origin)
    else close()
  }
  async function readFile(e: Event) {
    const file = (e.currentTarget as HTMLInputElement).files?.[0]
    if (!file) return
    try {
      source(await file.text())
      fail('')
    } catch {
      fail('Could not read this file.')
    }
  }
  function submit(e: SubmitEvent) {
    e.preventDefault()
    const form = new FormData(e.currentTarget as HTMLFormElement)
    fail('')
    try {
      if (page() === library) return
      if (page() === server) {
        setTxServer(serverUrl(form))
        go(library)
        return
      }
      if (page() === upload || page() === create) {
        const input = page() === upload ? resources(JSON.parse(raw())) : [newSet(form)]
        addTerms(input)
        if (origin === binding && input.length === 1 && input[0].resourceType === 'ValueSet') choose(input[0])
        else go(library)
        return
      }
      if (page() === binding) {
        const valueSet = uri().trim()
        checkCanonical(valueSet)
        if (!validStrengths().includes(strength())) throw Error('Cannot weaken the inherited binding.')
        const next = { ...original, valueSet, strength: strength(), description: description().trim() }
        if (!next.description) delete next.description
        edit({ binding: next })
      } else {
        if (origin === 'Edit invariant' && !current) throw Error('This invariant is not defined locally.')
        saveInvariant(form, current)
      }
      close()
    } catch (e: any) {
      fail(e.message)
    }
  }
  return (
    <Show
      when={editor()}
      keyed
      fallback={
        <div
          class="overlay"
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) close()
          }}
        >
          <form class="modal author" role="dialog" aria-modal="true" aria-label={page()} onSubmit={submit}>
            <div class="modalhead">
              <h2>{page()}</h2>
              <button type="button" aria-label="Close" onClick={close}>
                <I n="X" />
              </button>
            </div>
            <div class="modalbody scroll">
              <Show when={page().endsWith('invariant') || page() === binding}>
                <div class="author-path">
                  <I n="GitBranch" s={14} />
                  {key()}
                </div>
              </Show>
              <Show when={page().endsWith('invariant')}>
                <InvariantFields current={current} />
              </Show>
              <Show when={page() === binding}>
                <label>
                  Workspace value set
                  <select
                    name="local"
                    value={valueSet()?.url || ''}
                    onChange={(e) => setUri(e.currentTarget.value)}
                  >
                    <option value="">Enter a canonical URL</option>
                    <For each={sets()}>
                      {(t) => (
                        <option value={t.url}>
                          {termName(t)}
                          {t.version ? ' · ' + t.version : ''}
                        </option>
                      )}
                    </For>
                  </select>
                </label>
                <button class="link author-link" type="button" onClick={() => go(library)}>
                  <I n="Database" s={14} />
                  Manage terminology
                </button>
                <label>
                  Canonical URL
                  <input
                    name="vs"
                    value={uri()}
                    onInput={(e) => setUri(e.currentTarget.value)}
                    placeholder="https://example.org/fhir/ValueSet/status"
                    required
                  />
                </label>
                <label>
                  Strength
                  <select
                    name="strength"
                    value={strength()}
                    onChange={(e) => setStrength(e.currentTarget.value)}
                  >
                    <For each={validStrengths()}>{(s) => <option>{s}</option>}</For>
                  </select>
                </label>
                <label>
                  Description
                  <textarea
                    rows={2}
                    name="description"
                    value={description()}
                    onInput={(e) => describe(e.currentTarget.value)}
                  />
                </label>
              </Show>
              <Show when={page() === server}>
                <ServerFields />
              </Show>
              <Show when={page() === library}>
                <p>
                  Local {release} ValueSets, CodeSystems and ConceptMaps. Import codes or an expansion to use them offline.
                </p>
                <button
                  class="lineitem"
                  type="button"
                  aria-label="Terminology server"
                  onClick={() => go(server)}
                >
                  <I n="Settings2" /> Terminology server
                  <span class="spacer" />
                  <span class="ellipsis" title={txServer() || 'Local only'}>
                    {txServer() || 'Local only'}
                  </span>
                  <I n="ChevronRight" />
                </button>
                <div class="author-buttons">
                  <button class="border" type="button" onClick={() => openEditor({ kind: 'CodeSystem' })}>
                    <I n="Plus" />
                    New code system
                  </button>
                  <button class="border" type="button" onClick={() => openEditor({ kind: 'ValueSet' })}>
                    <I n="Plus" />
                    Compose value set
                  </button>
                  <button class="border" type="button" onClick={()=>openEditor({kind:'ConceptMap'})}><I n="GitBranch"/>New concept map</button>
                  <button class="border" type="button" onClick={() => go(create)}>
                    <I n="Plus" />
                    New value set
                  </button>
                  <button class="border" type="button" onClick={() => go(upload)}>
                    <I n="Upload" />
                    Import JSON
                  </button>
                </div>
                <Show
                  when={terms().length}
                  fallback={<div class="empty">No terminology in this workspace.</div>}
                >
                  <input
                    type="search"
                    aria-label="Filter terminology"
                    placeholder="Filter by name or URL"
                    value={nameFilter()}
                    onInput={(e) => filter(e.currentTarget.value)}
                  />
                  <For each={visible()} fallback={<p>No matching resources.</p>}>
                    {(r) => (
                      <TermRow
                        edit={(r) => openEditor({ kind: r.resourceType, original: r })}
                        resource={r}
                        choose={origin === binding ? choose : undefined}
                      />
                    )}
                  </For>
                </Show>
              </Show>
              <Show when={page() === create}>
                <NewSet />
              </Show>
              <Show when={page() === upload}>
                <p>
                  Use a ValueSet with expansion or compose, a CodeSystem with concepts, a direct ConceptMap, or a Bundle of these
                  resources. Filters and exclusions depend on engine support and complete code systems.
                </p>
                <input
                  type="file"
                  accept=".json,application/fhir+json,application/json"
                  aria-label="Terminology file"
                  onChange={readFile}
                />
                <label>
                  FHIR JSON
                  <textarea
                    name="json"
                    value={raw()}
                    onInput={(e) => source(e.currentTarget.value)}
                    rows={10}
                    spellcheck={false}
                    placeholder={'Paste ' + release + ' JSON'}
                    required
                  />
                </label>
              </Show>
            </div>
            <Show when={error()}>
              <div role="alert" class="errorline">
                {error()}
              </div>
            </Show>
            <div class="actions">
              <button type="button" onClick={back}>
                {page() !== origin ? 'Back' : page() === library ? 'Done' : 'Cancel'}
              </button>
              <Show when={page() !== library}>
                <button type="submit" class="primary">
                  {page() === upload ? 'Import' : page() === create ? 'Create' : 'Apply'}
                </button>
              </Show>
            </div>
          </form>
        </div>
      }
    >
      {(state) => (
        <TermEditor
          kind={state.kind}
          original={state.original}
          done={(r) => {
            openEditor(null)
            if (r && origin === binding && r.resourceType === 'ValueSet') choose(r)
            else if (r) go(library)
          }}
        />
      )}
    </Show>
  )
}
