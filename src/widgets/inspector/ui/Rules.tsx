import { createMemo, For, Show } from 'solid-js'
import { I } from '../../../shared/ui/index.ts'
import { entries, card, typeNames } from '../../../entities/profile/index.ts'
import { base, element, key, own, tree, edit, show, toast, work } from '../../../entities/workspace/index.ts'

const changed = (k: string) => Object.hasOwn(own(), k)

function RuleSources() {
  const layers = createMemo(() =>
    tree().chain.flatMap((p) => {
      const rule = entries(p).find((e) => e.id === key())
      if (!rule) return []
      const { id, path, ...values } = rule
      if (!Object.keys(values).length) return []
      const pin = work().dependencies?.[p.url]
      return [{ profile: p.name, source: pin ? pin.name + '#' + pin.version : p.url, values }]
    })
  )
  return (
    <Show when={layers().length}>
      <details class="source-rules trace">
        <summary>Rule sources · {layers().length}</summary>
        <For each={layers()}>
          {(row) => (
            <section>
              <strong>{row.profile}</strong>
              <p>{row.source}</p>
              <pre>{JSON.stringify(row.values, null, 2)}</pre>
            </section>
          )}
        </For>
      </details>
    </Show>
  )
}

export function Rules() {
  const limit = (n: string, v: string, el: HTMLInputElement) => {
    const max = v === '*' ? Infinity : Number(v)
    if (
      (n === 'min' && v === '*') ||
      (!/^\d+$/.test(v) && v !== '*') ||
      (n === 'min' && (max < base().min || max > Number(element().max))) ||
      (n === 'max' && (max < element().min || max > Number(base().max)))
    ) {
      toast('Use a range within ' + card(base()))
      el.value = element()[n]
      return
    }
    edit({ [n]: v === String(base()[n]) ? null : n === 'min' ? Number(v) : v })
  }
  return (
    <>
      <Show when={tree().chain.length > 1}>
        <div class="parentline">
          <I n="GitBranch" s={13} /> Extends {tree().chain.at(-2)?.name} · {card(base())}{' '}
          {base().mustSupport ? ' · Must Support' : ''}
        </div>
        <RuleSources />
      </Show>
      <div class="subheading">
        <I n="SlidersHorizontal" s={15} />
        Cardinality
        <span class="spacer" />
        <small>
          Base <code>{card(base())}</code>
        </small>
      </div>
      <div class="two">
        <For each={['min', 'max']}>
          {(n) => (
            <label>
              {n === 'min' ? 'Minimum' : 'Maximum'}
              <input
                aria-label={n}
                class={changed(n) ? 'over' : ''}
                list={n + 'list'}
                value={element()[n]}
                onChange={(e) => limit(n, e.currentTarget.value, e.currentTarget)}
              />
              <datalist id={n + 'list'}>
                <option value="0" />
                <option value="1" />
                <Show when={n === 'max'}>
                  <option value="*" />
                </Show>
              </datalist>
            </label>
          )}
        </For>
      </div>
      <div class="subheading">
        <I n="Tag" s={15} />
        Flags
      </div>
      <div class="flags">
        <label class="check">
          <input
            type="checkbox"
            checked={!!element().mustSupport}
            disabled={!!base().mustSupport}
            onChange={(e) => edit({ mustSupport: e.currentTarget.checked || null })}
          />
          <b class="ms">S</b>Must Support
        </label>
        <label class="check">
          <input type="checkbox" checked={!!element().isModifier} disabled />
          <b class="mod">!</b>Is Modifier
          <I n="Lock" s={12} />
        </label>
      </div>
      <div class="subheading">
        <I n="Layers" s={15} />
        Data type <span class="spacer" />
        <Show
          when={
            typeNames(base()).length > 1 ||
            typeNames(element()).some((t) => ['Reference', 'CodeableReference'].includes(t))
          }
        >
          <button class="link" onClick={() => show('Restrict types')}>
            Restrict types
          </button>
        </Show>
      </div>
      <div class="tags">
        <For each={element().type || []}>
          {(t) => (
            <span class="type">
              <I n="Box" s={14} />
              {t.code}
              <For each={t.profile || t.targetProfile || []}>
                {(v) => <small title={v}>{v.split('/').pop()}</small>}
              </For>
            </span>
          )}
        </For>
        <Show when={element().type?.length === 1 && element().type[0].code !== 'BackboneElement'}>
          <button class="link" onClick={() => show('Fixed or pattern value')}>
            <I n="Plus" s={13} />
            Fixed / pattern
          </button>
        </Show>
      </div>
      <For each={Object.keys(element()).filter((n) => /^(fixed|pattern)[A-Z]/.test(n))}>
        {(n) => (
          <div class="lineitem">
            <code>
              {n} = {JSON.stringify(element()[n])}
            </code>
            <Show when={changed(n)}>
              <button title="Clear value" onClick={() => edit({ [n]: null })}>
                <I n="X" />
              </button>
            </Show>
          </div>
        )}
      </For>
      <div class="subheading">
        <I n="AlignLeft" s={15} />
        Documentation
      </div>
      <For each={['short', 'definition']}>
        {(n) => (
          <label>
            {n === 'short' ? 'Short description' : 'Definition'}
            <textarea
              rows={n === 'short' ? 1 : 3}
              value={element()[n] || ''}
              onChange={(e) =>
                edit({ [n]: e.currentTarget.value === base()[n] ? null : e.currentTarget.value })
              }
            />
          </label>
        )}
      </For>
    </>
  )
}
