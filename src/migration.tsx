import { createSignal, Show } from 'solid-js'
import { api, work, installSnapshot, show, core, toast, validateLoad } from './state'
import { migration } from './packageDiff'
import { revision, saveMigration, status, type Dependencies } from './persistence'
import { ordered, type SD } from './model'
import { validateTerms } from './authorTerms'
import { fhirVersion } from './activeRelease'

export function Migrate(props: {
  incoming: { profiles: SD[]; dependencies: Dependencies; terminology: SD[] }
  blocked: boolean
  lock: (value: boolean) => void
}) {
  const [busy, setBusy] = createSignal(false)
  const [error, fail] = createSignal('')
  async function apply() {
    const before = work(),
      rev = revision()
    setBusy(true)
    props.lock(true)
    fail('')
    try {
      const next = migration(before, props.incoming, core)
      validateLoad(next.profiles, true, next.samples, validateTerms(next.terminology), next.dependencies)
      const profiles = next.profiles
        .filter((p) => !next.dependencies?.[p.url]?.core)
        .map((p) => ordered(p, next.profiles, core))
      let count = 0,
        invalid = 0,
        incomplete = 0
      for (const p of next.profiles) {
        if (next.dependencies?.[p.url]) continue
        const examples = next.samples[p.url] ?? []
        const r = await api('check', {
          profiles,
          url: p.url,
          examples,
          terminology: next.terminology,
          fhirVersion,
        })
        for (const row of r.results) {
          count++
          if (!row.valid) invalid++
          if (row.incomplete) incomplete++
        }
      }
      if (before !== work() || rev !== revision()) throw Error('Workspace changed. Reopen the comparison.')
      if (
        !confirm(
          'Migrate this parent chain? Checked ' +
            count +
            ' saved examples locally. ' +
            invalid +
            ' invalid, ' +
            incomplete +
            ' incomplete. Restore revision ' +
            rev +
            ' in Version history to roll back.'
        )
      )
        return
      await saveMigration(next, rev)
      installSnapshot(next)
      show('')
      toast('Package updated. Restore revision ' + rev + ' in Version history to roll back.')
    } catch (e: any) {
      fail(e.message)
    } finally {
      setBusy(false)
      props.lock(false)
    }
  }
  return (
    <div>
      <button
        type="button"
        class="primary"
        disabled={props.blocked || busy() || status() !== 'saved'}
        onClick={apply}
      >
        {busy() ? 'Checking migration…' : 'Check and migrate'}
      </button>
      <p>
        {props.blocked
          ? 'Resolve new authoring issues before migration.'
          : 'Runs saved examples locally before confirmation. Previous revision stays in SQLite history.'}
      </p>
      <Show when={error()}>
        <p class="errorline" role="alert">
          {error()}
        </p>
      </Show>
    </div>
  )
}
