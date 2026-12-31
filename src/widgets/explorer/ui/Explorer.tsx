import { createSignal, For, Show } from 'solid-js'
import { I } from '../../../shared/ui/index.ts'
import { sd, authored, focusProfile, show } from '../../../entities/workspace/index.ts'
import { ElementExplorer } from './ElementExplorer.tsx'
import { profileIcon } from '../../../entities/profile/index.ts'

export function Explorer() {
  const [project, expand] = createSignal(true)
  return (
    <aside>
      <div class="panelhead">
        <button class="section" onClick={() => expand(!project())}>
          <I n="ChevronDown" s={14} />
          Explorer
        </button>
        <div class="spacer" />
        <button title="Open IG folder" onClick={() => show('Open IG folder')}>
          <I n="FolderOpen" s={15} />
        </button>
        <button title="Browse packages" onClick={() => show('Packages')}>
          <I n="Package" s={15} />
        </button>
        <button title="Import" onClick={() => show('Import')}>
          <I n="Upload" s={15} />
        </button>
        <button title="New profile" onClick={() => show('New profile')}>
          <I n="FilePlus2" s={16} />
        </button>
      </div>
      <Show when={project()}>
        <div class="files">
          <For each={authored()} keyed={(p) => p.url}>
            {(p) => (
              <button class={sd().url === p().url ? 'file chosen' : 'file'} onClick={() => focusProfile(p())}>
                <span class={p().type === 'Extension' ? 'gold' : 'violet'}>
                  <I n={profileIcon(p())} s={15} />
                </span>
                <span class="file-name" title={p().name}>{p().name}</span>
                <small title={"Resource type · " + p().type}>{p().type}</small>
              </button>
            )}
          </For>
        </div>
      </Show>
      <ElementExplorer />
      <button class="newext" onClick={() => show('Add extension')}>
        <I n="Puzzle" s={15} />
        Add extension
        <I n="Plus" s={14} />
      </button>
    </aside>
  )
}
