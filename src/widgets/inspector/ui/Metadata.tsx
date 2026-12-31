import { For, Show } from 'solid-js'
import { I } from '../../../shared/ui/index.ts'
import { commit, sd, work, show } from '../../../entities/workspace/index.ts'

export function Metadata() {
  const source = () => work().dependencies?.[sd().baseDefinition.split('|')[0]]
  return (
    <>
      <div class="subheading">
        Profile details
        <button class="link" disabled={sd().type === 'Extension'} onClick={() => show('New child profile')}>
          <I n="GitBranch" s={14} />
          Derive profile
        </button>
      </div>
      <div class="two">
        <label>
          Name
          <input value={sd().name} readonly />
        </label>
        <label>
          Status
          <select
            value={sd().status}
            onChange={(e) => {
              const status = e.currentTarget.value
              commit((_, p) => (p.status = status))
            }}
          >
            <For each={['draft', 'active', 'retired', 'unknown']}>
              {(v) => <option value={v}>{v}</option>}
            </For>
          </select>
        </label>
      </div>
      <For each={['title', 'version', 'publisher', 'description']}>
        {(n) => (
          <label>
            {n[0].toUpperCase() + n.slice(1)}
            <input
              value={sd()[n] || ''}
              onChange={(e) => {
                const value = e.currentTarget.value
                commit((_, p) => {
                  if (value) p[n] = value
                  else delete p[n]
                })
              }}
            />
          </label>
        )}
      </For>
      <label>
        Canonical URL
        <input value={sd().url} readonly />
      </label>
      <label>
        Extends
        <input readonly value={sd().baseDefinition} />
      </label>
      <Show when={source()}>
        <button class="link" onClick={() => show('Package source')}>
          <I n="Package" s={14} /> {source()?.name}#{source()?.version} · View source
        </button>
      </Show>
    </>
  )
}
