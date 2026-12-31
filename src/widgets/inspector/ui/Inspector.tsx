import { For, Show } from 'solid-js'
import { I } from '../../../shared/ui/index.ts'
import { label, card } from '../../../entities/profile/index.ts'
import { element, key, setView, tree, view, sd, show } from '../../../entities/workspace/index.ts'
import { ElementTrail } from './ElementTrail.tsx'
import { Rules } from './Rules.tsx'
import { Metadata } from './Metadata.tsx'
import { SpecialRules } from './SpecialRules.tsx'

export function Inspector() {
  const root = () => key() === sd().type
  const tabs = () =>
    root()
      ? ['Profile', 'Extensions', 'Invariants']
      : ['Rules', 'Binding', 'Slicing', 'Extensions', 'Invariants']
  return (
    <section class="inspector">
      <ElementTrail />
      <div class="intro">
        <div class="heading">
          <span class="bigicon">
            <I n={root() ? 'Box' : 'Layers'} s={21} />
          </span>
          <h1>{root() ? sd().name : label(key())}</h1>
          <Show when={!root()}>
            <code class="range">{card(element())}</code>
          </Show>
          <Show when={tree().local.has(key())}>
            <span class="override">Override</span>
            <div class="spacer" />
            <button title="Reset element overrides" onClick={() => show('Reset element')}>
              <I n="RotateCcw" s={15} />
              Reset
            </button>
          </Show>
        </div>
        <p>{root() ? sd().title || sd().baseDefinition : element().short || element().definition || key()}</p>
      </div>
      <nav>
        <For each={tabs()}>
          {(v) => (
            <button class={v === view() ? 'active' : ''} onClick={() => setView(v)}>
              {v}
            </button>
          )}
        </For>
      </nav>
      <div class="scroll fields">
        <Show when={view() === 'Rules' && !root()}>
          <Rules />
        </Show>
        <Show when={view() === 'Profile' || (root() && view() === 'Rules')}>
          <Metadata />
        </Show>
        <SpecialRules />
      </div>
    </section>
  )
}
