import { postJson } from '../../../shared/api/index.ts'
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js'
import { I } from '../../../shared/ui/index.ts'
import { active, all, sd, work, format, setFormat, show, toast, results } from '../../../entities/workspace/index.ts'
import { saveAs, textFor } from '../../../features/export-profile/index.ts'
import { LargeOutput, outputSize } from './LargeOutput.tsx'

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
          const result = await postJson('fsh/preview', {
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
  const output = createMemo(() => (format() === 'FSH' ? preview() || '// Preparing FSH…' : textFor(format())))
  const size = createMemo(() => outputSize(output()))
  const position = { identity: '', top: 0, left: 0 }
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
              await navigator.clipboard.writeText(output())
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
      <Show
        when={size().large}
        fallback={
          <div class="scroll listing">
            <Code text={output()} />
          </div>
        }
      >
        <LargeOutput
          text={output()}
          count={size().count}
          identity={format() + ' ' + sd().url}
          position={position}
        />
      </Show>
      <div class="codefoot">
        <span>{size().count} lines</span>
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
