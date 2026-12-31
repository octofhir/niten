import { For, Show } from 'solid-js'
import { I } from '../../../shared/ui/index.ts'
import {
  all,
  url,
  tabs,
  setTabs,
  focusProfile,
  show,
  left,
  setLeft,
  right,
  setRight,
  dock,
  setDock,
} from '../../../entities/workspace/index.ts'
import { GettingStartedButton } from '../../../features/getting-started/index.ts'
import { profileIcon } from '../../../entities/profile/index.ts'

export function Tabs() {
  return (
    <div class="tabs">
      <div class="tablist">
        <For each={tabs().filter((t) => all().some((x) => x.url === t))}>
          {(t) => {
            const p = () => all().find((x) => x.url === t)
            return (
              <div class={'tab ' + (url() === t ? 'active' : '')}>
                <button onClick={() => focusProfile(p()!)}>
                  <I n={profileIcon(p() || {})} s={15} />
                  {p()?.name}
                </button>
                <Show when={tabs().length > 1}>
                  <button
                    aria-label="Close tab"
                    onClick={() => {
                      const rest = tabs().filter((v) => v !== t)
                      setTabs(rest)
                      if (t === url()) focusProfile(all().find((x) => x.url === rest[rest.length - 1])!)
                    }}
                  >
                    <I n="X" s={13} />
                  </button>
                </Show>
              </div>
            )
          }}
        </For>
        <button title="New profile" onClick={() => show('New profile')}>
          <I n="Plus" />
        </button>
      </div>
      <GettingStartedButton />
      <div class="layoutbuttons">
        <button title="Toggle explorer" class={left() ? 'lit' : ''} onClick={() => setLeft(!left())}>
          <I n="PanelLeft" />
        </button>
        <button title="Toggle bottom panel" class={dock() ? 'lit' : ''} onClick={() => setDock(!dock())}>
          <I n="PanelBottom" />
        </button>
        <button title="Toggle preview" class={right() ? 'lit' : ''} onClick={() => setRight(!right())}>
          <I n="PanelRight" />
        </button>
      </div>
    </div>
  )
}
