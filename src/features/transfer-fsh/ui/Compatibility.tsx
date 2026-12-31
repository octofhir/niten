import { postJson } from '../../../shared/api/index.ts'
import { createSignal, For, Show } from 'solid-js'
import { fhirVersion, packageName, release } from '../../../entities/workspace/index.ts'
import { I } from '../../../shared/ui/index.ts'
import { type SD } from '../../../shared/fhir/index.ts'
import { type SourceFile } from '../../../entities/fsh/index.ts'
import { count } from '../lib/dialog.ts'

import { type Comparison, type Diagnostic, mismatch, fields, detail } from '../model/comparison.ts'

export function Compatibility(props: { value?: SD[]; set: (value?: SD[]) => void; busy: (value: boolean) => void }) {
  let input!: HTMLInputElement
  const [problem, fail] = createSignal('')
  const [loading, read] = createSignal(false)
  async function choose(files: File[]) {
    if (!files.length) return
    props.busy(true)
    read(true)
    fail('')
    try {
      if (files.length > 100 || files.reduce((sum, f) => sum + f.size, 0) > 16 * 1024 * 1024)
        throw Error('Choose up to 100 JSON files, at most 16 MB in total.')
      const definitions: SD[] = []
      for (const file of files) {
        let data
        try {
          data = JSON.parse(await file.text())
        } catch {
          throw Error(file.name + ' could not be read as JSON.')
        }
        const items =
          data?.resourceType === 'Bundle' && Array.isArray(data.entry)
            ? data.entry
                .map((e: any) => e?.resource)
                .filter((r: any) => r?.resourceType === 'StructureDefinition')
            : [data]
        if (
          !items.length ||
          items.some(
            (sd: any) => sd?.resourceType !== 'StructureDefinition' || !sd.url || !sd.differential?.element
          )
        )
          throw Error('Choose StructureDefinition JSON with a differential. Check ' + file.name + '.')
        definitions.push(...items)
      }
      if (definitions.length > 100) throw Error('Compare up to 100 definitions at a time.')
      props.set(definitions)
    } catch (e: any) {
      fail(e.message)
    } finally {
      props.busy(false)
      read(false)
    }
  }
  return (
    <div class="fsh-compat">
      <input
        hidden
        type="file"
        ref={input}
        accept=".json"
        multiple
        aria-label="SUSHI output JSON"
        onChange={(e) => {
          const picked = Array.from(e.currentTarget.files ?? [])
          e.currentTarget.value = ''
          void choose(picked)
        }}
      />
      <button type="button" class="link" disabled={loading()} onClick={() => input.click()}>
        <I n="FileCheck2" s={15} />{' '}
        {loading() ? 'Reading…' : props.value ? 'Change comparison' : 'Compare with SUSHI output'}
      </button>
      <Show
        when={props.value}
        fallback={
          <small>Optional · Choose the matching StructureDefinition JSON files from your guide.</small>
        }
      >
        <span>{count(props.value?.length ?? 0, 'definition')} · for comparison only</span>
        <button
          class="link"
          type="button"
          disabled={loading()}
          onClick={() => {
            fail('')
            props.set(undefined)
          }}
        >
          Remove comparison
        </button>
      </Show>
      <Show when={problem()}>
        <p class="pink" role="alert">
          {problem()}
        </p>
      </Show>
    </div>
  )
}
export function Reference(props: { report?: Comparison; files: SourceFile[] }) {
  return (
    <Show when={props.report} keyed>
      {(r) => (
        <Show
          when={mismatch(r)}
          fallback={
            <div class="green">
              <I n="Check" s={14} /> The selected SUSHI output matches these rules.
            </div>
          }
        >
          <strong class="gold">Differences from SUSHI output</strong>
          <p>Compare the two versions below. Your project keeps the Niten definitions.</p>
          <Diagnostics items={r.diagnostics} files={props.files} />
          <Diagnostics items={r.warnings} files={props.files} warning />
          <For each={r.notes}>{(note) => <p class="gold">{note}</p>}</For>
          <For each={r.changes}>
            {(c) => (
              <details class="fsh-preview">
                <summary>
                  {c.id} · {fields[c.field] ?? c.field} ·{' '}
                  {c.layer === 'definition' ? 'Definition' : 'After inheritance'}
                </summary>
                <p>{c.url}</p>
                <div class="fsh-pair">
                  <div>
                    <small>In Niten</small>
                    <pre>{detail(c.before)}</pre>
                  </div>
                  <div>
                    <small>In SUSHI output</small>
                    <pre>{detail(c.after)}</pre>
                  </div>
                </div>
              </details>
            )}
          </For>
        </Show>
      )}
    </Show>
  )
}

export function Preparation(props: { retry: () => void; onBusy?: (busy: boolean) => void }) {
  const [busy, wait] = createSignal(false)
  const [error, fail] = createSignal('')
  let box!: HTMLDivElement
  async function prepare() {
    wait(true)
    props.onBusy?.(true)
    fail('')
    try {
      await postJson('fsh/prepare', { fhirVersion })
      if (box.isConnected) props.retry()
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Check your connection and available space, then try again.')
    } finally {
      wait(false)
      props.onBusy?.(false)
    }
  }
  return (
    <div
      class="fsh-notice"
      role="group"
      aria-labelledby="fsh-setup"
      tabindex={-1}
      ref={(el) => {
        box = el
        // The notice can appear below the fold after submitting a long input.
        requestAnimationFrame(() => {
          if (!el.isConnected) return
          el.focus({ preventScroll: true })
          el.scrollIntoView({ block: 'nearest' })
        })
      }}
    >
      <strong id="fsh-setup">FHIR {release} definitions needed to check FSH</strong>
      <p>
        Download the {fhirVersion} definitions from HL7 once. Maki can then check your FSH offline.
        Your files stay on this computer.
      </p>
      <div class="fsh-setup-actions">
        <button type="button" class="primary" disabled={busy()} onClick={prepare}>
          <I n="Download" s={15} />
          {busy() ? 'Getting definitions…' : 'Download and check'}
        </button>
        <button type="button" class="link" disabled={busy()} onClick={() => props.retry()}>
          Check again locally
        </button>
      </div>
      <Show when={error()}>
        <p role="alert" class="gold">Could not install the definitions. {error()}</p>
      </Show>
      <details>
        <summary>Working offline?</summary>
        <p>
          Ask your team for <code>{packageName}#{fhirVersion}</code>. Once it is installed in the standard
          FHIR package cache on this computer, choose <b>Check again locally</b>.
        </p>
      </details>
    </div>
  )
}
export function Diagnostics(props: {
  items?: Diagnostic[]
  files: SourceFile[]
  jump?: (file: number, line: number) => void
  warning?: boolean
}) {
  return (
    <For each={props.items}>
      {(d) => {
        const at = d.file ?? 0
        const location = () =>
          [props.files[at]?.name, d.line ? 'Line ' + d.line : ''].filter(Boolean).join(' · ')
        const friendly = d.message.match(/^(?:Unknown path|No element found at path) (\S+)/)
        return (
          <div class={'fsh-diagnostic ' + (props.warning ? 'gold' : 'pink')}>
            <I n={props.warning ? 'TriangleAlert' : 'AlertCircle'} s={16} />
            <div>
              <Show when={d.line}>
                <Show when={props.jump} fallback={<b>{location()}</b>}>
                  <button type="button" class="link" onClick={() => props.jump?.(at, d.line!)}>
                    {location()} <I n="ArrowUpRight" s={13} />
                  </button>
                </Show>
              </Show>
              <div>
                {friendly
                  ? 'Check the spelling of “' +
                    friendly[1] +
                    '”. We could not find this element on the parent profile.'
                  : d.message}
              </div>
              <Show when={friendly}>
                <details>
                  <summary>Compiler message</summary>
                  {d.message}
                </details>
              </Show>
            </div>
          </div>
        )
      }}
    </For>
  )
}
