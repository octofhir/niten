import { createEffect, createMemo, createSignal, For, Show } from 'solid-js'
import { I } from '../../../shared/ui/index.ts'
import {
  label,
  parent,
  explorerRows,
  filterIndex,
  filterOptions,
  pathTree,
  searchPath,
  searchTree,
  type Filter,
} from '../../../entities/profile/index.ts'
import {
  all,
  sd,
  key,
  tree,
  open,
  toggle,
  collapse,
  choose,
  query,
  setQuery,
  filters,
  setFilters,
  clearSearch,
  core,
  findings,
  results,
  left,
  mobile,
  setBottom,
  setDock,
} from '../../../entities/workspace/index.ts'
import { windowRows } from '../../../shared/lib/index.ts'

export function ElementExplorer() {
  const [menu, showMenu] = createSignal(false)
  const [list, setList] = createSignal<HTMLDivElement>()
  const [cursor, setCursor] = createSignal('')
  let picker!: HTMLDivElement, trigger!: HTMLButtonElement, input!: HTMLInputElement
  const text = () => query().trim()
  const filtered = () => !!text() || !!filters().length
  // Keep the expensive one-layer search projection across keystrokes, but
  // never use it for browsing, issue links or an exact existing slice path.
  const projection = createMemo(() => searchTree(tree(), sd(), all(), core))
  const index = createMemo(() => {
    const t = tree()
    if (!text() || filters().some((f) => ['local', 'inherited', 'issues', 'slices'].includes(f))) return t
    const path = searchPath(text())
    if (path.includes('.')) {
      const id = path.startsWith(sd().type + '.') ? path : sd().type + '.' + path
      if (t.elements.has(id)) return t
      const branch = pathTree(t, sd(), all(), core, open(), path)
      if (branch.elements.has(id)) return branch
    }
    return projection()
  })
  const counts = createMemo(() => filterIndex(tree(), findings()))
  const rows = createMemo(() => {
    const t = index()
    const sets = filters().length ? (t === tree() ? counts() : filterIndex(t, findings())) : undefined
    return explorerRows(t, open(), query(), filters(), sets)
  })
  const ids = () => rows().ids
  const matches = () => rows().matches
  function showChecks(id: string) {
    choose(id, sd(), 'tree')
    setBottom('Checks')
    setDock(true)
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>('.dock [data-issue="' + CSS.escape(id) + '"]')
        ?.scrollIntoView({ block: 'nearest' })
    )
  }
  const position = createMemo(() => matches().indexOf(key()))
  const matchLabel = createMemo(() => {
    const n = matches().length
    if (n === 1) return '1 match'
    const total = n.toLocaleString('en') + ' matches'
    return position() < 0 ? total : (position() + 1).toLocaleString('en') + ' of ' + total
  })
  const [rowHeight, setHeight] = createSignal(29)
  createEffect(
    () => list(),
    (el) => {
      if (!el) return
      const mobileSize = window.matchMedia('(max-width: 659px)')
      const measure = () => setHeight(mobileSize.matches ? 33 : 29)
      measure()
      mobileSize.addEventListener('change', measure)
      return () => mobileSize.removeEventListener('change', measure)
    }
  )
  const viewport = windowRows(list, () => ids().length, rowHeight)
  const visible = createMemo(() => ids().slice(viewport.start(), viewport.end()))
  const tabStop = createMemo(() => {
    const shown = visible()
    return [cursor(), key(), rows().first].find((id) => shown.includes(id)) || shown[0]
  })
  function closeMenu() {
    showMenu(false)
    trigger.focus()
  }
  createEffect(menu, (active) => {
    if (!active) return
    function outside(e: Event) {
      if (!picker.contains(e.target as Node)) showMenu(false)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
    }
  })
  function changeFilter(option: Filter) {
    setFilters((old) => (old.includes(option) ? old.filter((f) => f !== option) : [...old, option]))
  }
  function reset() {
    clearSearch()
    showMenu(false)
  }
  function jump(direction: number) {
    const items = matches()
    if (!items.length) return
    const target =
      position() === -1
        ? direction === 1
          ? rows().first
          : items[items.length - 1]
        : items[(position() + direction + items.length) % items.length]
    choose(target, sd(), 'tree')
  }
  let previousSearch = '',
    previousKey = ''
  createEffect(
    () => ({
      data: rows(),
      selected: key(),
      search: [text(), ...filters()].join('|'),
      shown: left(),
      mode: mobile(),
    }),
    ({ data, selected, search, shown }) => {
      const changed = search !== previousSearch
      const picked = previousKey !== selected
      previousKey = selected
      previousSearch = search
      if (changed || picked) setCursor('')
      if (!shown) return
      const target = changed && search.length ? data.first : selected
      const i = data.ids.indexOf(target)
      if (i >= 0) viewport.reveal(i)
      else if (changed && list()) {
        list()!.scrollTop = 0
        viewport.onScroll()
      }
    }
  )
  function focusRow(id?: string) {
    if (!id) return
    const i = ids().indexOf(id)
    if (i < 0) return
    viewport.reveal(i)
    setCursor(id)
    const focus = () => {
      const el = list()?.querySelector<HTMLButtonElement>('.treeitem[title="' + CSS.escape(id) + '"]')
      el?.focus({ preventScroll: true })
      return !!el
    }
    if (!focus()) requestAnimationFrame(focus)
  }
  function navigate(e: KeyboardEvent, id: string) {
    const { ids, expanded } = rows()
    const i = ids.indexOf(id)
    const page = Math.max(1, Math.floor(viewport.height() / rowHeight()) - 1)
    switch (e.key) {
      case 'PageDown':
        focusRow(ids[Math.min(ids.length - 1, i + page)])
        break
      case 'PageUp':
        focusRow(ids[Math.max(0, i - page)])
        break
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
      case 'Escape':
        if (!filtered()) return
        reset()
        input.focus()
        break
      default:
        return
    }
    e.preventDefault()
  }
  function find(e: KeyboardEvent) {
    if (e.isComposing) return
    if (e.key === 'Escape') {
      if (query()) setQuery('')
      else reset()
    } else if (e.key === 'ArrowDown') focusRow(rows().first || ids()[0])
    else if (e.key === 'ArrowUp') focusRow(matches().at(-1) || ids().at(-1))
    else if (e.key === 'Enter' && rows().first) {
      choose(rows().first, sd(), 'enter')
      requestAnimationFrame(() => focusRow(key()))
    } else return
    e.preventDefault()
  }
  return (
    <>
      <div class="panelhead element-tools">
        <span class="section">Elements</span>
        <div class="spacer" />
        <div
          class="filter-picker"
          ref={picker}
          onKeyDown={(e) => {
            if (menu() && e.key === 'Escape') {
              e.preventDefault()
              closeMenu()
            }
          }}
        >
          <button
            ref={trigger}
            class={'filter-toggle ' + (filters().length ? 'enabled' : '')}
            aria-expanded={menu() ? 'true' : 'false'}
            aria-label="Element filters"
            onClick={() => showMenu(!menu())}
          >
            <I n="SlidersHorizontal" s={13} /> Filters
            <Show when={filters().length}>
              <b>{filters().length}</b>
            </Show>
          </button>
          <Show when={menu()}>
            <div role="group" aria-label="Filter elements" class="filter-options">
              <div>
                <b>Match all selected</b>
                <button class="link" disabled={!filters().length} onClick={() => setFilters([])}>
                  Clear
                </button>
              </div>
              <For each={filterOptions}>
                {([id, name, info, icon]) => (
                  <button
                    aria-label={name}
                    aria-pressed={filters().includes(id) ? 'true' : 'false'}
                    onClick={() => changeFilter(id)}
                  >
                    <I n={icon} s={15} />
                    <span>
                      {name}
                      <small>{info}</small>
                    </span>
                    <Show when={filters().includes(id)} fallback={<b>{counts()[id].size}</b>}>
                      <I n="Check" />
                    </Show>
                  </button>
                )}
              </For>
              <button class="border" onClick={closeMenu}>
                Done
              </button>
            </div>
          </Show>
        </div>
        <button title="Collapse children" disabled={filtered()} onClick={() => collapse()}>
          <I n="ChevronsDownUp" s={15} />
        </button>
      </div>
      <div class="finder">
        <I n="Search" s={15} />
        <input
          ref={input}
          type="text"
          id="search"
          aria-label="Find element"
          placeholder="Find element, slice or path…"
          onKeyDown={find}
          value={query()}
          onInput={(e) => setQuery(e.currentTarget.value)}
        />
        <button
          aria-label={query() ? 'Clear search' : 'Focus search'}
          onClick={() => {
            setQuery('')
            input.focus()
          }}
        >
          {query() ? '×' : '/'}
        </button>
      </div>
      <div class="quick-filters">
        <For
          each={filterOptions.filter(
            ([id]) =>
              filters().includes(id) ||
              ['local', 'support'].includes(id) ||
              (id === 'slices' && !!counts().slices.size)
          )}
        >
          {([id, name]) => (
            <button
              class={'quick-' + id}
              onClick={() => changeFilter(id)}
              aria-label={filters().includes(id) ? 'Remove ' + name + ' filter' : 'Filter by ' + name}
              title={id === 'local' ? 'Only changed elements' : 'Filter by ' + name}
              aria-pressed={filters().includes(id) ? 'true' : 'false'}
            >
              {name}
              <Show when={filters().includes(id)} fallback={<b>{counts()[id].size}</b>}>
                <I n="X" s={12} />
              </Show>
            </button>
          )}
        </For>
      </div>
      <Show when={filtered()}>
        <div class="result-nav">
          <span class="result-count" role="status" title={matchLabel()}>
            {matchLabel()}
          </span>
          <div class="spacer" />
          <button
            aria-label="Previous match"
            title="Previous match"
            disabled={!matches().length || (matches().length === 1 && position() === 0)}
            onClick={() => jump(-1)}
          >
            <I n="ChevronLeft" s={14} />
          </button>
          <button
            aria-label="Next match"
            title="Next match"
            disabled={!matches().length || (matches().length === 1 && position() === 0)}
            onClick={() => jump(1)}
          >
            <I n="ChevronRight" s={14} />
          </button>
          <button class="link" title="Show selected element in full tree" onClick={reset}>
            Clear all
          </button>
        </div>
      </Show>
      <div class="tree scroll" ref={setList} onScroll={viewport.onScroll} aria-label="Profile elements">
        <div style={{ 'padding-top': viewport.top() + 'px', 'padding-bottom': viewport.bottom() + 'px' }}>
          <For
            each={visible()}
            fallback={
              <div class="no-elements">
                <strong>No matching elements</strong>
                <p>
                  {filters().includes('issues') && !results()
                    ? 'Checking examples…'
                    : 'Try a shorter path or remove a filter.'}
                </p>
                <button class="border" onClick={reset}>
                  Show all elements
                </button>
              </div>
            }
          >
            {(id) => {
              const e = () => index().elements.get(id)
              const root = !id.includes('.')
              const depth = id.split(/[.:/]/).length - 1
              const expandable = () => (filtered() ? rows().expanded.has(id) : index().canExpand(id))
              const expanded = () => rows().expanded.has(id)
              const selected = () => key() === id
              const flagged = () => findings().get(id)
              const origin = () =>
                tree().local.has(id) ? 'Local override' : counts().inherited.has(id) ? 'Inherited rule' : undefined
              return (
                <div
                  id={selected() ? 'selected-element' : undefined}
                  class={
                    'row ' +
                    (selected() ? 'selected ' : '') +
                    (root ? 'root ' : '') +
                    (filtered() && !rows().hits.has(id) ? 'context-row' : '')
                  }
                  style={{ 'padding-left': Math.min(8 + depth * 13, 70) + 'px', height: rowHeight() + 'px' }}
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
                    aria-description={origin()}
                    aria-current={selected() ? 'true' : undefined}
                    aria-expanded={expandable() ? (expanded() ? 'true' : 'false') : undefined}
                    tabindex={tabStop() === id ? 0 : -1}
                    onKeyDown={(e) => navigate(e, id)}
                    onClick={() => choose(id, sd(), 'tree')}
                    onDblClick={() => !filtered() && expandable() && toggle(id)}
                  >
                    <span
                      class={
                        root
                          ? 'violet'
                          : e()?.sliceName || e()?.type?.[0]?.code === 'Extension'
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
                    <i
                      aria-hidden="true"
                      title={origin()}
                      class={tree().local.has(id) ? 'dot' : counts().inherited.has(id) ? 'inherited-dot' : ''}
                    />
                  </button>
                  <Show when={flagged()}>
                    <button
                      class="finding"
                      title={[...(flagged() ?? [])].join('\n')}
                      aria-label={'Show checks for ' + id}
                      onClick={() => showChecks(id)}
                    >
                      <I n="TriangleAlert" s={13} />
                    </button>
                  </Show>
                </div>
              )
            }}
          </For>
        </div>
      </div>
    </>
  )
}
