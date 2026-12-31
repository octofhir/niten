import { For, Show } from 'solid-js'
import { I } from '../../../shared/ui/index.ts'
import { label, parent, card, typeNames } from '../../../entities/profile/index.ts'
import { choose, element, key, own, tree, view, edit, sd, show } from '../../../entities/workspace/index.ts'
import { editInvariant } from '../../../features/edit-constraints/index.ts'

export function SpecialRules() {
  const repeat = () => element().max === '*' || Number(element().max) > 1
  const extensionPath = () =>
    key() === sd().type
      ? sd().type + '.extension'
      : element().type?.[0]?.code === 'Extension'
      ? key()
      : key() + '.extension'
  return (
    <>
      <Show when={view() === 'Binding'}>
        <div class="subheading">Terminology binding</div>
        <p>Constrain the permitted values for coded elements.</p>
        <Show when={element().binding}>
          <label>
            Value set<div class="block">{element().binding.valueSet || element().binding.description}</div>
          </label>
          <label>
            Strength<div class="block">{element().binding.strength}</div>
          </label>
        </Show>
        <Show
          when={typeNames(element()).some((t) =>
            ['code', 'Coding', 'CodeableConcept', 'CodeableReference', 'Quantity', 'string', 'uri'].includes(
              t
            )
          )}
          fallback={<p class="empty">Select a coded element to add a binding.</p>}
        >
          <button class="border" onClick={() => show('Value set binding')}>
            {element().binding ? 'Edit binding' : 'Add binding'}
          </button>
        </Show>
        <Show when={own().binding}>
          <button onClick={() => edit({ binding: null })}>Reset binding</button>
        </Show>
      </Show>
      <Show when={view() === 'Slicing'}>
        <div class="subheading">Slice group</div>
        <p>Differentiate entries of a repeating element using a discriminator.</p>
        <Show when={element().slicing}>
          <div class="block">
            {element().slicing.rules} ·{' '}
            {element()
              .slicing.discriminator?.map((d) => d.type + ' on ' + d.path)
              .join(', ')}
          </div>
        </Show>
        <For each={(tree().children.get(key()) || []).filter((id) => tree().elements.get(id)?.sliceName)}>
          {(id) => (
            <button class="lineitem" onClick={() => choose(id)}>
              <I n="Split" />
              {label(id)} <small>{card(tree().elements.get(id))}</small>
              <I n="ChevronRight" />
            </button>
          )}
        </For>
        <Show
          when={repeat() && key() !== sd().type}
          fallback={<p class="empty">Select a repeating field such as identifier or telecom.</p>}
        >
          <button class="border" onClick={() => show('Add slice')}>
            <I n="Plus" />
            {element().sliceName ? 'Add reslice' : 'Add slice'}
          </button>
        </Show>
      </Show>
      <Show when={view() === 'Extensions'}>
        <div class="subheading">Extensions</div>
        <Show
          when={
            sd().type === 'Extension' &&
            key() === 'Extension' &&
            tree().elements.get('Extension.value[x]')?.max === '0'
          }
        >
          <button class="border" onClick={() => show('Add components')}>
            <I n="Plus" s={14} />
            Add components
          </button>
          <p>Select an existing component to edit its cardinality, binding or value restrictions.</p>
        </Show>
        <p>Attach a reusable extension to this element. Its own definition stays in the workspace.</p>
        <For
          each={tree().ids.filter(
            (k) => k.startsWith(extensionPath() + ':') && parent(k) === extensionPath()
          )}
        >
          {(k) => (
            <button class="lineitem" onClick={() => choose(k)}>
              <I n="Puzzle" />
              {label(k)}
              <I n="ChevronRight" />
            </button>
          )}
        </For>
        <button class="border" onClick={() => show('Add extension')}>
          <I n="Plus" />
          Add extension
        </button>
      </Show>
      <Show when={view() === 'Invariants'}>
        <div class="subheading">FHIRPath invariants</div>
        <p>Examples run against local and inherited FHIRPath rules. Warnings are shown separately.</p>
        <For each={element().constraint || []}>
          {(c) => (
            <div class="block">
              <b>
                {c.key} · {c.severity}
              </b>
              <p>{c.human}</p>
              <code>{c.expression}</code>
              <Show when={own().constraint?.some((x) => x.key === c.key)}>
                <button class="link" onClick={() => editInvariant(c.key)}>
                  Edit
                </button>
                <button
                  onClick={() => {
                    const rest = own().constraint.filter((x) => x.key !== c.key)
                    edit({ constraint: rest.length ? rest : null })
                  }}
                >
                  Remove
                </button>
              </Show>
            </div>
          )}
        </For>
        <button class="border" onClick={() => show('Add invariant')}>
          <I n="Plus" />
          Add invariant
        </button>
      </Show>
    </>
  )
}
