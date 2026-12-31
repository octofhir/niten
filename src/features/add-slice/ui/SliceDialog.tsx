import { createSignal, For, Show } from 'solid-js'
import { label, pathOf } from '../../../entities/profile/index.ts'
import { addSlice, all, sd, element, key, tree, show } from '../../../entities/workspace/index.ts'
import { DialogForm } from '../../../shared/ui/index.ts'

function Cardinality() {
  return (
    <div class="two">
      <label>
        Minimum
        <input type="number" name="min" min="0" value="0" required />
      </label>
      <label>
        Maximum
        <input name="max" value="1" required />
      </label>
    </div>
  )
}

export function AddExtension() {
  const el = element()
  const id = key()
  const [ex, selectEx] = createSignal('')
  const extTarget = el.type?.[0]?.code === 'Extension' && !el.sliceName ? id : id + '.extension'
  const targetOptions = [...new Set([extTarget, sd().type + '.extension'])].filter(
    (k) => k !== sd().type + '.extension.extension'
  )
  const [where, target] = createSignal(targetOptions.at(-1)!)
  const exList = () => all().filter((p) => p.type === 'Extension' && p.url !== sd().url)
  const exChoice = () => exList().find((e) => e.url === ex())

  function attach(form: FormData) {
    const template = exChoice()
    if (!template) throw Error('Select an extension definition.')
    const pid = where().replace(/\.extension$/, '')
    const contexts = [
      pathOf(pid),
      'Element',
      ...(tree().elements.get(pid)?.type || []).map((t) => t.code),
    ]
    if (pid === sd().type && pid !== 'Extension') contexts.push('Resource', 'DomainResource')
    if (!template.context?.some((c) => c.type === 'element' && contexts.includes(c.expression)))
      throw Error('The extension context does not match ' + pid)
    const path = where()
    if (!tree().elements.has(path)) throw Error('Expand the target first.')
    const name = String(form.get('slice') || '').trim() || template.name
    addSlice(path, name, 'value', 'url', 'open', Number(form.get('min')), String(form.get('max')), template)
  }

  return (
    <DialogForm title="Add extension" onSave={attach} onClose={() => show('')}>
      <label>
        Apply to
        <select value={where()} onChange={(e) => target(e.currentTarget.value)}>
          <For each={targetOptions}>{(v) => <option>{v}</option>}</For>
        </select>
      </label>
      <label>
        Extension
        <select value={ex()} onChange={(e) => selectEx(e.currentTarget.value)} required>
          <option value="">Select definition…</option>
          <For each={exList()}>
            {(p) => (
              <option value={p.url}>
                {p.name} · {p.context?.[0]?.expression}
              </option>
            )}
          </For>
        </select>
      </label>
      <button type="button" class="link" onClick={() => show('New extension')}>
        Create reusable extension
      </button>
      <label>
        Slice name
        <input name="slice" placeholder={exChoice()?.name || 'Optional'} />
      </label>
      <Cardinality />
    </DialogForm>
  )
}

export function AddSlice() {
  const id = key()
  const slicing = element().slicing
  const [more, setMore] = createSignal<number[]>((slicing?.discriminator || []).slice(1).map((_, i) => i))
  const [rule, setKind] = createSignal(slicing?.discriminator?.[0]?.type || 'value')
  const [def, setDef] = createSignal(
    slicing?.discriminator?.[0]?.path || (['identifier', 'telecom'].includes(label(id)) ? 'system' : '$this')
  )

  function save(f: FormData) {
    const val = (k: string) => String(f.get(k) || '').trim()
    addSlice(
      id,
      val('slice'),
      rule(),
      def().trim(),
      slicing?.rules || val('rules'),
      Number(f.get('min')),
      String(f.get('max')),
      undefined,
      rule() === 'value' ? val('fixed') : '',
      more().map((i) => {
        const inherited = slicing?.discriminator?.[i + 1]
        const type = inherited?.type || val('kind' + i)
        return {
          type,
          path: inherited?.path || val('path' + i),
          fixed: type === 'value' ? val('fixed' + i) : '',
        }
      }),
      slicing?.ordered ?? f.has('ordered')
    )
  }

  return (
    <DialogForm title="Add slice" onSave={save} onClose={() => show('')}>
      <label>
        Slice name
        <input placeholder="official" name="slice" required />
      </label>
      <div class="two">
        <label>
          Discriminator
          <select disabled={!!slicing} value={rule()} onChange={(e) => setKind(e.currentTarget.value)}>
            <For each={['value', 'pattern', 'type', 'exists', 'profile']}>
              {(v) => <option>{v}</option>}
            </For>
          </select>
        </label>
        <label>
          Path
          <input
            disabled={!!slicing}
            value={def()}
            onInput={(e) => setDef(e.currentTarget.value)}
            required
          />
        </label>
      </div>
      <Show when={rule() === 'value'}>
        <label>
          Fixed discriminator value
          <input name="fixed" placeholder="e.g. https://example.org/mrn" />
        </label>
      </Show>
      <For each={more()}>
        {(i) => {
          const inherited = slicing?.discriminator?.[i + 1]
          const [kind, change] = createSignal(inherited?.type || 'value')
          return (
            <div class="source-rules">
              <div class="two">
                <label>
                  Discriminator {i + 2}
                  <select
                    name={'kind' + i}
                    disabled={!!inherited}
                    value={kind()}
                    onChange={(e) => change(e.currentTarget.value)}
                  >
                    <For each={['value', 'pattern', 'type', 'exists', 'profile']}>
                      {(v) => <option>{v}</option>}
                    </For>
                  </select>
                </label>
                <label>
                  Path
                  <input
                    name={'path' + i}
                    disabled={!!inherited}
                    value={inherited?.path || ''}
                    required
                  />
                </label>
              </div>
              <Show when={kind() === 'value'}>
                <label>
                  Fixed discriminator value
                  <input name={'fixed' + i} />
                </label>
              </Show>
            </div>
          )
        }}
      </For>
      <Show when={!slicing}>
        <div class="two">
          <button type="button" class="border" onClick={() => setMore((v) => [...v, v.length])}>
            Add discriminator
          </button>
          <Show when={more().length}>
            <button type="button" class="link" onClick={() => setMore((v) => v.slice(0, -1))}>
              Remove last
            </button>
          </Show>
        </div>
      </Show>
      <label class="check">
        <input type="checkbox" name="ordered" checked={!!slicing?.ordered} disabled={!!slicing} />
        Ordered slices
      </label>
      <label>
        Slicing rules
        <select name="rules" value={slicing?.rules || 'open'} disabled={!!slicing}>
          <option>open</option>
          <option>closed</option>
          <option>openAtEnd</option>
        </select>
      </label>
      <Cardinality />
    </DialogForm>
  )
}
