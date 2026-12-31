import { fields, checkChanges } from './agentFields.ts'
import { lineage, model, parent, problems, rule, setRule } from '../../profile/@x/workspace.ts'
import { type SD } from '../../../shared/fhir/index.ts'
import { work } from './session.ts'
import { core } from '../config/catalog.ts'
import { commit } from './history.ts'
import { focusProfile } from './selection.ts'

export const agentWorkspace = () => ({
  niten: 1,
  profiles: work().profiles,
  samples: {},
  ...(work().guide && { guide: work().guide }),
  terminology: work().terminology,
  ...(work().dependencies && { dependencies: work().dependencies }),
})

// Mirror the CLI's parsed-JSON revision. A revision detects changes, not authorship.
const canonical = (v: any) =>
  JSON.stringify(v, (_, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((key) => [key, x[key]])
        )
      : x
  )
async function revision(v: any) {
  const bytes = new TextEncoder().encode(canonical(v))
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('')
}
const stale = 'This workspace changed. Export fresh agent input and preview the edit again.'

export async function reviewAgentEdit(reply: SD) {
  const start = work()
  const input = agentWorkspace()
  if (reply.applied !== true || !reply.workspace || !reply.changed)
    throw Error('Import the full applied edit response with a changed rule.')
  if ((await revision(input)) !== reply.revision) throw Error(stale)
  const next = structuredClone(input)
  if (next.dependencies?.[reply.url]) throw Error('Package profiles are read-only.')
  const target = next.profiles.find((p) => p.url === reply.url)
  const id = reply.id
  const open: string[] = []
  if (typeof id === 'string' && id.length <= 600) {
    for (let k = id; k && k !== target?.type; k = parent(k)) open.push(k)
  }
  if (
    !target ||
    typeof id !== 'string' ||
    id.length > 600 ||
    !model(target, next.profiles, core, open).elements.has(id)
  )
    throw Error('Unknown agent edit target.')
  const before = structuredClone(rule(target, id) ?? null)
  const changes: SD = {}
  for (const key of Object.keys(fields)) {
    if (canonical(before?.[key]) !== canonical(reply.after?.[key])) changes[key] = reply.after?.[key] ?? null
  }
  checkChanges(changes, target.url)
  // Rebuild a single edit from the local source. Never install the submitted workspace.
  setRule(target, id, changes)
  const dropped: string[] = []
  for (const p of next.profiles) {
    if (!lineage(p, next.profiles).includes(target)) continue
    if (input.profiles.find((x) => x.url === p.url)?.snapshot) dropped.push(p.name)
    delete p.snapshot
    const issue = problems(p, model(p, next.profiles, core, []))[0]
    if (issue) throw Error(p.name + ' · ' + issue.message)
  }
  if (canonical(next) !== canonical(reply.workspace) || (await revision(next)) !== reply.nextRevision)
    throw Error('The returned project does not match the proposed single edit.')
  const diff = Object.keys(changes).map((field) => ({
    field,
    from: before?.[field] ?? null,
    to: changes[field],
  }))
  return {
    name: target.name,
    id,
    diff,
    dropped,
    apply() {
      if (start !== work()) throw Error(stale)
      // Route through normal project history. Samples and terminology stay local.
      commit((w) => {
        w.profiles = next.profiles
      })
      focusProfile(target, id)
    },
  }
}
