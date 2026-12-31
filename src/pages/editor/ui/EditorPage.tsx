import { useEditorShortcuts } from '../model/shortcuts.ts'
import { FolderBar } from '../../../features/sync-folder/index.ts'
import {
  project,
  fhirVersion,
  packageName,
  active,
  show,
  dialog,
  left,
  setLeft,
  right,
  setRight,
  dock,
  message,
  mobile,
  setMobile,
  validate,
  validation,
  problem,
} from '../../../entities/workspace/index.ts'
import { For, Show } from 'solid-js'
import { I } from '../../../shared/ui/index.ts'
import { entries } from '../../../entities/profile/index.ts'
import { Welcome } from '../../../features/getting-started/index.ts'
import { Inspector } from '../../../widgets/inspector/index.ts'
import { Bottom } from '../../../widgets/checks/index.ts'
import { Preview } from '../../../widgets/preview/index.ts'
import { Versions } from '../../../features/review-versions/index.ts'
import { Dialogs } from '../../../widgets/editor-dialogs/index.ts'
import { Header, Tabs } from '../../../widgets/toolbar/index.ts'
import { Explorer } from '../../../widgets/explorer/index.ts'
import { Resizer } from './Resizer.tsx'
import { checkStatus } from '../model/checkStatus.ts'

export function EditorPage() {
  validation()
  useEditorShortcuts()
  return (
    <div class="app" data-mobile={mobile()}>
      <Header />
      <Show when={problem()}>
        <div class="save-notice" role="status">
          <I n="TriangleAlert" />
          <span>{problem()}</span>
          <button onClick={() => show('Version history')}>Review saving <I n="ChevronRight" s={14} /></button>
        </div>
      </Show>
      <Welcome />
      <Tabs />
      {project && <FolderBar />}
      <div class="mobile">
        <For each={['Explorer', 'Design', 'Preview']}>
          {(v) => (
            <button
              class={mobile() === v ? 'violet' : ''}
              onClick={() => {
                if (v === 'Explorer') setLeft(true)
                if (v === 'Preview') setRight(true)
                setMobile(v)
              }}
            >
              {v}
            </button>
          )}
        </For>
      </div>
      <div class="body">
        <div class={'side ' + (!left() ? 'hide' : '')}>
          <Explorer />
          <Resizer edge="left" />
        </div>
        <main>
          <Inspector />
          <Show when={dock()}>
            <Resizer edge="bottom" />
            <Bottom />
          </Show>
        </main>
        <div class={'preview ' + (!right() ? 'hide' : '')}>
          <Resizer edge="right" />
          <Show when={right()}><Preview /></Show>
        </div>
      </div>
      <footer>
        <span>
          <I n="GitBranch" s={13} />
          Local workspace
        </span>
        <span>
          <I n="Package" s={13} />
          {packageName} · {fhirVersion}
        </span>
        <div class="spacer" />
        <span>{entries(active()).length} overrides</span>
        <button onClick={validate}>
          <span class={checkStatus().color}>
            <I n="ShieldCheck" s={14} />
            {checkStatus().text}
          </span>
        </button>
      </footer>
      <Show when={dialog()}>
        <Show when={dialog() === 'Version history'} fallback={<Dialogs />}>
          <Versions />
        </Show>
      </Show>
      <Show when={message()}>
        <div role="status" class="toast">
          {message()}
        </div>
      </Show>
    </div>
  )
}
