import { For } from 'solid-js'
import { project, release, all, show, terms } from '../../../entities/workspace/index.ts'
import { DialogForm, I } from '../../../shared/ui/index.ts'

export function WorkspaceMenu() {
  const actions = [
    ['Open IG folder', 'FolderOpen'],
    ['New profile', 'Plus'],
    ['Edit guide pages', 'BookOpen'],
    ['Build IG package', 'Plus'],
    ['Packages', 'Plus'],
    ['New child profile', 'Plus'],
    ['New extension', 'Plus'],
    ['Terminology', 'Database'],
    ...(project ? [] : [['FHIR release', 'Package']]),
    ['Version history', 'Database'],
    ['Import', 'Upload'],
    ['Export', 'Download'],
  ]

  return (
    <DialogForm title="Workspace" onClose={() => show('')}>
      <For each={actions}>
        {([title, icon]) => (
          <button class="lineitem" type="button" onClick={() => show(title)}>
            <I n={icon} />
            {title}
          </button>
        )}
      </For>
      <p>
        Local project · {release} · {all().length} definitions · {terms().length} terminology resources.
        Use Export → Workspace to back up the current workspace.
      </p>
    </DialogForm>
  )
}
