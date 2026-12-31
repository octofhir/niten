import { For, Show, createSignal } from 'solid-js'
import { profile, extension, complexExtension, addParts } from '../../../entities/profile/index.ts'
import { canonical, slug } from '../../../shared/fhir/index.ts'
import {
  fhirVersion,
  release,
  canStartClean,
  all,
  sd,
  work,
  show,
  toast,
  commit,
  load,
  checkName,
  checkUrl,
  kinds,
} from '../../../entities/workspace/index.ts'
import { ComponentRows, partsFrom, valueTypes } from './ComponentRows.tsx'
import { DialogForm } from '../../../shared/ui/index.ts'

type Creation = 'New profile' | 'New child profile' | 'New extension' | 'Start a profile'

export function CreateDefinition(props: { title: Creation }) {
  const d = props.title
  const fresh = d === 'Start a profile'
  const [name, setName] = createSignal(''),
    [type, setType] = createSignal(d === 'New child profile' ? sd().url : 'Patient')
  const [url, setURL] = createSignal('')
  const [complex, setComplex] = createSignal(false)
  const [extType, selectType] = createSignal('string')
  const [context, setContext] = createSignal<string>(sd().type === 'Extension' ? 'Patient' : sd().type)
  const sourceName = () => {
    const text = name().trim()
    return fresh ? text.replace(/(^|[ -]+)([a-zA-Z])/g, (_, space, letter) => letter.toUpperCase()) : text
  }
  const uri = () => url().trim() || canonical + slug(sourceName())

  function createExt(f: FormData) {
    const contexts = [
      ...new Set(
        context()
          .split(',')
          .map((c) => c.trim())
      ),
    ]
    if (contexts.some((c) => !/^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*(?:\[x\])?)*$/.test(c)))
      throw Error('Use element paths separated by commas, such as Patient, Observation.code.')
    const definition = complex()
      ? complexExtension(sourceName(), uri(), fhirVersion, partsFrom(f), valueTypes)
      : extension(sourceName(), extType(), contexts[0], uri(), fhirVersion)
    definition.context = contexts.map((expression) => ({ type: 'element', expression }))
    return definition
  }

  function create(form: FormData) {
    checkName(sourceName())
    checkUrl(uri())
    if (d === 'New extension') {
      load([createExt(form)])
      toast('Definition created. Select a profile to attach it.')
      return
    }
    const p = fresh ? undefined : all().find((p) => p.url === type())
    const created = profile(
      sourceName(),
      p?.type || type(),
      p && work().dependencies?.[p.url] && p.version ? p.url + '|' + p.version : p?.url,
      uri(),
      fhirVersion
    )
    if (fresh && sourceName() !== name().trim()) created.title = name().trim()
    if (fresh && (!canStartClean() || !kinds.includes(type())))
      throw Error('The workspace changed. Close this window and choose New profile.')
    load([created], fresh, fresh ? { [created.url]: [] } : {})
    if (fresh) toast('Profile created. Select a field in Explorer to define its rules.')
  }

  return (
    <DialogForm title={d} wide={complex()} onSave={create} submitLabel="Create" onClose={() => show('')}>
      <Show when={fresh}>
        <p>Start with a single {release} profile. The sample profiles and examples will stay out of your project.</p>
      </Show>
      <label>
        Name
        <input
          required
          placeholder={fresh ? 'Clinic Patient' : d === 'New extension' ? 'BirthPlace' : 'ClinicPatient'}
          value={name()}
          onInput={(e) => setName(e.currentTarget.value)}
        />
      </label>
      <Show when={fresh && name().trim()}>
        <small class="profile-name-preview">
          FHIR name <code>{sourceName()}</code>
        </small>
      </Show>
      <Show
        when={d !== 'New extension'}
        fallback={
          <>
            <label>
              Context · comma-separated element paths
              <input value={context()} onInput={(e) => setContext(e.currentTarget.value)} required />
            </label>
            <label class="check">
              <input
                type="checkbox"
                checked={complex()}
                onChange={(e) => setComplex(e.currentTarget.checked)}
              />
              Complex extension
            </label>
            <Show
              when={complex()}
              fallback={
                <label>
                  Value type
                  <select value={extType()} onChange={(e) => selectType(e.currentTarget.value)}>
                    <For each={valueTypes}>
                      {(code) => <option value={code}>{code}</option>}
                    </For>
                  </select>
                </label>
              }
            >
              <ComponentRows />
            </Show>
          </>
        }
      >
        <label>
          {fresh ? 'Base resource' : 'Extends'}
          <select value={type()} onChange={(e) => setType(e.currentTarget.value)}>
            <Show when={!fresh}>
              <optgroup label="Workspace profiles">
                <For each={all().filter((p) => p.type !== 'Extension')}>
                  {(p) => (
                    <option value={p.url}>
                      {p.name} · {p.type}
                    </option>
                  )}
                </For>
              </optgroup>
            </Show>
            <optgroup label="Base resources">
              <For each={kinds}>{(v) => <option value={v}>{v}</option>}</For>
            </optgroup>
          </select>
        </label>
      </Show>
      <label>
        Canonical URL
        <input
          placeholder={canonical + slug(sourceName())}
          value={url()}
          onInput={(e) => setURL(e.currentTarget.value)}
        />
      </label>
      <Show when={fresh}>
        <p>The canonical URL identifies your profile. Use your organization’s URL or leave this blank for a practice URL under example.org.</p>
      </Show>
      <Show when={!fresh}>
        <button
          type="button"
          class="link"
          onClick={() => show(d === 'New extension' ? 'New profile' : 'New extension')}
        >
          {d === 'New extension' ? 'Create profile instead' : 'Create extension instead'}
        </button>
      </Show>
    </DialogForm>
  )
}

export function AddComponents() {
  function add(form: FormData) {
    commit((_, p) => addParts(p, partsFrom(form), valueTypes))
  }

  return (
    <DialogForm title="Add components" wide onSave={add} onClose={() => show('')}>
      <ComponentRows />
    </DialogForm>
  )
}
