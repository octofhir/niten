import { For, Show, createSignal } from 'solid-js'
import {
  all,
  base,
  element,
  key,
  own,
  core,
  edit,
  remove,
  show,
  checkCanonical,
} from '../../../entities/workspace/index.ts'
import { DialogForm } from '../../../shared/ui/index.ts'

export function ResetElement() {
  const id = key()
  return (
    <DialogForm title="Reset element" onSave={() => remove()} onClose={() => show('')}>
      <p>
        Remove local rules for <b>{id}</b>? Removing a local slice also clears its child rules. You can
        undo this.
      </p>
    </DialogForm>
  )
}

export function RestrictTypes() {
  const el = element()
  const b = base()
  const local = own()
  const [selected, setSelected] = createSignal<string[]>(el.type?.map((t) => t.code) || [])
  const [targetsText, setTargetsText] = createSignal<string>(
    el.type?.find((t) => ['Reference', 'CodeableReference'].includes(t.code))?.targetProfile?.join('\n') || ''
  )

  function save(form: FormData) {
    if (!selected().length) throw Error('Select at least one type.')
    const targets = [...new Set(String(form.get('target') || '').split(/\s+/).filter(Boolean))]
    targets.forEach(checkCanonical)
    const type = b.type
      .filter((t) => selected().includes(t.code))
      .flatMap((t) => {
        const localTypes = local.type?.filter((candidate) => candidate.code === t.code)
        const source = localTypes?.length ? localTypes : [t]
        if (!['Reference', 'CodeableReference'].includes(t.code)) return source
        return source.map((ref) => {
          const next = { ...ref }
          if (targets.length) next.targetProfile = targets
          else if (t.targetProfile) next.targetProfile = t.targetProfile
          else delete next.targetProfile
          return next
        })
      })
    edit({ type })
  }

  return (
    <DialogForm title="Restrict types" onSave={save} onClose={() => show('')}>
      <div class="tags">
        <For each={b.type || []}>
          {(t) => (
            <label class="check">
              <input
                type="checkbox"
                checked={selected().includes(t.code)}
                onChange={(e) =>
                  setSelected((a) =>
                    a.includes(t.code) ? a.filter((v) => v !== t.code) : [...a, t.code]
                  )
                }
              />
              {t.code}
            </label>
          )}
        </For>
      </div>
      <Show when={selected().some((c) => ['Reference', 'CodeableReference'].includes(c))}>
        <label>
          Target profile URLs · one per line
          <textarea
            name="target"
            rows={4}
            spellcheck={false}
            value={targetsText()}
            onInput={(e) => setTargetsText(e.currentTarget.value)}
          />
        </label>
        <label>
          Add a workspace target
          <select
            name="workspace-target"
            onChange={(e) => {
              const url = e.currentTarget.value
              if (url)
                setTargetsText(
                  [...new Set([...targetsText().split(/\s+/).filter(Boolean), url])].join('\n')
                )
              e.currentTarget.value = ''
            }}
          >
            <option value="">Select profile…</option>
            <For each={all().filter((p) => p.type !== 'Extension')}>
              {(p) => (
                <option value={p.url}>
                  {p.name} · {p.type}
                </option>
              )}
            </For>
          </select>
        </label>
        <p>Leave the URL list empty to restore inherited targets.</p>
      </Show>
    </DialogForm>
  )
}

export function ConstrainValue() {
  const el = element()
  const local = own()
  const fixed = Object.keys(local).find((k) => /^(fixed|pattern)[A-Z]/.test(k))
  const fixedValue = fixed && local[fixed]
  const [mode, setMode] = createSignal(fixed?.startsWith('pattern') ? 'pattern' : 'fixed')

  function save(form: FormData) {
    const code = el.type[0].code
    const value = String(form.get('value') || '').trim()
    const out =
      /^(integer|boolean|positiveInt|unsignedInt|decimal)$/.test(code) ||
      core[code]?.kind === 'complex-type'
        ? JSON.parse(value)
        : value
    if (code === 'boolean' && typeof out !== 'boolean') throw Error('Use true or false.')
    if (
      ['integer', 'positiveInt', 'unsignedInt'].includes(code) &&
      (!Number.isInteger(out) ||
        (code === 'positiveInt' && out < 1) ||
        (code === 'unsignedInt' && out < 0))
    )
      throw Error('Enter a valid ' + code + '.')
    if (code === 'decimal' && !Number.isFinite(out)) throw Error('Enter a decimal number.')
    if (core[code]?.kind === 'complex-type' && (!out || typeof out !== 'object' || Array.isArray(out)))
      throw Error('Enter a JSON object for ' + code + '.')
    if (out === '') throw Error('Enter a non-empty ' + code + ' value.')
    const patch: any = {}
    for (const k of Object.keys(el))
      if (/^(fixed|pattern)[A-Z]/.test(k)) {
        if (!Object.hasOwn(local, k)) throw Error('The base already constrains this value.')
        patch[k] = null
      }
    patch[mode() + code[0].toUpperCase() + code.slice(1)] = out
    edit(patch)
  }

  return (
    <DialogForm title="Fixed or pattern value" onSave={save} onClose={() => show('')}>
      <label>
        Mode
        <select name="mode" value={mode()} onChange={(e) => setMode(e.currentTarget.value)}>
          <option>fixed</option>
          <option>pattern</option>
        </select>
      </label>
      <label>
        Value · {el.type?.[0]?.code}
        <textarea
          name="value"
          rows={5}
          value={
            typeof fixedValue === 'string' ? fixedValue : JSON.stringify(fixedValue, null, 2) || ''
          }
          placeholder="Use JSON for complex values"
          required
        />
      </label>
    </DialogForm>
  )
}
