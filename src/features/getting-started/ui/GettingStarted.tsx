import { postJson } from '../../../shared/api/index.ts'
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js'
import {
  fhirVersion,
  release,
  core,
  canStartClean,
  work,
  focusProfile,
  show,
  setBottom,
  setDock,
} from '../../../entities/workspace/index.ts'
import { defaults, setRule, starter, model, ordered } from '../../../entities/profile/index.ts'
import { I } from '../../../shared/ui/index.ts'

import './gettingStarted.css'

const preference = 'niten.welcome.dismissed'
function firstVisit() {
  if (!canStartClean()) return false
  try {
    return !localStorage.getItem(preference)
  } catch {
    return true
  }
}

const [welcome, setWelcome] = createSignal(firstVisit())
function dismiss() {
  setWelcome(false)
  try {
    localStorage.setItem(preference, '1')
  } catch {
    // A blocked preference store should not block editing.
  }
}

export function Welcome() {
  return (
    <Show when={welcome() && canStartClean()}>
      <section class="welcome" aria-label="Welcome to Niten">
        <div class="welcome-title">
          <I n="BookOpen" s={21} />
          <div>
            <strong>Welcome to Niten</strong>
            <p>Explore a sample Patient. Example 2 is incomplete on purpose.</p>
          </div>
        </div>
        <div class="welcome-actions">
          <button class="primary" onClick={() => show('Practice')}>
            <I n="Play" s={14} /> Try a rule
          </button>
          <button onClick={() => show('Start a profile')}>
            <I n="FilePlus2" /> Create a profile
          </button>
          <button onClick={() => show('Open IG folder')}>
            <I n="FolderOpen" /> Open a guide
          </button>
          <button onClick={() => show('Import')}>
            <I n="Upload" /> Import files
          </button>
        </div>
        <button
          class="dismiss-welcome"
          aria-label="Dismiss welcome"
          title="Hide welcome. Use Getting started to return."
          onClick={dismiss}
        >
          <I n="X" />
        </button>
      </section>
    </Show>
  )
}

export function GettingStartedButton() {
  return (
    <button
      class="getting-started"
      title="Getting started"
      aria-label="Getting started"
      onClick={() => show('Getting started')}
    >
      <I n="BookOpen" s={15} />
      <span>Getting started</span>
    </button>
  )
}

const topics = [
  [
    'Practice',
    'Play',
    'Try a rule',
    'Change a Patient rule and see which example fails. Practice is never saved.',
  ],
  [
    'New profile',
    'FilePlus2',
    'Create a profile',
    'Add a profile based on a FHIR resource or another profile.',
  ],
  [
    'Open IG folder',
    'FolderOpen',
    'Open a guide',
    'Review an implementation guide folder with sushi-config.yaml before editing.',
  ],
  ['Import', 'Upload', 'Import files', 'Bring in FSH, StructureDefinition JSON or a saved workspace.'],
  ['Packages', 'Package', 'Browse packages', 'Find profiles from an installed guide or install a package.'],
] as const

export function GettingStarted() {
  return (
    <IntroDialog title="Getting started">
      <div class="modalbody scroll start-menu">
        <p>
          Working in FHIR {release} · {fhirVersion}. Use synthetic examples only.
        </p>
        <For each={topics}>
          {([action, icon, name, hint]) => {
            const fresh = action === 'New profile' && canStartClean()
            return (
              <button
                class="lineitem"
                aria-label={name}
                onClick={() => show(fresh ? 'Start a profile' : action)}
              >
                <I n={icon} s={18} />
                <span>
                  <strong>{name}</strong>
                  <small>
                    {fresh ? 'Start with one base resource and leave out the sample profiles.' : hint}
                  </small>
                </span>
                <I n="ChevronRight" />
              </button>
            )
          }}
        </For>
        <p>
          Press <kbd>/</kbd> to find a field. Edit its rules in Design, see the result in Preview and open
          Checks to inspect examples.
        </p>
        <p>Edits save locally. Use Export → Workspace for a backup.</p>
      </div>
    </IntroDialog>
  )
}

function IntroDialog(props: { title: string; practice?: boolean; children: any }) {
  let dialog!: HTMLDialogElement
  createEffect(
    () => true,
    () => {
      dialog.showModal()
      return () => dialog.close()
    }
  )
  return (
    <dialog
      ref={dialog}
      class={'modal start-dialog' + (props.practice ? ' practice' : '')}
      aria-label={props.title}
      onCancel={(e) => {
        e.preventDefault()
        show('')
      }}
    >
      <div class="modalhead">
        <h2>
          <I n="BookOpen" s={18} /> {props.title}
        </h2>
        <button aria-label="Close" onClick={() => show('')}>
          <I n="X" />
        </button>
      </div>
      {props.children}
    </dialog>
  )
}

const useId = 'Patient.identifier.use'
const steps = ['Find a field', 'Change a rule', 'Check examples']
type Check = { valid: boolean; incomplete?: boolean; errors?: { message: string }[] }
type Result = { rows: Check[]; line: string }

// Only this synthetic profile is ever sent to the two local read-only endpoints.
// There is no workspace commit, draft, history operation or terminology server.
async function runExample(required: boolean): Promise<Result> {
  const [patient] = starter(fhirVersion)
  if (required) setRule(patient, useId, { min: 1 })
  const input = { profiles: [ordered(patient, [patient], core)], url: patient.url }
  const [check, preview] = await Promise.all([
    postJson('check', { ...input, fhirVersion, examples: defaults('Patient'), terminology: [] }),
    postJson('fsh/preview', input),
  ])
  const rows: Check[] = check.results
  if (rows?.length !== 2 || rows.some((r) => r.incomplete || typeof r.valid !== 'boolean'))
    throw Error('The local check did not finish.')
  const line = preview.text.split('\n').find((s: string) => s.startsWith('* identifier.use '))
  if ((required && !line) || rows[0].valid === required || rows[1].valid)
    throw Error('These results differ from the practice example.')
  return { rows, line }
}

export function Practice() {
  const [field, select] = createSignal('')
  const [stage, setStage] = createSignal<'baseline' | 'changed' | 'restored'>('baseline')
  const [retry, setRetry] = createSignal(0)
  const [response, setResponse] = createSignal<{ stage: string; result: Result }>()
  const result = () => (response()?.stage === stage() ? response()?.result : undefined)
  const [error, setError] = createSignal('')
  const [patient] = starter(fhirVersion)
  const examples = defaults('Patient')
  const tree = model(patient, [patient], core, ['Patient.identifier'])
  const fields = ['use', 'system', 'value'].map((name) => tree.elements.get('Patient.identifier.' + name)!)
  const changed = () => stage() === 'changed'
  const done = () => stage() === 'restored' && !!result()
  const step = createMemo(() => (done() ? 3 : stage() !== 'baseline' ? 2 : field() === useId ? 1 : 0))
  createEffect(
    () => [stage(), retry()],
    () => {
      let stale = false
      const requested = stage()
      setResponse(undefined)
      setError('')
      runExample(changed()).then(
        (data) => {
          if (!stale) setResponse({ stage: requested, result: data })
        },
        (e) => {
          if (!stale) setError(e.message)
        }
      )
      return () => {
        stale = true
      }
    }
  )
  function finish() {
    if (canStartClean()) {
      focusProfile(work().profiles[0], useId)
      setBottom('Checks')
      setDock(true)
    }
    dismiss()
    show('')
  }
  return (
    <IntroDialog title="Try a rule" practice>
      <div class="practice-body scroll">
        <div class="practice-meta">
          <span>
            <I n="FlaskConical" s={15} /> Practice · FHIR {release}
          </span>
          Synthetic examples · Nothing is saved
        </div>
        <ol class="practice-steps">
          <For each={steps}>
            {(name, i) => (
              <li class={i() < step() ? 'complete' : ''} aria-current={i() === step() ? 'step' : undefined}>
                <b>{i() < step() ? <I n="Check" s={13} /> : i() + 1}</b>
                {name}
              </li>
            )}
          </For>
        </ol>
        <div class="practice-instruction" aria-live="polite">
          <Show
            when={!error()}
            fallback={<p role="alert">Practice paused. {error()} Check that Niten is running, then retry.</p>}
          >
            <Show when={step() === 0}>
              <h3>Which field describes how an identifier is used?</h3>
              <p>
                Choose <code>use</code> under Patient → identifier. For example, an identifier can be official
                or temporary.
              </p>
            </Show>
            <Show when={step() === 1}>
              <h3>Make the use field required</h3>
              <p>
                Change Minimum from 0 to 1. Each identifier will need a value for use. Watch the FSH rule and
                the checks below.
              </p>
            </Show>
            <Show when={step() === 2}>
              <h3>{result() ? 'Only Example 1 is a new failure' : 'Checking both examples…'}</h3>
              <p>
                {result()
                  ? 'Example 1 has an identifier but no use value. Example 2 already lacked a name and identifier. Undo the change to check again.'
                  : 'Niten checks the same two Patients against the updated profile.'}
              </p>
            </Show>
            <Show when={done()}>
              <h3>Example 1 passes again</h3>
              <p>
                In the editor, press / to find identifier.use, change Minimum under Rules and open Checks to
                see the impact.
              </p>
            </Show>
          </Show>
        </div>
        <div class="practice-editor">
          <div class="practice-tree">
            <strong>
              <I n="UserRound" /> Patient
            </strong>
            <div>
              <I n="ChevronDown" s={14} /> identifier <small>1..*</small>
            </div>
            <For each={fields}>
              {(f) => (
                <button
                  disabled={stage() !== 'baseline'}
                  aria-pressed={field() === f.id ? 'true' : 'false'}
                  aria-label={f.id}
                  onClick={() => select(f.id)}
                >
                  {f.id.split('.').at(-1)}{' '}
                  <small>
                    {changed() && f.id === useId ? 1 : f.min}..{f.max}
                  </small>
                </button>
              )}
            </For>
          </div>
          <div class="practice-rule">
            <strong>
              <I n="SlidersHorizontal" s={15} /> Cardinality
            </strong>
            <Show
              when={field() === useId}
              fallback={
                <p>
                  {field()
                    ? tree.elements.get(field())?.short + '. Select use to continue.'
                    : 'Select a field to see how often it may appear.'}
                </p>
              }
            >
              <div class="two">
                <label>
                  Minimum
                  <select
                    value={changed() ? '1' : '0'}
                    disabled={!result() || stage() !== 'baseline'}
                    onChange={(e) => {
                      if (e.currentTarget.value === '1') setStage('changed')
                    }}
                  >
                    <option value="0">0</option>
                    <option value="1">1</option>
                  </select>
                </label>
                <label>
                  Maximum
                  <input value="1" readonly />
                </label>
              </div>
              <div class="practice-fsh">
                <b>FSH</b>
                {changed() ? <code>{result()?.line || 'Preparing…'}</code> : 'Optional in the base resource'}
              </div>
            </Show>
          </div>
        </div>
        <div class="practice-checks" aria-live="polite">
          <strong>
            <I n="ShieldCheck" /> Checks
          </strong>
          <For
            each={result()?.rows || []}
            fallback={<p>{error() ? 'No result available.' : 'Checking locally…'}</p>}
          >
            {(r, i) => (
              <details>
                <summary>
                  <b>Example {i() + 1}</b>
                  <span>{i() ? 'Empty Patient' : 'Identifier without use'}</span>
                  <span
                    class={r.valid ? 'green' : i() ? 'gold' : 'pink'}
                    title={r.errors?.map((e) => e.message).join('\n')}
                  >
                    <I n={r.valid ? 'Check' : 'TriangleAlert'} s={14} />
                    {r.valid ? 'Passed' : !changed() ? 'Failed' : i() ? 'Already failing' : 'New failure'}
                  </span>
                </summary>
                <For each={r.errors || []}>{(issue) => <p>{issue.message}</p>}</For>
                <pre>{JSON.stringify(examples[i()], null, 2)}</pre>
              </details>
            )}
          </For>
        </div>
      </div>
      <div class="actions">
        <button onClick={() => show('')}>Exit practice</button>
        <Show when={error()}>
          <button class="primary" onClick={() => setRetry((n) => n + 1)}>
            Retry check
          </button>
        </Show>
        <Show when={!error() && stage() === 'baseline'}>
          <Show
            when={step() === 0}
            fallback={
              <button class="primary" disabled={!result()} onClick={() => setStage('changed')}>
                Set minimum to 1
              </button>
            }
          >
            <button class="primary" onClick={() => select(useId)}>
              Select use <I n="ArrowRight" />
            </button>
          </Show>
        </Show>
        <Show when={!error() && changed()}>
          <button class="primary" disabled={!result()} onClick={() => setStage('restored')}>
            <I n="Undo2" /> Undo rule change
          </button>
        </Show>
        <Show when={done()}>
          <button class="primary" onClick={finish}>
            {canStartClean() ? 'Open field in editor' : 'Back to editor'} <I n="ArrowRight" />
          </button>
        </Show>
      </div>
    </IntroDialog>
  )
}
