import { postJson } from '../../../shared/api/index.ts'
import { Migrate } from './Migrate.tsx'
import { PackageImpact } from './PackageImpact.tsx'
import { packageImpact, sameDefinition, type Dependencies } from '../../../entities/package/index.ts'
import { createMemo, createSignal, For, Show, untrack } from 'solid-js'
import { InstallGuide } from './InstallGuide.tsx'
import { I } from '../../../shared/ui/index.ts'
import {
  fhirVersion,
  release,
  core,
  all,
  sd,
  work,
  checkName,
  checkUrl,
  load,
  show,
  validateTerms,
} from '../../../entities/workspace/index.ts'
import { canonical, slug, type SD } from '../../../shared/fhir/index.ts'
import { entries, profile, lineage } from '../../../entities/profile/index.ts'

type Resolution = { profiles: SD[]; dependencies: Dependencies; terminology: SD[]; warnings: string[] }
const ref = (p: SD) => p.url + (p.version ? '|' + p.version : '')
const key = (p: SD) => p.name + '#' + p.version
function derive(data: Resolution, name: string, url: string) {
  checkName(name)
  checkUrl(url)
  const parent = data.profiles.at(-1)!
  const child = profile(name, parent.type, ref(parent), url, fhirVersion)
  child.id = slug(name).replaceAll('_', '-')
  if (child.id.length > 64) throw Error('Use a shorter name for the generated FHIR id.')
  if (parent.type === 'Extension' && parent.context) child.context = structuredClone(parent.context)
  const pins: Dependencies = {}
  const additions = data.profiles.filter((p) => {
    const prior = all().find((x) => x.url === p.url)
    const source = data.dependencies[p.url]
    if (!prior) {
      pins[p.url] = source
      return true
    }
    const old = work().dependencies?.[p.url]
    if (!old || key(old) !== key(source) || !sameDefinition(p, prior))
      throw Error('A different definition is already loaded for ' + p.url)
    return false
  })
  const terms = data.terminology.filter((t) => {
    const prior = work().terminology.find((x) => x.url === t.url && x.resourceType === t.resourceType)
    if (prior && !sameDefinition(t, prior)) throw Error('Conflicting terminology for ' + t.url)
    return !prior
  })
  load([child, ...additions], false, {}, validateTerms(terms), pins)
}

export function PackageDialog(props: { source: boolean }) {
  const [locked, lock] = createSignal(false)
  const [packages, setPackages] = createSignal<SD[]>([])
  const [notice, setNotice] = createSignal('')
  const [selected, select] = createSignal('')
  const [profiles, setProfiles] = createSignal<SD[]>([])
  const [query, filter] = createSignal('')
  const [data, preview] = createSignal<Resolution | undefined>(
    props.source
      ? {
          profiles: untrack(() => lineage(sd(), all()).slice(0, -1)),
          dependencies: untrack(() => work().dependencies!),
          terminology: [],
          warnings: [],
        }
      : undefined
  )
  const [missing, setMissing] = createSignal<SD[]>([])
  const impact = createMemo(() => {
    const candidate = data()
    if (!candidate || props.source) return
    try {
      return packageImpact(work(), candidate, core)
    } catch {
      return null
    }
  })
  const [warnings, warn] = createSignal<string[]>([])
  const [busy, setBusy] = createSignal('')
  const [error, fail] = createSignal('')
  const [name, rename] = createSignal('')
  const [url, setUrl] = createSignal('')
  let request = 0
  async function run(action: string, p?: SD, choice = selected(), installed?: SD) {
    const token = ++request
    fail('')
    preview(undefined)
    setBusy(
      action === 'list'
        ? 'Reading local packages…'
        : action === 'search'
        ? 'Reading profiles…'
        : 'Resolving inheritance…'
    )
    if (action !== 'resolve') {
      setMissing([])
      warn([])
      setProfiles([])
      filter('')
    }
    const pkg = installed ?? packages().find((x) => key(x) === choice)
    try {
      const result = await postJson('packages', {
        action,
        fhirVersion,
        name: pkg?.name,
        version: pkg?.version,
        url: p ? ref(p) : undefined,
      })
      if (token !== request) return
      if (action === 'list') setPackages(result.packages)
      else if (action === 'search') {
        setProfiles(result.profiles)
        setMissing(result.missing ?? [])
        warn(result.warnings ?? [])
      } else {
        preview(result)
        rename('')
        setUrl('')
      }
    } catch (e: any) {
      if (token === request) fail(e.message)
    } finally {
      if (token === request) setBusy('')
    }
  }
  if (!props.source) queueMicrotask(() => void run('list'))
  const hits = () =>
    profiles().filter((p) =>
      [p.name, p.title, p.type, p.url].join(' ').toLowerCase().includes(query().trim().toLowerCase())
    )
  async function installed(pkg: SD, dependency = false) {
    const choice = key(pkg)
    setPackages((prev) => [pkg, ...prev.filter((p) => key(p) !== choice)])
    setNotice('Installed ' + choice)
    if (dependency && selected()) {
      await run('search', undefined, selected())
      return
    }
    select(choice)
    await run('search', undefined, choice, pkg)
  }
  const close = () => {
    if (!locked()) show('')
  }
  return (
    <div
      class="overlay"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <form
        class="modal package-dialog"
        inert={locked()}
        role="dialog"
        aria-modal="true"
        aria-label="Packages"
        onSubmit={(e) => {
          e.preventDefault()
          if (data() && !props.source && impact() === undefined)
            try {
              derive(data()!, name().trim(), url().trim() || canonical + slug(name().trim()))
            } catch (err: any) {
              fail(err.message)
            }
        }}
      >
        <div class="modalhead">
          <strong>
            {props.source ? 'Package source' : 'Derive from a package'} · {release}
          </strong>
          <button type="button" aria-label="Close" onClick={close}>
            <I n="X" />
          </button>
        </div>
        <div class="modalbody scroll">
          <Show when={!props.source}>
            <label>
              Installed package
              <select
                value={selected()}
                onChange={(e) => {
                  setNotice('')
                  select(e.currentTarget.value)
                  void run('search', undefined, e.currentTarget.value)
                }}
              >
                <option value="" disabled>
                  Choose package and version
                </option>
                <For each={packages()}>{(p) => <option value={key(p)}>{key(p)}</option>}</For>
              </select>
            </label>
            <Show when={!data()}>
              <InstallGuide missing={missing()} packages={packages()} installed={installed} />
            </Show>
            <Show when={notice()}>
              <div role="status" class="green">
                {notice()}
              </div>
            </Show>
            <Show when={!busy() && !selected()}>
              <p>Browse guides from Niten, the local FHIR cache and Canonical Manager.</p>
            </Show>
            <Show when={!data() && warnings().length}>
              <details class="source-rules">
                <summary>{warnings().length} package index warnings</summary>
                <For each={warnings()}>{(w) => <p>{w}</p>}</For>
              </details>
            </Show>
            <Show when={profiles().length > 0 && !data()}>
              <label>
                Find a base profile
                <input
                  type="search"
                  placeholder="Name, type or canonical URL"
                  value={query()}
                  onInput={(e) => filter(e.currentTarget.value)}
                />
              </label>
              <div class="package-list scroll">
                <For each={hits()}>
                  {(p) => (
                    <button
                      type="button"
                      class="lineitem"
                      title={ref(p)}
                      onClick={() => void run('resolve', p)}
                    >
                      <I n="GitBranch" s={14} />
                      {p.name}
                      <small>{p.type}</small>
                    </button>
                  )}
                </For>
              </div>
            </Show>
            <Show when={selected() && !busy() && !hits().length && !error()}>
              <p>No matching resource profiles or extensions.</p>
            </Show>
          </Show>
          <Show when={busy()}>
            <p>{busy()}</p>
          </Show>
          <Show when={data()}>
            <Show when={!props.source}>
              <button
                type="button"
                class="link"
                onClick={() => {
                  preview(undefined)
                  fail('')
                }}
              >
                ← Choose another profile
              </button>
            </Show>
            <Show when={impact()}>
              <PackageImpact impact={impact()!} />
              <Migrate
                incoming={data()!}
                blocked={!impact()!.affected.length || impact()!.affected.some((p) => p.issues.length > 0)}
                lock={lock}
              />
            </Show>
            <Show when={impact() === null}>
              <div role="alert" class="errorline">
                Could not compare this parent chain. Your workspace is unchanged.
              </div>
            </Show>
            <For each={data()!.profiles}>
              {(p) => (
                <details class="source-rules" open={props.source}>
                  <summary>
                    {p.name} · {entries(p).length} differential elements
                  </summary>
                  <p>
                    {key(data()!.dependencies[p.url])} · {ref(p)}
                  </p>
                  <For each={entries(p)}>
                    {(rule) => (
                      <details>
                        <summary>
                          {rule.id} {rule.min ?? '–'}..{rule.max ?? '–'} {rule.mustSupport ? 'MS' : ''}
                        </summary>
                        <pre>{JSON.stringify(rule, null, 2)}</pre>
                      </details>
                    )}
                  </For>
                </details>
              )}
            </For>
            <Show when={!props.source}>
              <small>Read-only parents · {data()!.terminology.length} linked terminology resources</small>
              <Show when={data()!.warnings.length}>
                <details class="source-rules">
                  <summary>{data()!.warnings.length} package warnings · validation may be incomplete</summary>
                  <For each={data()!.warnings}>{(w) => <p>{w}</p>}</For>
                </details>
              </Show>
              <Show when={impact() === undefined}>
                <label>
                  Child profile name
                  <input
                    required
                    placeholder="ClinicPatient"
                    value={name()}
                    onInput={(e) => rename(e.currentTarget.value)}
                  />
                </label>
                <label>
                  Canonical URL
                  <input
                    placeholder={canonical + slug(name())}
                    value={url()}
                    onInput={(e) => setUrl(e.currentTarget.value)}
                  />
                </label>
              </Show>
            </Show>
          </Show>
          <Show when={error()}>
            <div class="errorline" role="alert">
              {error()}
            </div>
          </Show>
        </div>
        <div class="actions">
          <button type="button" onClick={close}>
            {props.source ? 'Close' : 'Cancel'}
          </button>
          <Show when={!props.source}>
            <button
              class="primary"
              disabled={!data() || impact() !== undefined || !name().trim()}
              type="submit"
            >
              Create child
            </button>
          </Show>
        </div>
      </form>
    </div>
  )
}
