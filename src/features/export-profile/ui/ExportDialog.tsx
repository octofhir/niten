import { postJson } from '../../../shared/api/index.ts'
import { For, createSignal } from 'solid-js'
import {
  agentWorkspace,
  release,
  all,
  authored,
  sd,
  work,
  core,
  results,
  show,
} from '../../../entities/workspace/index.ts'
import { download } from '../../../shared/lib/index.ts'
import { ordered } from '../../../entities/profile/index.ts'
import { I, DialogForm } from '../../../shared/ui/index.ts'
import { saveAs } from '../model/export.ts'

export function ExportDialog() {
  const [error, fail] = createSignal('')
  const [busy, wait] = createSignal(false)

  async function buildSnapshot() {
    wait(true)
    fail('')
    try {
      const { content } = await postJson('snapshot', { url: sd().url, workspace: agentWorkspace() })
      download(content.id + '.snapshot.json', content)
    } catch (e: any) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }

  return (
    <DialogForm title="Export" error={error()} busy={busy()} onClose={() => show('')}>
      <strong>{sd().name}</strong>
      <p>Choose FSH to review your rules before sharing. SD JSON keeps the full profile definition.</p>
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
        onClick={buildSnapshot}
      >
        <I n="Layers" />
        {busy() ? 'Building snapshot…' : 'StructureDefinition with snapshot'}
      </button>
      <strong>Whole project</strong>
      <p>Keep a workspace backup to save original FSH files, examples, terminology and guide pages together.</p>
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
        onClick={() => show('Project FSH')}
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
      <button type="button" class="lineitem" onClick={() => show('Build IG package')}>
        <I n="Download" />
        Build IG package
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
      <p>Agent input excludes original FSH and examples. Review the definitions and terminology before sharing.</p>
    </DialogForm>
  )
}
