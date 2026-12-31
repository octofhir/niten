import { FolderBar } from './folder'
import { folder, project } from './folderSession'
import { fhirVersion, release, packageName } from './activeRelease'
import { createSignal, createMemo, For, Show } from 'solid-js'
import { render } from '@solidjs/web'
import { I } from './icons'
import {
  work,
  sd,
  all,
  authored,
  url,
  tabs,
  setTabs,
  counts,
  historyEdit,
  show,
  dialog,
  focusProfile,
  validate,
  validation,
  txServer,
  left,
  setLeft,
  right,
  setRight,
  dock,
  setDock,
  query,
  setQuery,
  only,
  setOnly,
  open,
  collapse,
  core,
  toggle,
  tree,
  key,
  choose,
  active,
  issues,
  results,
  message,
  view,
  element,
  mobile,
  setMobile,
} from './state'
import { label, parent, entries } from './model'
import { explorerRows, searchTree } from './explorer'
import { Inspector, Bottom, Preview } from './panels'
import { SaveButton, Versions } from './versions'
import { Dialogs } from './dialogs'
import './style.css'
const icon = (p: any) =>
  p.type === 'Extension'
    ? 'Puzzle'
    : p.type === 'Observation'
    ? 'Activity'
    : p.type === 'Patient'
    ? 'UserRound'
    : 'Box'
const checkStatus = createMemo(() => {
  const data = results()
  const rows = data?.results || []
  const note = (text: string) => ({ color: 'gold', text })
  if (issues().length) return note(issues().length + ' issues')
  if (data?.error) return note('Engine error')
  if (!data) return { color: '', text: 'Compiling…' }
  if (rows.some((r: any) => !r.valid)) return note('Example failed')
  if (rows.some((r: any) => r.incomplete)) return note('Incomplete checks')
  if (rows.some((r: any) => r.warnings?.length)) return note('With warnings')
  return { color: 'green', text: rows.length ? 'Examples passed' : 'Schema ready' }
})
function Header() {
  return (
    <header>
      <div class="brand">
        <svg width="30" height="30" viewBox="0 0 32 32">
          <path fill="#9985fc" d="M2 7l8-4v22l-8 4z" />
          <path fill="#c8b9ff" d="M10 3l12 13v13L10 16z" />
          <path fill="#7962ef" d="M22 7l8-4v22l-8 4z" />
        </svg>
        Niten
      </div>
      <span class="slash">/</span>
      <button class="workspace" onClick={() => show('Workspace')}>
        <I n="FolderOpen" />
        <span>{folder()?.title || work().guide?.title || 'Clinical Core'}</span>
        <I n="ChevronDown" s={13} />
      </button>
      <button class="version" disabled={!!project} title={project ? "FHIR version from the guide" : "Switch FHIR release"} onClick={() => show('FHIR release')}>
        {release}
        <I n="ChevronDown" s={11} />
      </button>
      <div class="spacer" />
      <SaveButton />
      <div class="history">
        <button title="Undo (⌘ Z)" disabled={!counts()[0]} onClick={() => historyEdit()}>
          <I n="Undo2" />
        </button>
        <button title="Redo (⌘ ⇧ Z)" disabled={!counts()[1]} onClick={() => historyEdit(true)}>
          <I n="Redo2" />
        </button>
      </div>
      <button
        class={'tx-switch ' + (txServer() ? 'gold' : 'border')}
        aria-label={txServer() ? 'Remote terminology' : 'Terminology'}
        title={txServer() || 'Manage value sets and code systems'}
        onClick={() => show('Terminology')}
      >
        <I n="Database" s={14} />
        <span>{txServer() ? 'Remote terminology' : 'Terminology'}</span>
      </button>
      <button class="border" onClick={validate}>
        <I n="Play" s={14} />
        Validate
      </button>
      <button class="primary" onClick={() => show('Export')}>
        <I n="Download" s={15} />
        Export
        <I n="ChevronDown" s={13} />
      </button>
    </header>
  )
}
function Tabs() {
  return (
    <div class="tabs">
      <div class="tablist">
        <For each={tabs().filter((t) => all().some((x) => x.url === t))}>
          {(t) => {
            const p = () => all().find((x) => x.url === t)
            return (
              <div class={'tab ' + (url() === t ? 'active' : '')}>
                <button onClick={() => focusProfile(p()!)}>
                  <I n={icon(p() || {})} s={15} />
                  {p()?.name}
                </button>
                <Show when={tabs().length > 1}>
                  <button
                    aria-label="Close tab"
                    onClick={() => {
                      const rest = tabs().filter((v) => v !== t)
                      setTabs(rest)
                      if (t === url()) focusProfile(all().find((x) => x.url === rest[rest.length - 1])!)
                    }}
                  >
                    <I n="X" s={13} />
                  </button>
                </Show>
              </div>
            )
          }}
        </For>
        <button title="New profile" onClick={() => show('New profile')}>
          <I n="Plus" />
        </button>
      </div>
      <div class="layoutbuttons">
        <button title="Toggle explorer" class={left() ? 'lit' : ''} onClick={() => setLeft(!left())}>
          <I n="PanelLeft" />
        </button>
        <button title="Toggle bottom panel" class={dock() ? 'lit' : ''} onClick={() => setDock(!dock())}>
          <I n="PanelBottom" />
        </button>
        <button title="Toggle preview" class={right() ? 'lit' : ''} onClick={() => setRight(!right())}>
          <I n="PanelRight" />
        </button>
      </div>
    </div>
  )
}
function Explorer() {
  const [project, expand] = createSignal(true)
  const searching = createMemo(() => !!query().trim() && !only())
  const filtered = () => !!query().trim() || only()
  const index = createMemo(() => searching() ? searchTree(tree(), sd(), all(), core) : tree())
  const rows = createMemo(() => explorerRows(index(), open(), query(), only()))
  const tabStop = createMemo(() => {
    const { ids, first } = rows()
    return ids.includes(key()) ? key() : first || ids[0]
  })
  let list!: HTMLDivElement
  function focusRow(id: string) {
    const i = rows().ids.indexOf(id)
    if (i >= 0) list.querySelectorAll<HTMLButtonElement>('.treeitem')[i]?.focus()
  }
  function navigate(e: KeyboardEvent, id: string) {
    const { ids, expanded } = rows()
    const i = ids.indexOf(id)
    switch (e.key) {
      case 'ArrowDown':
        focusRow(ids[i + 1])
        break
      case 'ArrowUp':
        focusRow(ids[i - 1])
        break
      case 'Home':
        focusRow(ids[0])
        break
      case 'End':
        focusRow(ids[ids.length - 1])
        break
      case 'ArrowLeft':
        if (!filtered() && expanded.has(id)) collapse(id)
        else focusRow(parent(id))
        break
      case 'ArrowRight':
        if (expanded.has(id) && ids[i + 1] && parent(ids[i + 1]) === id) focusRow(ids[i + 1])
        else if (!filtered() && index().canExpand(id)) toggle(id)
        break
      default: return
    }
    e.preventDefault()
  }
  return (
    <aside>
      <div class="panelhead">
        <button class="section" onClick={() => expand(!project())}>
          <I n="ChevronDown" s={14} />
          Explorer
        </button>
        <div class="spacer" />
        <button title="Open IG folder" onClick={() => show('Open IG folder')}>
          <I n="FolderOpen" s={15} />
        </button>
        <button title="Browse packages" onClick={() => show('Packages')}>
          <I n="Package" s={15} />
        </button>
        <button title="Import" onClick={() => show('Import')}>
          <I n="Upload" s={15} />
        </button>
        <button title="New profile" onClick={() => show('New profile')}>
          <I n="FilePlus2" s={16} />
        </button>
      </div>
      <Show when={project()}>
        <div class="files">
          <For each={authored()} keyed={(p) => p.url}>
            {(p) => (
              <button class={sd().url === p().url ? 'file chosen' : 'file'} onClick={() => focusProfile(p())}>
                <span class={p().type === 'Extension' ? 'gold' : 'violet'}>
                  <I n={icon(p())} s={15} />
                </span>
                {p().name}
                <small>{p().type}</small>
              </button>
            )}
          </For>
        </div>
      </Show>
      <div class="panelhead">
        <span class="section">Elements</span>
        <div class="spacer" />
        <button
          title="Only changed elements"
          aria-pressed={only() ? 'true' : 'false'}
          class={only() ? 'violet' : ''}
          onClick={() => setOnly(!only())}
        >
          <I n="Filter" s={14} />
        </button>
        <button title="Collapse children" disabled={filtered()} onClick={() => collapse()}>
          <I n="ChevronsDownUp" s={15} />
        </button>
      </div>
      <div class="finder">
        <I n="Search" s={15} />
        <input
          id="search"
          aria-label="Find element"
          placeholder="Find element…"
          onKeyDown={(e) => {
            if (e.isComposing) return
            if (e.key === 'Escape') setQuery('')
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              focusRow(rows().first || rows().ids[0])
            }
            if (e.key === 'Enter' && rows().first) {
              choose(rows().first)
              requestAnimationFrame(() => focusRow(key()))
            }
          }}
          value={query()}
          onInput={(e) => setQuery(e.currentTarget.value)}
        />
        <button
          aria-label={query() ? 'Clear search' : 'Focus search'}
          onClick={() => {
            setQuery('')
            document.getElementById('search')?.focus()
          }}
        >
          {query() ? '×' : '/'}
        </button>
      </div>
      <div class="tree scroll" ref={list}>
        <For each={rows().ids} fallback={<p class="empty">No matching elements</p>}>
          {(id) => {
            const e = () => index().elements.get(id)!
            const root = !id.includes('.')
            const depth = id.split(/[.:/]/).length - 1
            const expandable = () => filtered() ? rows().expanded.has(id) : index().canExpand(id)
            const expanded = () => rows().expanded.has(id)
            const edited = () => tree().local.has(id)
            return (
              <div
                id={key() === id ? 'selected-element' : undefined}
                class={'row ' + (key() === id ? 'selected ' : '') + (root ? 'root' : '')}
                style={{ 'padding-left': 8 + depth * 14 + 'px' }}
              >
                <button
                  class="caret"
                  title="Expand or collapse"
                  tabindex={-1}
                  disabled={filtered() || !expandable()}
                  onClick={() => toggle(id)}
                >
                  <Show when={expandable()}>
                    <span class={expanded() ? 'rotated' : ''}>
                      <I n="ChevronRight" s={13} />
                    </span>
                  </Show>
                </button>
                <button
                  class="treeitem"
                  title={id}
                  aria-current={key() === id ? 'true' : undefined}
                  aria-expanded={expandable() ? (expanded() ? 'true' : 'false') : undefined}
                  tabindex={tabStop() === id ? 0 : -1}
                  onKeyDown={(e) => navigate(e, id)}
                  onClick={() => choose(id)}
                  onDblClick={() => !filtered() && expandable() && toggle(id)}
                >
                  <span
                    class={
                      root
                        ? 'violet'
                        : e()?.sliceName
                        ? 'gold'
                        : e()?.type?.[0]?.code === 'Extension'
                        ? 'gold'
                        : expandable()
                        ? 'blue'
                        : 'muted'
                    }
                  >
                    <I
                      n={
                        root
                          ? 'Box'
                          : e()?.sliceName
                          ? 'Split'
                          : e()?.type?.[0]?.code === 'Extension'
                          ? 'Puzzle'
                          : expandable()
                          ? 'Layers'
                          : 'Binary'
                      }
                      s={14}
                    />
                  </span>
                  <span class="ellipsis">{label(id)}</span>
                  <Show when={e()?.mustSupport}>
                    <b class="ms" title="Must Support">
                      S
                    </b>
                  </Show>
                  <small>{root ? '' : e()?.min + '..' + e()?.max}</small>
                  <i class={edited() ? 'dot' : ''} />
                </button>
              </div>
            )
          }}
        </For>
      </div>
      <button class="newext" onClick={() => show('Add extension')}>
        <I n="Puzzle" s={15} />
        Add extension
        <I n="Plus" s={14} />
      </button>
    </aside>
  )
}
function Resizer(p: { edge: string }) {
  return (
    <div
      class={'resize ' + p.edge}
      onPointerDown={(e) => {
        const el = e.currentTarget
        el.setPointerCapture(e.pointerId)
        el.onpointermove = (ev) => {
          const d =
            p.edge === 'bottom'
              ? innerHeight - ev.clientY - 25
              : p.edge === 'left'
              ? ev.clientX
              : innerWidth - ev.clientX
          const max = p.edge === 'bottom' ? innerHeight * 0.5 : innerWidth * (p.edge === 'left' ? 0.34 : 0.47)
          document.documentElement.style.setProperty(
            '--' + p.edge,
            Math.max(p.edge === 'bottom' ? 130 : 205, Math.min(max, d)) + 'px'
          )
        }
        el.onlostpointercapture = () => {
          el.onpointermove = null
        }
      }}
      onDblClick={() => document.documentElement.style.removeProperty('--' + p.edge)}
    />
  )
}
function App() {
  validation()
  window.addEventListener('keydown', (e) => {
    if (document.querySelector('.package-dialog[inert]')) return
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
  })
  return (
    <div class="app" data-mobile={mobile()}>
      <Header />
      <Tabs />
      {project && <FolderBar />}
      <div class="mobile">
        <For each={['Explorer', 'Design', 'Preview']}>
          {(v) => (
            <button
              class={mobile() === v ? 'violet' : ''}
              onClick={() => {
                if (v === 'Explorer') setLeft(true)
                setMobile(v)
              }}
            >
              {v}
            </button>
          )}
        </For>
      </div>
      <div class="body">
        <div class={'side ' + (!left() ? 'hide' : '')}>
          <Explorer />
          <Resizer edge="left" />
        </div>
        <main>
          <Inspector />
          <Show when={dock()}>
            <Resizer edge="bottom" />
            <Bottom />
          </Show>
        </main>
        <div class={'preview ' + (!right() ? 'hide' : '')}>
          <Resizer edge="right" />
          <Preview />
        </div>
      </div>
      <footer>
        <span>
          <I n="GitBranch" s={13} />
          Local workspace
        </span>
        <span>
          <I n="Package" s={13} />
          {packageName} · {fhirVersion}
        </span>
        <div class="spacer" />
        <span>{entries(active()).length} overrides</span>
        <button onClick={validate}>
          <span class={checkStatus().color}>
            <I n="ShieldCheck" s={14} />
            {checkStatus().text}
          </span>
        </button>
      </footer>
      <Show when={dialog()}>
        <Show when={dialog() === 'Version history'} fallback={<Dialogs />}>
          <Versions />
        </Show>
      </Show>
      <Show when={message()}>
        <div role="status" class="toast">
          {message()}
        </div>
      </Show>
    </div>
  )
}
render(() => <App />, document.getElementById('app')!)
