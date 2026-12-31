import { For } from 'solid-js'
import { fhirVersion, status as saveStatus, show } from '../../../entities/workspace/index.ts'
import { releases } from '../../../shared/fhir/index.ts'
import { I } from '../../../shared/ui/index.ts'

export function ReleaseDialog() {
  return (
    <div
      class="overlay"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) show('')
      }}
    >
      <section role="dialog" aria-modal="true" aria-label="FHIR release" class="modal">
        <div class="modalhead">
          <h2>FHIR release</h2>
          <button aria-label="Close" onClick={() => show('')}>
            <I n="X" />
          </button>
        </div>
        <div class="modalbody scroll">
          <p>
            Each release has its own profiles, terminology and version history. Switching opens that
            workspace and keeps the current one.
          </p>
          <For each={Object.entries(releases)}>
            {([version, tag]) => (
              <button
                class="lineitem"
                disabled={saveStatus() === 'saving'}
                onClick={() => {
                  if (version === fhirVersion) {
                    show('')
                    return
                  }
                  if (!['saved', 'ready'].includes(saveStatus())) {
                    show('Version history')
                    return
                  }
                  const to = new URL(location.href)
                  to.searchParams.set('release', tag)
                  location.assign(to)
                }}
              >
                <I n="Package" />
                <b>{tag}</b>
                <code>{version}</code>
                <div class="spacer" />
                {version === fhirVersion ? <span class="green">Current</span> : <I n="ArrowRight" />}
              </button>
            )}
          </For>
          <p>R6 uses the ballot 5 package. Check your target implementation guide before publishing.</p>
        </div>
      </section>
    </div>
  )
}
