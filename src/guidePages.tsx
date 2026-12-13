import { createSignal, For, Show } from 'solid-js'
import { afterBranch, movePage, pageBlocks, type GuidePage } from './pages'
import { I } from './icons'

export function PageEditor(props: { pages: GuidePage[]; change: (pages: GuidePage[]) => void }) {
  const [index, setIndex] = createSignal(0)
  function select(i: number) {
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
              onClick={() => read(!preview())}
            >
              {preview() ? 'Edit page' : 'Preview page'}
            </button>
          </div>
          <Show
            when={!preview()}
            fallback={
              <article class="ig-preview scroll">
                <h2>{page().title}</h2>
                <For each={pageBlocks(page().body)}>{(b) => <div class={'ig-' + b.tag}>{b.text}</div>}</For>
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
            <textarea
              id="ig-content"
              ref={editor}
              rows={10}
              value={page().body}
              placeholder="Describe how to implement this guide…"
              onInput={(e) => update({ body: e.currentTarget.value })}
            />
            <small>Use #, ## or ### for headings and - for bullets. Each line starts a new block.</small>
          </Show>
        </section>
      </Show>
    </div>
  )
}
