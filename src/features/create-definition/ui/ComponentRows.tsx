import { createSignal, For, Show } from 'solid-js'
import { I } from '../../../shared/ui/index.ts'
import { core } from '../../../entities/workspace/index.ts'

export const valueTypes: string[] = core.Extension.elements
  .find((e) => e.id === 'Extension.value[x]')
  .type.map((t) => t.code)
export function partsFrom(form: FormData) {
  const paths = form.getAll('partPath')
  const codes = form.getAll('partCode')
  const mins = form.getAll('partMin')
  const maxes = form.getAll('partMax')
  return paths.map((p, i) => ({
    path: String(p).trim(),
    code: String(codes[i]),
    min: Number(mins[i]),
    max: String(maxes[i]).trim(),
  }))
}
export function ComponentRows() {
  let sequence = 1
  const [rows, setRows] = createSignal([0])
  return (
    <div class="component-editor">
      <p>
        Each component has a relative URL and one typed value. Use a dot to nest components, for example
        address.city. New groups start at 0..1.
      </p>
      <For each={rows()} keyed={(v) => v}>
        {(item) => (
          <div class="component-row">
            <label>
              Component path
              <input required name="partPath" placeholder={item() ? 'address.city' : 'name'} />
            </label>
            <label>
              Type
              <select name="partCode" value="string">
                <For each={valueTypes}>{(v) => <option value={v}>{v}</option>}</For>
              </select>
            </label>
            <label>
              Min
              <input required type="number" min="0" name="partMin" value="0" />
            </label>
            <label>
              Max
              <input required name="partMax" value="1" />
            </label>
            <Show when={rows().length > 1}>
              <button
                type="button"
                title="Remove component"
                onClick={() => setRows((prev) => prev.filter((v) => v !== item()))}
              >
                <I n="Trash2" s={14} />
              </button>
            </Show>
          </div>
        )}
      </For>
      <button type="button" class="link" onClick={() => setRows((prev) => [...prev, sequence++])}>
        <I n="Plus" s={14} />
        Add component
      </button>
    </div>
  )
}
