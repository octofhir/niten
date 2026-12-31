import { GuideDialog } from './guide'
import { fhirVersion, release } from './activeRelease'
import { releases } from './releases'
import { status as saveStatus } from './persistence'
import { For, Show, createSignal, untrack } from 'solid-js'
import { I } from './icons'
import { agentWorkspace, reviewAgentEdit } from './agentReview'
import {
  sd,
  all,
  authored,
  dialog,
  show,
  tree,
  element,
  base,
  own,
  edit,
  remove,
  key,
  download,
  load,
  commit,
  work,
  checkName,
  checkUrl,
  kinds,
  addSlice,
  samples,
  validate,
  api,
  results,
  core,
  toast,
} from './state'
import { profile, extension, canonical, slug, label, pathOf, ordered } from './model'
import { projectFSH } from './fsh'
import { saveAs } from './panels'
import { AuthorDialog } from './author'
import { addTerms, checkCanonical, isTerm, resources, terms, validateTerms } from './authorTerms'
import { complexExtension, addParts } from './complex'
import { ComponentRows, partsFrom, valueTypes } from './components'
import { PackageDialog } from './packages'
export function Dialogs() {
  return (
    <Show when={dialog()} keyed>
      {(d) => untrack(() => Form(d))}
    </Show>
  )
}
function Form(d: string) {
  if (d === 'Build IG package' || d === 'Edit guide pages')
    return <GuideDialog editing={d === 'Edit guide pages'} />
  if (d === 'Packages' || d === 'Package source') return <PackageDialog source={d === 'Package source'} />
  if (d === 'FHIR release')
    return (
      <div
        class="overlay"
        onPointerDown={(e) => {
          if (e.target === e.currentTarget) show('')
        }}
      >
        <section role="dialog" aria-modal="true" aria-label="FHIR release" class="modal">
          <div class="modalhead">
            <h2>FHIR release</h2>
            <button aria-label="Close" onClick={() => show('')}>
              <I n="X" />
            </button>
          </div>
          <div class="modalbody scroll">
            <p>
              Each release has its own profiles, terminology and version history. Switching opens that
              workspace and keeps the current one.
            </p>
            <For each={Object.entries(releases)}>
              {([version, tag]) => (
                <button
                  class="lineitem"
                  disabled={saveStatus() === 'saving'}
                  onClick={() => {
                    if (version === fhirVersion) {
                      show('')
                      return
                    }
                    if (!['saved', 'ready'].includes(saveStatus())) {
                      show('Version history')
                      return
                    }
                    const to = new URL(location.href)
                    to.searchParams.set('release', tag)
                    location.assign(to)
                  }}
                >
                  <I n="Package" />
                  <b>{tag}</b>
                  <code>{version}</code>
                  <div class="spacer" />
                  {version === fhirVersion ? <span class="green">Current</span> : <I n="ArrowRight" />}
                </button>
              )}
            </For>
            <p>R6 uses the ballot 5 package. Check your target implementation guide before publishing.</p>
          </div>
        </section>
      </div>
    )
  if (['Add invariant', 'Edit invariant', 'Value set binding', 'Terminology'].includes(d))
    return <AuthorDialog title={d} />
  const [error, fail] = createSignal(''),
    [busy, wait] = createSignal(false)
  const [name, setName] = createSignal(''),
    [type, setType] = createSignal(d === 'New child profile' ? sd().url : 'Patient')
  const [review, setReview] = createSignal<Awaited<ReturnType<typeof reviewAgentEdit>>>()
  const [src, source] = createSignal('')
  const [ex, selectEx] = createSignal('')
  const [url, setURL] = createSignal('')
  const el = element(),
    b = base(),
    id = key()
  const slicing = el.slicing
  const extTarget = el.type?.[0]?.code === 'Extension' && !el.sliceName ? id : id + '.extension'
  const targetOptions = [...new Set([extTarget, sd().type + '.extension'])].filter(
    (k) => k !== sd().type + '.extension.extension'
  )
  const [where, target] = createSignal(targetOptions.at(-1)!)
  const [more, setMore] = createSignal<number[]>((slicing?.discriminator || []).slice(1).map((_, i) => i))
  const [rule, setKind] = createSignal(slicing?.discriminator?.[0]?.type || 'value')
  const [def, setDef] = createSignal(
    slicing?.discriminator?.[0]?.path || (['identifier', 'telecom'].includes(label(id)) ? 'system' : '$this')
  )
  const [selected, setSelected] = createSignal<string[]>(el.type?.map((t) => t.code) || [])
  const [complex, setComplex] = createSignal(false)
  const [extType, selectType] = createSignal('string')
  const local = own()
  const [context, setContext] = createSignal<string>(sd().type === 'Extension' ? 'Patient' : sd().type)
  const [max, setMax] = createSignal('1')
  const [min, setMin] = createSignal('0')
  const fixed = Object.keys(local).find((k) => /^(fixed|pattern)[A-Z]/.test(k))
  const fixedValue = fixed && local[fixed]
  const [mode, setMode] = createSignal(fixed?.startsWith('pattern') ? 'pattern' : 'fixed')
  const [targetsText, setTargetsText] = createSignal<string>(
    el.type?.find((t) => ['Reference', 'CodeableReference'].includes(t.code))?.targetProfile?.join('\n') || ''
  )
  const exList = () => all().filter((p) => p.type === 'Extension' && p.url !== sd().url)
  const exChoice = () => exList().find((e) => e.url === ex())
  const sourceName = () => name().trim()
  const uri = () => url().trim() || canonical + slug(sourceName())
  function createExt(f: FormData) {
    checkName(sourceName())
    checkUrl(uri())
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
  const close = () => show('')
  async function submit(e: SubmitEvent) {
    e.preventDefault()
    if (busy()) return
    const form = e.currentTarget as HTMLFormElement
    const f = new FormData(form)
    const val = (k: string) => String(f.get(k) || '').trim()
    fail('')
    try {
      if (d === 'Import') {
        const pending = review()
        if (pending) {
          pending.apply()
          close()
          validate()
          return
        }
        const raw = src().trim()
        // A new Import dialog can have the same title and source as a cancelled one.
        const current = () => form.isConnected && dialog() === d && src().trim() === raw
        if (!raw) throw Error('Choose a file or paste a profile.')
        if (!raw.startsWith('{') && !raw.startsWith('[')) {
          wait(true)
          const result = await api('fsh', { source: raw, fhirVersion })
          if (!current()) return
          load(result.profiles)
          if (result.warnings?.length) toast('SUSHI · ' + result.warnings[0])
        } else {
          const json = JSON.parse(raw)
          if (json.workspace && 'applied' in json) {
            wait(true)
            const proposal = await reviewAgentEdit(json)
            if (current()) setReview(proposal)
            return
          }
          if (json.niten === 1) {
            if (!confirm('Replace this workspace with the imported project? You can undo this action.'))
              return
            load(
              json.profiles,
              true,
              json.samples || {},
              validateTerms(json.terminology ?? []),
              json.dependencies,
              json.guide
            )
          } else {
            const items = resources(json)
            const definitions = items.filter((item) => !isTerm(item))
            const terminology = items.filter(isTerm)
            if (definitions.length) load(definitions, false, {}, validateTerms(terminology, terms()))
            else addTerms(terminology)
          }
        }
      } else if (d === 'New extension') {
        load([createExt(f)])
        toast('Definition created. Select a profile to attach it.')
      } else if (d === 'New profile' || d === 'New child profile') {
        checkName(sourceName())
        checkUrl(uri())
        const p = all().find((p) => p.url === type())
        load([
          profile(
            sourceName(),
            p?.type || type(),
            p && work().dependencies?.[p.url] && p.version ? p.url + '|' + p.version : p?.url,
            uri(),
            fhirVersion
          ),
        ])
      } else if (d === 'Add components') {
        commit((_, p) => addParts(p, partsFrom(f), valueTypes))
      } else if (d === 'Add extension') {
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
        addSlice(path, val('slice') || template.name, 'value', 'url', 'open', Number(min()), max(), template)
      } else if (d === 'Add slice') {
        addSlice(
          id,
          val('slice'),
          rule(),
          def().trim(),
          slicing?.rules || val('rules'),
          Number(min()),
          max(),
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
      } else if (d === 'Reset element') {
        remove()
      } else if (d === 'Restrict types') {
        if (!selected().length) throw Error('Select at least one type.')
        const targets = [...new Set(val('target').split(/\s+/).filter(Boolean))]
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
      } else if (d === 'Fixed or pattern value') {
        const code = el.type[0].code
        const value = val('value')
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
      } else if (d === 'Edit examples') {
        const docs = JSON.parse(val('docs'))
        if (!Array.isArray(docs) || docs.length > 50 || docs.some((x) => x?.resourceType !== sd().type))
          throw Error('Provide a JSON array of up to 50 ' + sd().type + ' resources.')
        commit((w) => (w.samples[sd().url] = docs))
        validate()
      }
      close()
    } catch (err: any) {
      fail(err.message)
    } finally {
      wait(false)
    }
  }
  const range = () => (
    <div class="two">
      <label>
        Minimum
        <input type="number" min="0" value={min()} onInput={(e) => setMin(e.currentTarget.value)} required />
      </label>
      <label>
        Maximum
        <input value={max()} onInput={(e) => setMax(e.currentTarget.value)} required />
      </label>
    </div>
  )
  const isNew = d.startsWith('New ')
  return (
    <div
      class="overlay"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget && !busy()) close()
      }}
    >
      <form
        class={complex() || d === 'Add components' ? 'modal component-modal' : 'modal'}
        role="dialog"
        aria-modal="true"
        aria-label={d}
        onSubmit={submit}
      >
        <div class="modalhead">
          <h2>{d}</h2>
          <button type="button" aria-label="Close" onClick={close}>
            <I n="X" />
          </button>
        </div>
        <div class="modalbody scroll">
          <Show when={d === 'Add components'}>
            <ComponentRows />
          </Show>
          <Show when={isNew}>
            <label>
              Name
              <input
                required
                placeholder={d === 'New extension' ? 'BirthPlace' : 'ClinicPatient'}
                value={name()}
                onInput={(e) => setName(e.currentTarget.value)}
              />
            </label>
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
                          <For each={core.Extension.elements.find((x) => x.id === 'Extension.value[x]').type}>
                            {(t) => <option value={t.code}>{t.code}</option>}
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
                Extends
                <select value={type()} onChange={(e) => setType(e.currentTarget.value)}>
                  <optgroup label="Workspace profiles">
                    <For each={all().filter((p) => p.type !== 'Extension')}>
                      {(p) => (
                        <option value={p.url}>
                          {p.name} · {p.type}
                        </option>
                      )}
                    </For>
                  </optgroup>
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
            <button
              type="button"
              class="link"
              onClick={() => show(d === 'New extension' ? 'New profile' : 'New extension')}
            >
              {d === 'New extension' ? 'Create profile instead' : 'Create extension instead'}
            </button>
          </Show>
          <Show when={d === 'Workspace'}>
            <For
              each={[
                'New profile',
                'Edit guide pages',
                'Build IG package',
                'Packages',
                'New child profile',
                'New extension',
                'Terminology',
                'FHIR release',
                'Version history',
                'Import',
                'Export',
              ]}
            >
              {(x) => (
                <button class="lineitem" type="button" onClick={() => show(x)}>
                  <I
                    n={
                      x === 'Edit guide pages'
                        ? 'BookOpen'
                        : x === 'FHIR release'
                        ? 'Package'
                        : x === 'Terminology' || x === 'Version history'
                        ? 'Database'
                        : x === 'Import'
                        ? 'Upload'
                        : x === 'Export'
                        ? 'Download'
                        : 'Plus'
                    }
                  />
                  {x}
                </button>
              )}
            </For>
            <p>
              Local project · {release} · {all().length} definitions · {terms().length} terminology resources.
              Use Export → Workspace to back up the current workspace.
            </p>
          </Show>
          <Show when={d === 'Export'}>
            <button type="button" class="lineitem" onClick={() => show('Build IG package')}>
              <I n="Download" />
              Build IG package
            </button>
            <p>{sd().name} · current differential</p>
            <For each={['FSH', 'SD JSON', 'FHIRSchema']}>
              {(f) => (
                <button
                  class="lineitem"
                  type="button"
                  disabled={f === 'FHIRSchema' && !results()?.schema}
                  onClick={() => saveAs(f)}
                >
                  <I n="Download" />
                  {f}
                </button>
              )}
            </For>
            <button
              type="button"
              class="lineitem"
              disabled={busy()}
              onClick={async () => {
                wait(true)
                fail('')
                try {
                  const { content } = await api('snapshot', { url: sd().url, workspace: agentWorkspace() })
                  download(content.id + '.snapshot.json', content)
                } catch (e: any) {
                  fail(e.message)
                } finally {
                  wait(false)
                }
              }}
            >
              <I n="Layers" />
              {busy() ? 'Building snapshot…' : 'StructureDefinition with snapshot'}
            </button>
            <p>
              Workspace JSON includes profiles, examples and terminology. FSH and StructureDefinition bundles
              include profile and extension definitions only.
            </p>
            <button
              type="button"
              class="lineitem"
              onClick={() =>
                download(
                  release === 'R4'
                    ? 'clinical-core.json'
                    : 'clinical-core-' + release.toLowerCase() + '.json',
                  { niten: 1, ...work() }
                )
              }
            >
              <I n="Folder" />
              Workspace · JSON with examples
            </button>
            <button
              type="button"
              class="lineitem"
              onClick={() =>
                download('niten-input.json', {
                  workspace: agentWorkspace(),
                  url: sd().url,
                })
              }
            >
              <I n="Braces" />
              Agent input · no examples
            </button>
            <p>
              Run <code>node cli/niten.mjs inspect &lt; niten-input.json</code>. Review profile text and
              terminology for sensitive content before sharing.
            </p>
            <button
              type="button"
              class="lineitem"
              onClick={() =>
                download(
                  'clinical-core.fsh',
                  projectFSH(
                    all().map((p) => ordered(p, all(), core)),
                    work().dependencies
                  )
                )
              }
            >
              <I n="FileCode2" />
              All definitions · FSH
            </button>
            <button
              type="button"
              class="lineitem"
              onClick={() =>
                download('definitions.json', {
                  resourceType: 'Bundle',
                  type: 'collection',
                  entry: authored().map((p) => ({ fullUrl: p.url, resource: ordered(p, all(), core) })),
                })
              }
            >
              <I n="Package" />
              StructureDefinition bundle
            </button>
          </Show>
          <Show when={d === 'Import'}>
            <Show when={review()} keyed>
              {(r) => (
                <>
                  <div class="subheading">Review agent edit</div>
                  <strong>
                    {r.name} · {r.id}
                  </strong>
                  <For each={r.diff}>
                    {(item) => (
                      <div class="block">
                        <b>{item.field}</b>
                        <div class="agent-value pink">− {JSON.stringify(item.from)}</div>
                        <div class="agent-value green">+ {JSON.stringify(item.to)}</div>
                      </div>
                    )}
                  </For>
                  <Show when={r.dropped.length}>
                    <p>Remove stale snapshots for {r.dropped.join(', ')}.</p>
                  </Show>
                  <p>Examples and terminology stay unchanged. Applying this edit runs validation.</p>
                </>
              )}
            </Show>
            <Show when={!review()}>
              <p>
                {release} StructureDefinition, ValueSet, CodeSystem, ConceptMap, Bundle, workspace JSON, applied agent
                edit or FHIR Shorthand. FSH is compiled locally with SUSHI.
              </p>
              <input
                type="file"
                accept=".json,.fsh"
                onChange={async (e) => {
                  const file = e.currentTarget.files?.[0]
                  if (file) source(await file.text())
                }}
              />
              <textarea
                rows={10}
                value={src()}
                placeholder="Paste FSH or JSON"
                onInput={(e) => source(e.currentTarget.value)}
                required
              />
            </Show>
          </Show>
          <Show when={d === 'Add extension'}>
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
            {range()}
          </Show>
          <Show when={d === 'Add slice'}>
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
            {range()}
          </Show>
          <Show when={d === 'Reset element'}>
            <p>
              Remove local rules for <b>{id}</b>? Removing a local slice also clears its child rules. You can
              undo this.
            </p>
          </Show>
          <Show when={d === 'Restrict types'}>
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
          </Show>
          <Show when={d === 'Fixed or pattern value'}>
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
          </Show>
          <Show when={d === 'Edit examples'}>
            <p>
              Up to 50 synthetic resources. Examples are saved to the local workspace. Do not use patient
              data.
            </p>
            <textarea rows={14} name="docs" value={JSON.stringify(samples(), null, 2)} required />
          </Show>
          <Show when={error()}>
            <div class="errorline">{error()}</div>
          </Show>
        </div>
        <Show when={!['Export', 'Workspace'].includes(d)}>
          <div class="actions">
            <button type="button" onClick={close}>
              Cancel
            </button>
            <button type="submit" class="primary" disabled={busy()}>
              {busy()
                ? 'Working…'
                : isNew
                ? 'Create'
                : review()
                ? 'Apply edit'
                : d === 'Import'
                ? 'Import'
                : 'Apply'}
            </button>
          </div>
        </Show>
      </form>
    </div>
  )
}
