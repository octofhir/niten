import { createSignal, For, Show } from 'solid-js'
import { fhirVersion, release } from './activeRelease'
import { api } from './state'
import type { SD } from './model'
import { I } from './icons'

type Version = { version: string; integrity: string; date: string }
export function InstallGuide(props: {
  missing: SD[]
  packages: SD[]
  installed: (pkg: SD, dependency?: boolean) => Promise<void>
}) {
  const [id, setId] = createSignal('')
  const [versions, list] = createSignal<Version[]>([])
  const [choice, choose] = createSignal('')
  const [busy, wait] = createSignal('')
  const [error, fail] = createSignal('')
  const [expanded, expand] = createSignal(false)
  const existing = (version: string) =>
    props.packages.some((p) => p.name === id().trim() && p.version === version)
  async function attempt(label: string, action: () => Promise<void>) {
    if (busy()) return
    fail('')
    wait(label)
    try {
      await action()
    } catch (e: any) {
      fail(e.message)
    } finally {
      wait('')
    }
  }
  function reset() {
    list([])
    choose('')
    fail('')
  }
  function lookup() {
    const name = id().trim()
    void attempt('Checking packages2.fhir.org…', async () => {
      const result = await api('packages/versions', { name, fhirVersion })
      list(result.versions)
      choose('')
      if (!result.versions.length)
        throw Error('No versions with a SHA-512 checksum for ' + release + '. Try a local archive.')
    })
  }
  async function done(pkg: SD) {
    await props.installed(pkg)
    expand(false)
    reset()
    setId('')
  }
  function install() {
    const row = versions().find((v) => v.version === choice())
    if (!row || existing(row.version)) return
    void attempt('Downloading and verifying ' + id() + '#' + row.version + '…', async () => {
      await done(
        await api('packages/install', {
          name: id().trim(),
          version: row.version,
          integrity: row.integrity,
          fhirVersion,
        })
      )
    })
  }
  function dependency(p: SD) {
    void attempt('Checking ' + p.name + '#' + p.version + '…', async () => {
      const { versions } = await api('packages/versions', { name: p.name, fhirVersion })
      const row = versions.find((v) => v.version === p.version)
      if (!row) throw Error('Exact version unavailable for ' + release + '. Install a local archive.')
      const pkg = await api('packages/install', {
        name: p.name,
        version: p.version,
        integrity: row.integrity,
        fhirVersion,
      })
      await props.installed(pkg, true)
    })
  }
  function upload(file: File) {
    void attempt('Reading local package…', async () => {
      if (file.size > 32 * 1024 * 1024) throw Error('Archive exceeds 32 MiB.')
      const response = await fetch('/api/packages/upload', {
        method: 'POST',
        body: file,
        headers: { 'Content-Type': 'application/gzip', 'X-FHIR-Version': fhirVersion },
      })
      const result = await response.json()
      if (result.error) throw Error(result.error)
      await done(result)
    })
  }
  return (
    <div class="installer">
      <button
        type="button"
        class="link"
        aria-expanded={expanded() ? 'true' : 'false'}
        onClick={() => expand(!expanded())}
      >
        <I n={expanded() ? 'ChevronDown' : 'Plus'} s={14} />
        Install package
      </button>
      <Show when={props.missing.length}>
        <details class="source-rules missing-packages">
          <summary>Missing dependencies · {props.missing.length}</summary>
          <p>
            Install an exact version from the FHIR registry. This sends its ID and version to the registry and
            CDN.
          </p>
          <For each={props.missing}>
            {(p) => (
              <button type="button" class="lineitem" disabled={!!busy()} onClick={() => dependency(p)}>
                <I n="Download" s={14} />
                Install {p.name}#{p.version}
              </button>
            )}
          </For>
        </details>
      </Show>
      <Show when={expanded()}>
        <div class="install-box">
          <label>
            Package ID
            <div class="package-input">
              <input
                placeholder="hl7.fhir.us.core"
                value={id()}
                disabled={!!busy()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    lookup()
                  }
                }}
                onInput={(e) => {
                  setId(e.currentTarget.value)
                  reset()
                }}
              />
              <button type="button" class="border" disabled={!!busy() || !id().trim()} onClick={lookup}>
                Find versions
              </button>
            </div>
          </label>
          <Show when={versions().length}>
            <label>
              Compatible versions · {release}
              <div class="package-input">
                <select
                  aria-label="Compatible versions"
                  value={choice()}
                  disabled={!!busy()}
                  onChange={(e) => choose(e.currentTarget.value)}
                >
                  <option value="" disabled>
                    Select a version
                  </option>
                  <For each={versions()}>
                    {(v) => (
                      <option value={v.version} disabled={existing(v.version)}>
                        {v.version} · {v.date}
                        {existing(v.version) ? ' · installed' : ''}
                      </option>
                    )}
                  </For>
                </select>
                <button
                  type="button"
                  class="primary"
                  disabled={!!busy() || !choice() || existing(choice())}
                  onClick={install}
                >
                  Install
                </button>
              </div>
            </label>
          </Show>
          <small>
            Lookup sends only the package ID to packages2.fhir.org. Install downloads the selected version
            from the FHIR CDN.
          </small>
          <label>
            Local archive · .tgz or .tar.gz
            <input
              type="file"
              accept=".tgz,.tar.gz"
              disabled={!!busy()}
              onChange={(e) => {
                const f = e.currentTarget.files?.[0]
                e.currentTarget.value = ''
                if (f) upload(f)
              }}
            />
          </label>
          <small>
            Local archives stay on this machine. Install dependencies separately. Maximum archive size 32 MiB.
          </small>
        </div>
      </Show>
      <Show when={busy()}>
        <div role="status">{busy()}</div>
      </Show>
      <Show when={error()}>
        <div role="alert" class="errorline">
          {error()}
        </div>
      </Show>
    </div>
  )
}
