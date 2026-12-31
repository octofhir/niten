type Id = 'patient' | 'reading' | 'binding'
type Resource = Record<string, unknown> & { resourceType: string; id: string }
type Finding = { message: string; path?: string[]; 'constraint-key'?: string }
type Result = { valid: boolean; errors: Finding[]; warnings: Finding[] }
export type Version = {
  profile: Resource & { url: string; name: string }
  results: Result[]
  fsh: string
}
export type Case = {
  id: Id
  title: string
  question: string
  path: string
  beforeLabel: string
  afterLabel: string
  explanation: string
  examples: { name: string; resource: Resource }[]
  before: Version
  after: Version
  terminology: Resource[]
  trial: { index: number; resource: Resource; before: Result; after: Result }
  patch: string
}

export const views = ['FSH', 'Example JSON', 'Profile JSON', 'Patch'] as const
export type View = (typeof views)[number]
export type Revision = 'before' | 'after'
export type Selection = { scenario: Case; revision: Revision; example: number; view: View; adjusted: boolean }

export function outcome(r: Result) {
  return !r.valid ? 'Failed' : r.warnings?.length ? 'Warning' : 'Passed'
}

export function newlyFailing(c: Case, i: number) {
  return c.before.results[i].valid && !c.after.results[i].valid
}
export function initial(c: Case): Selection {
  const example = c.examples.findIndex((_, i) => newlyFailing(c, i))
  return { scenario: c, revision: 'after', example: Math.max(0, example), view: 'FSH', adjusted: false }
}

// Links contain only preset identifiers. Never interpret a URL as data or a resource address.
const keys = ['fsh', 'example', 'profile', 'patch']
export function encode(s: Selection) {
  return (
    '#' +
    [s.scenario.id, s.revision, s.example + 1, keys[views.indexOf(s.view)]].join('/') +
    (s.adjusted ? '/trial' : '')
  )
}
export function decode(cases: Case[], hash: string): Selection {
  const [id, rev, row, tab, trial] = hash.slice(1).split('/')
  const c = cases.find((c) => c.id === id) || cases[0]
  const s = initial(c)
  if (rev === 'before') s.revision = 'before'
  if (/^[1-9]\d*$/.test(row) && Number(row) <= c.examples.length) s.example = Number(row) - 1
  s.view = views[keys.indexOf(tab)] ?? 'FSH'
  s.adjusted = trial === 'trial'
  return s
}

export function reviewedCase(c: Case, adjusted: boolean): Case {
  if (!adjusted) return c
  const trial = c.trial
  const revision = (key: Revision) => ({
    ...c[key],
    results: c[key].results.map((r, i) => (i === trial.index ? trial[key] : r)),
  })
  return {
    ...c,
    before: revision('before'),
    after: revision('after'),
    examples: c.examples.map((item, i) =>
      i === trial.index ? { name: 'Adjusted example', resource: trial.resource } : item
    ),
  }
}

export function workspace(c: Case, version: Version) {
  return {
    niten: 1,
    profiles: [version.profile],
    samples: { [version.profile.url]: c.examples.map((e) => e.resource) },
    terminology: c.terminology ?? [],
  }
}

// Track line numbers, including repeated lines and edits in separate hunks.
export function changedLines(patch: string, revision: Revision) {
  const lines = new Set<number>()
  let left = 0,
    right = 0
  for (const line of patch.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (hunk) {
      left = Number(hunk[1])
      right = Number(hunk[2])
    } else if (left || right) {
      if (line.startsWith('-')) {
        if (revision === 'before') lines.add(left)
        left++
      } else if (line.startsWith('+')) {
        if (revision === 'after') lines.add(right)
        right++
      } else if (line.startsWith(' ')) {
        left++
        right++
      }
    }
  }
  return lines
}
