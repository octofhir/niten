import { createSignal, For, Show } from 'solid-js'
import { afterBranch, movePage, pageBlocks, inlineParts, type GuidePage } from '../../../entities/guide/index.ts'
import { I } from '../../../shared/ui/index.ts'

export function PageEditor(props: {
  resources: Record<string, any>[]
  pages: GuidePage[]
  change: (pages: GuidePage[]) => void
}) {
  const [index, setIndex] = createSignal(0)
  function select(i: number) {
    inspect(null)
    setIndex(i)
    requestAnimationFrame(() =>
      document.querySelector('.ig-tree [aria-current=page]')?.scrollIntoView({ block: 'nearest' })
    )
  }
  let editor!: HTMLTextAreaElement
  function prefix(mark: string) {
    const text = editor.value,
      start = editor.selectionStart,
      end = editor.selectionEnd
    const from = text.slice(0, start).lastIndexOf('\n') + 1
    const line = text
      .slice(from, end)
      .split('\n')
      .map((s) => mark + s.replace(/^(#{1,3}|-) +/, ''))
      .join('\n')
    update({ body: text.slice(0, from) + line + text.slice(end) })
    editor.focus()
    requestAnimationFrame(() => editor.setSelectionRange(from + line.length, from + line.length))
  }
  function insert(target: string) {
    const start = editor.selectionStart
    const link = '[[' + target + ']]'
    update({ body: editor.value.slice(0, start) + link + editor.value.slice(editor.selectionEnd) })
    editor.focus()
    requestAnimationFrame(() => editor.setSelectionRange(start + link.length, start + link.length))
  }
  const [artifact, inspect] = createSignal<Record<string, any> | null>(null)
  function reference(target: string) {
    if (target.startsWith('page:')) {
      const n = rows().findIndex((p) => 'page:' + p.slug === target)
      if (n >= 0)
        return (
          <button type="button" class="ig-jump" onClick={() => select(n)}>
            {rows()[n].title}
          </button>
        )
    } else {
      const resource = props.resources.find((r) => 'resource:' + r.url === target)
      if (resource)
        return (
          <button type="button" class="ig-jump" onClick={() => inspect(resource)} title={resource.url}>
            {resource.title || resource.name || resource.id || resource.url}
          </button>
        )
    }
    return <strong class="ig-broken">Missing · {target}</strong>
  }
  const [preview, read] = createSignal(false)
  const rows = () => props.pages
  const page = () => rows()[index()]
  function update(patch: Partial<GuidePage>) {
    props.change(rows().map((p, i) => (i === index() ? { ...p, ...patch } : p)))
  }
  function add(child: boolean) {
    const pages = rows().slice()
    let n = pages.length
    while (pages.some((p) => p.slug === 'page-' + n)) n++
    const at = pages.length ? afterBranch(pages, index()) : 0
    pages.splice(
      at,
      0,
      at
        ? { depth: page().depth + Number(child), slug: 'page-' + n, title: 'Page ' + n, body: '' }
        : { depth: 0, slug: 'index', title: 'Overview', body: '' }
    )
    props.change(pages)
    select(at)
    read(false)
  }
  function remove() {
    const end = afterBranch(rows(), index())
    if (!confirm('Delete “' + page().title + '” and all child pages (' + (end - index()) + ' total)?')) return
    const next = rows().filter((_, i) => i < index() || i >= end)
    select(Math.max(0, index() - 1))
    props.change(next)
  }
  const actions = [
    ['up', '↑', 'Move up'],
    ['down', '↓', 'Move down'],
    ['outdent', '←', 'Outdent'],
    ['indent', '→', 'Indent'],
  ] as const
  return (
    <div class="ig-editor">
      <aside>
        <strong>Contents · {rows().length}</strong>
        <div class="ig-tree scroll">
          <For each={rows()}>
            {(p, i) => (
              <button
                type="button"
                aria-current={index() === i() ? 'page' : undefined}
                style={{ 'padding-left': 8 + p.depth * 15 + 'px' }}
                onClick={() => select(i())}
              >
                <I n={i() ? 'FileText' : 'BookOpen'} />
                <span>{p.title || 'Untitled'}</span>
              </button>
            )}
          </For>
        </div>
        <Show when={page()}>
          <div class="ig-row">
            <For each={actions}>
              {([action, symbol, label]) => (
                <button
                  type="button"
                  title={label}
                  aria-label={label}
                  disabled={!movePage(rows(), index(), action)}
                  onClick={() => {
                    const result = movePage(rows(), index(), action)
                    if (result) {
                      props.change(result.rows)
                      select(result.index)
                    }
                  }}
                >
                  {symbol}
                </button>
              )}
            </For>
            <button type="button" aria-label="Delete branch" title="Delete branch" onClick={remove}>
              <I n="Trash2" />
            </button>
          </div>
          <button
            type="button"
            disabled={rows().length >= 100 || page().depth === 5}
            onClick={() => add(true)}
          >
            <I n="Plus" />
            Add child
          </button>
          <button type="button" disabled={rows().length >= 100 || !index()} onClick={() => add(false)}>
            <I n="Plus" />
            Add sibling
          </button>
        </Show>
      </aside>
      <Show
        when={page()}
        fallback={
          <div class="ig-empty">
            <I n="BookOpen" />
            <h3>Guide pages</h3>
            <p>
              Start with an overview, then add chapters for implementers. Pages travel with your package and
              offline HTML.
            </p>
            <button type="button" class="primary" onClick={() => add(false)}>
              Create home page
            </button>
          </div>
        }
      >
        <section>
          <div class="ig-row">
            <small>
              {index() ? 'Depth ' + page().depth : 'Home'} · {page().slug}.html
            </small>
            <button
              type="button"
              aria-pressed={preview() ? 'true' : 'false'}
              onClick={() => {
                inspect(null)
                read(!preview())
              }}
            >
              {preview() ? 'Edit page' : 'Preview page'}
            </button>
          </div>
          <Show
            when={!preview()}
            fallback={
              <article class="ig-preview scroll">
                <h2>{page().title}</h2>
                <Show when={artifact()} keyed>
                  {(r) => (
                    <section class="ig-inspect">
                      <strong>
                        {r.resourceType} · {r.title || r.name || r.id}
                      </strong>
                      <code>{r.url}</code>
                      <div>{r.description}</div>
                      <button type="button" class="ig-jump" onClick={() => inspect(null)}>
                        Close details
                      </button>
                    </section>
                  )}
                </Show>
                <For each={pageBlocks(page().body)}>
                  {(b) => (
                    <div class={'ig-' + b.tag}>
                      <For each={inlineParts(b.text)}>
                        {(part) => <span>{part.target ? reference(part.target) : part.text}</span>}
                      </For>
                    </div>
                  )}
                </For>
              </article>
            }
          >
            <label>
              Page title
              <input
                maxlength={160}
                value={page().title}
                onInput={(e) => update({ title: e.currentTarget.value })}
              />
            </label>
            <label>
              Page slug
              <input
                disabled={!index()}
                maxlength={54}
                value={page().slug}
                onInput={(e) => update({ slug: e.currentTarget.value })}
              />
            </label>
            <div class="ig-format">
              <label for="ig-content">Page content</label>
              <button type="button" title="Heading" onClick={() => prefix('# ')}>
                H1
              </button>
              <button type="button" title="Subheading" onClick={() => prefix('## ')}>
                H2
              </button>
              <button type="button" title="Small heading" onClick={() => prefix('### ')}>
                H3
              </button>
              <button type="button" title="Bullet list" onClick={() => prefix('- ')}>
                • List
              </button>
            </div>
            <select
              aria-label="Insert guide link"
              onChange={(e) => {
                const target = e.currentTarget.value
                e.currentTarget.value = ''
                if (target) insert(target)
              }}
            >
              <option value="">Insert link to a page or artifact…</option>
              <optgroup label="Pages">
                <For each={rows()}>
                  {(p) => (
                    <option value={'page:' + p.slug}>
                      {p.title} · {p.slug}
                    </option>
                  )}
                </For>
              </optgroup>
              <optgroup label="Packaged artifacts">
                <For each={props.resources}>
                  {(r) => (
                    <option value={'resource:' + r.url}>
                      {r.resourceType} · {r.title || r.name || r.id || r.url}
                    </option>
                  )}
                </For>
              </optgroup>
            </select>
            <textarea
              id="ig-content"
              ref={editor}
              rows={8}
              value={page().body}
              placeholder="Describe how to implement this guide…"
              onInput={(e) => update({ body: e.currentTarget.value })}
            />
            <small>
              Select terminology in Package settings to link it. Check package verifies all targets.
            </small>
          </Show>
        </section>
      </Show>
    </div>
  )
}
