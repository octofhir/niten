import { render } from '@solidjs/web'
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js'
import { I } from '../src/icons'
import logo from '../public/favicon.svg?url'
import data from './cases.json'
import {
  reviewedCase,
  changedLines,
  decode,
  encode,
  initial,
  newlyFailing,
  outcome,
  views,
  workspace,
  type Case,
  type Selection,
  type View,
} from './review'
import './style.css'
import { Install, isStart } from './install'

const cases: Case[] = data as Case[]
const repo = 'https://github.com/octofhir/niten'
const concepts = {
  patient: {
    name: 'Cardinality',
    icon: 'UserRound',
    action: 'Set use to official',
    note: 'This identifier has no use. Try marking it as the official identifier.',
  },
  reading: {
    name: 'FHIRPath invariant',
    icon: 'Activity',
    action: 'Add valueBoolean = true',
    note: 'This final reading has no value. Try adding a Boolean result.',
  },
  binding: {
    name: 'Value set binding',
    icon: 'Database',
    action: 'Try a running device',
    note: 'The code retired is outside MeasuredStates. Compare it with a device in the running state.',
  },
}
const [install, setInstall] = createSignal(isStart(location.hash))
const [selection, setSelection] = createSignal(decode(cases, location.hash))
const original = createMemo(() => selection().scenario)
const adjusted = createMemo(() => selection().adjusted)
const scenario = createMemo(() => reviewedCase(original(), adjusted()))
const proposed = () => selection().revision === 'after'
const version = () => scenario()[selection().revision]
const example = () => scenario().examples[selection().example]
const row = () => version().results[selection().example]
const [notice, inform] = createSignal('')
let timer = 0
function notify(message: string) {
  clearTimeout(timer)
  inform(message)
  timer = window.setTimeout(() => inform(''), 2600)
}
function choose(patch: Partial<Selection>) {
  const next = { ...selection(), ...patch }
  if (next.scenario !== original()) {
    history.replaceState(null, '', encode(selection()))
    history.pushState(null, '', encode(next))
  } else history.replaceState(null, '', encode(next))
  setSelection(next)
  inform('')
}
window.addEventListener('hashchange', () => {
  const start = isStart(location.hash)
  if (!start) setSelection(decode(cases, location.hash))
  if (install() !== start) {
    inform('')
    window.scrollTo(0, 0)
  }
  setInstall(start)
})

const filename = () => version().profile.id
const json = (obj: unknown) => JSON.stringify(obj, null, 2)
const files = createMemo(() => ({
  FSH: { name: filename() + '.fsh', content: version().fsh },
  'Example JSON': { name: example().resource.id + '.json', content: json(example().resource) },
  'Profile JSON': { name: 'StructureDefinition-' + filename() + '.json', content: json(version().profile) },
  Patch: { name: filename() + '.patch', content: scenario().patch },
  Workspace: { name: filename() + '-workspace.json', content: json(workspace(scenario(), version())) },
}))
const current = () => files()[selection().view]
async function copy(text: string, label: string) {
  try {
    await navigator.clipboard.writeText(text)
    notify(label + ' copied')
  } catch {
    window.prompt('Copy ' + label.toLowerCase(), text)
  }
}
function download(key: View | 'Workspace') {
  const file = files()[key]
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([file.content], { type: 'application/octet-stream' }))
  a.download = file.name
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1500)
}

function Header() {
  let info!: HTMLDialogElement
  return (
    <>
      <header>
        <div class="wrap top">
          <div class="brand">
            <img src={logo} width="35" height="35" alt="" />
            Niten
          </div>
          <span class="demo-tag">
            <span class="wide">Interactive </span>demo
          </span>
          <span class="disclosure">Synthetic data · FHIR R4</span>
          <div class="space" />
          <button aria-label="How it works" onClick={() => info.showModal()}>
            <I n="Info" />
            <span class="wide">How it works</span>
          </button>
          <a class="primary" href="#start">
            Run locally <I n="Download" />
          </a>
        </div>
      </header>
      <dialog ref={info} aria-labelledby="help-title">
        <div class="dialog-head">
          <h2 id="help-title">How to review a rule</h2>
          <button aria-label="Close" onClick={() => info.close()}>
            <I n="X" />
          </button>
        </div>
        <ol>
          <li>
            Choose one of three FHIR R4 profiles. Switch between the original and proposed rule to see what
            changes.
          </li>
          <li>
            Pick an example to inspect its JSON. A new failure means that the same resource passed before the
            change. Warnings still count as valid.
          </li>
          <li>
            Try the suggested change to the failing example and compare the results again. Use Undo to reset
            the example.
          </li>
          <li>
            Read the rule in FHIR Shorthand (FSH). The patch compares both versions. Download a workspace to
            continue in Niten.
          </li>
        </ol>
        <p>
          All examples are synthetic. Niten checked both versions when this site was built. This page switches
          between those results. There are no uploads or saved edits.
        </p>
        <p>
          For your own guide, use the <a href="#start">local editor</a>. Back up your project before importing
          a workspace.
        </p>
      </dialog>
    </>
  )
}

function Scenarios() {
  return (
    <nav class="wrap scenarios" aria-label="Review scenarios">
      <For each={cases}>
        {(c) => (
          <button
            aria-label={c.title}
            aria-pressed={original() === c ? 'true' : 'false'}
            onClick={() => choose(initial(c))}
          >
            <I n={concepts[c.id].icon} s={17} />
            {c.title}
          </button>
        )}
      </For>
    </nav>
  )
}

function Rule() {
  const concept = () => concepts[scenario().id]
  return (
    <section class="rule">
      <div class="intro">
        <div class="path">
          <span>{concept().name}</span>
          <I n="ChevronRight" s={13} />
          <code>{scenario().path}</code>
        </div>
        <h1>{scenario().question}</h1>
        <p>{scenario().explanation}</p>
      </div>
      <div class="switch" role="group" aria-label="Compare rule versions">
        <For each={['before', 'after'] as const}>
          {(rev) => (
            <button
              aria-pressed={selection().revision === rev ? 'true' : 'false'}
              onClick={() => choose({ revision: rev })}
            >
              <span>{rev === 'before' ? 'Original' : 'Proposed'}</span>
              <strong>{rev === 'before' ? scenario().beforeLabel : scenario().afterLabel}</strong>
              <I n={selection().revision === rev ? 'CheckCircle2' : 'Dot'} />
            </button>
          )}
        </For>
      </div>
    </section>
  )
}

function Verdict(props: { label: string }) {
  return (
    <span class={'verdict ' + props.label}>
      <I
        n={
          props.label === 'Passed'
            ? 'CheckCircle2'
            : props.label === 'Warning'
            ? 'TriangleAlert'
            : 'AlertCircle'
        }
        s={14}
      />
      {props.label}
    </span>
  )
}

function Checks() {
  const count = () => version().results.filter((r) => r.valid).length
  const i = () => selection().example
  const trial = () => i() === scenario().trial.index
  const isNew = () => newlyFailing(scenario(), i())
  const heading = () =>
    !row().valid
      ? isNew()
        ? 'New failure'
        : proposed()
        ? 'Already failing'
        : 'Failed before the change'
      : row().warnings.length
      ? 'Passed with a warning'
      : isNew()
      ? 'Passes the original rule'
      : 'Passes both versions'
  const why = () => {
    if (trial() && selection().adjusted)
      return 'The adjusted example now passes both checks. The profile rules are unchanged.'
    if (isNew())
      return proposed()
        ? concepts[scenario().id].note
        : 'Switch to Proposed to see why this example will fail.'
    if (!row().valid)
      return 'This example fails both versions. The proposed rule did not introduce this error.'
    if (row().warnings.length)
      return 'This warning applies to both versions and does not prevent the example from passing.'
    return 'This resource meets both the original and proposed requirements.'
  }
  function selectExample(index: number) {
    choose({ example: index, view: 'Example JSON' })
  }
  return (
    <section class="checks" aria-label="Example checks">
      <div class="title-bar">
        <I n="ShieldCheck" s={18} />
        <h2>Example checks</h2>
        <div class="space" />
        <span aria-live="polite">
          {proposed() ? 'Proposed' : 'Original'} · {count()} of {scenario().examples.length} valid
        </span>
      </div>
      <div class="columns labels">
        <span>Example</span>
        <span class={!proposed() ? 'current' : ''}>Original</span>
        <span class={proposed() ? 'current' : ''}>Proposed</span>
      </div>
      <For each={scenario().examples}>
        {(item, index) => (
          <button
            class="columns example"
            aria-pressed={i() === index() ? 'true' : 'false'}
            onClick={() => selectExample(index())}
          >
            <span class="resource">
              <b>{item.name}</b>
              <small>
                {item.resource.resourceType}/{item.resource.id}
              </small>
            </span>
            <Verdict label={outcome(scenario().before.results[index()])} />
            <Verdict label={outcome(scenario().after.results[index()])} />
          </button>
        )}
      </For>
      <div class="detail" aria-live="polite">
        <div class={'finding ' + outcome(row())}>
          <I n={!row().valid ? 'AlertCircle' : row().warnings.length ? 'TriangleAlert' : 'CheckCircle2'} />
          <strong>{heading()}</strong>
        </div>
        <p>{why()}</p>
        <For each={[...row().errors, ...row().warnings]}>
          {(issue) => (
            <div class="issue">
              <code>{issue.path?.join('.') || scenario().path}</code>
              <p>{issue.message}</p>
            </div>
          )}
        </For>
        <div class="try-actions">
          <Show when={trial() && (proposed() || selection().adjusted)}>
            <button
              class="trial"
              onClick={() => choose({ adjusted: !selection().adjusted, view: 'Example JSON' })}
            >
              {selection().adjusted ? 'Undo example change' : concepts[scenario().id].action}
            </button>
          </Show>
          <button
            class="link"
            onClick={() => {
              selectExample(i())
              document.getElementById('source')?.scrollIntoView({ block: 'nearest' })
              document.getElementById('source-text')?.focus({ preventScroll: true })
            }}
          >
            View example JSON <I n="ArrowRight" s={14} />
          </button>
        </div>
      </div>
    </section>
  )
}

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
function Source() {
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

function Demo() {
  return (
    <>
      <Header />
      <Scenarios />
      <main class="wrap">
        <Rule />
        <div class="panels">
          <Checks />
          <Source />
        </div>
        <div class="continue">
          <button class="link" onClick={() => download('Workspace')}>
            <I n="Download" s={15} />
            Download {proposed() ? 'proposed' : 'original'} workspace
          </button>
          <div class="space" />
          <button
            class="link"
            onClick={() => {
              choose(initial(cases[(cases.indexOf(original()) + 1) % cases.length]))
              window.scrollTo(0, 0)
            }}
          >
            Next scenario <I n="ArrowRight" s={15} />
          </button>
        </div>
        <footer>
          <span>
            <I n="FlaskConical" s={15} />
            Synthetic data · FHIR R4
          </span>
          <span>Checked by Niten at build time · No uploads</span>
          <a href={repo} rel="noopener noreferrer" target="_blank">
            View on GitHub <I n="ArrowUpRight" s={14} />
          </a>
        </footer>
      </main>
      <Show when={notice()}>
        <div class="notice" role="status">
          {notice()}
        </div>
      </Show>
    </>
  )
}
render(
  () => (
    <Show when={install()} fallback={<Demo />}>
      <Install back={encode(selection())} />
    </Show>
  ),
  document.getElementById('demo')!
)
