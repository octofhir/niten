import { type DemoSession } from '../model/session.ts'
import { createMemo, createEffect, For } from 'solid-js'
import { changedLines, encode, views } from '../../../entities/scenario/index.ts'
import { I } from '../../../shared/ui/index.ts'

function paint(line: string) {
  return line
    .split(
      /("(?:[^"\\]|\\.)*"|^[A-Za-z]+:|\b(?:true|false|MS|only|from|obeys|required|preferred)\b|\b\d+\.\.\d*|\*)/g
    )
    .map((part, i, tokens) =>
      i % 2 ? (
        <span
          class={
            part.startsWith('"')
              ? tokens[i + 1]?.startsWith(':')
                ? 'key'
                : 'value'
              : part.endsWith(':') || part === '*'
              ? 'syntax'
              : 'flag'
          }
        >
          {part}
        </span>
      ) : (
        part
      )
    )
}
export function Source(props: { session: DemoSession }) {
  const { selection, scenario, proposed, choose, current, copy, download } = props.session
  const view = () => selection().view
  const lines = createMemo(() => current().content.replace(/\n$/, '').split('\n'))
  const changes = createMemo(() => changedLines(scenario().patch, selection().revision))
  const lineClass = (line: string, i: number) => {
    if (view() === 'Patch')
      return line.startsWith('@@')
        ? 'hunk'
        : line.startsWith('+')
        ? 'added'
        : line.startsWith('-')
        ? 'removed'
        : ''
    return view() === 'FSH' && changes().has(i + 1) ? (proposed() ? 'added' : 'removed') : ''
  }
  let source!: HTMLPreElement
  createEffect(
    () => [view(), current().content],
    () => {
      source.scrollTop = 0
      const focus = source.querySelector<HTMLElement>('.added, .removed')
      if (focus && focus.offsetTop + focus.clientHeight > source.clientHeight)
        source.scrollTop = Math.max(0, focus.offsetTop - source.clientHeight / 3)
    }
  )
  return (
    <section id="source" class="source" aria-label="Source viewer">
      <div class="tabs" role="group" aria-label="View source">
        <For each={views}>
          {(tab) => (
            <button aria-pressed={view() === tab ? 'true' : 'false'} onClick={() => choose({ view: tab })}>
              {tab}
            </button>
          )}
        </For>
        <div class="space" />
        <button
          title="Copy source"
          aria-label="Copy source"
          onClick={() => copy(current().content, 'Source')}
        >
          <I n="Copy" s={15} />
        </button>
      </div>
      <div class="file">
        <I n={view() === 'Patch' ? 'FileDiff' : view() === 'FSH' ? 'FileCode2' : 'FileJson2'} s={15} />
        <span>{current().name}</span>
        <div class="space" />
        <small>
          {view() === 'Patch'
            ? 'Original → Proposed'
            : view() === 'Example JSON'
            ? 'Synthetic'
            : proposed()
            ? 'Proposed'
            : 'Original'}
        </small>
      </div>
      <pre ref={source} id="source-text" tabindex={0} aria-label={current().name}>
        <For each={lines()}>
          {(line, index) => (
            <code class={lineClass(line, index())} data-line={index() + 1}>
              {view() === 'Patch' ? line : paint(line)}
              {'\n'}
            </code>
          )}
        </For>
      </pre>
      <div class="source-actions">
        <button onClick={() => download(view())}>
          <I n="Download" s={15} /> Download {view()}
        </button>
        <div class="space" />
        <button
          title="Copy a link to this exact view"
          onClick={() => copy(location.href.split('#')[0].split('?')[0] + encode(selection()), 'Link')}
        >
          <I n="Link2" s={15} />
          Copy link
        </button>
      </div>
    </section>
  )
}
