import { For, Show } from 'solid-js'
import { I } from '../../../shared/ui/index.ts'
import { type SD } from '../../../shared/fhir/index.ts'

type Check = {
  url: string
  index: number
  status: string
  errors: number
  warnings: number
  path?: string
  reason?: string
  section?: string
}
type Issue = {
  kind: string
  source: string
  sourceUrl?: string
  path?: string
  type?: string
  url?: string
  requested?: string
  available?: string
  message?: string
}
export type Report = {
  ok: boolean
  pageCount: number
  resources: number
  artifacts: string[]
  checks: (Check & { name: string })[]
  dependencies: Record<string, string>
  verification: {
    complete: boolean
    checks: Check[]
    issues: Issue[]
    sha256: string
    externalResources: number
  }
}

// Show one action when several rules reference the same missing definition.
function groupIssues(issues: Issue[]) {
  const groups = new Map<string, Issue[]>()
  for (const issue of issues) {
    const key = JSON.stringify([issue.kind, issue.type, issue.url, issue.requested, issue.message])
    const group = groups.get(key) ?? []
    group.push(issue)
    groups.set(key, group)
  }
  return [...groups.values()]
}

export function GuideReport(props: {
  report: Report
  profiles: SD[]
  openRule: (profile: SD, path: string, tab: string) => void
  terms: SD[]
  included: string[]
  version: string
  busy: boolean
  include: (url: string) => void
  exclude: (url: string, index: number) => void
  dependencies: () => void
}) {
  function link(url?: string, path?: string, binding = false) {
    if (!url || !path) return
    const profile = props.profiles.find((p) => p.url === url)
    const rule = profile?.differential.element.find((el) => el.id === path)
    if (!profile || !rule) return
    const tab =
      binding && path !== profile.type && rule.binding
        ? 'Binding'
        : rule.constraint?.length
        ? 'Invariants'
        : ''
    return (
      <button
        type="button"
        class="ig-open"
        disabled={props.busy}
        onClick={() => props.openRule(profile, path, tab)}
        aria-label={'Save settings and open ' + path}
        title="Saves guide settings. Example selections are cleared."
      >
        Save &amp; open rule
        <I n="ArrowUpRight" s={13} />
      </button>
    )
  }
  const r = props.report
  const v = r.verification
  const warn = !v.complete || [...r.checks, ...v.checks].some((c) => c.warnings)
  const tone = !r.ok ? 'blocked' : warn ? 'warn' : 'good'
  return (
    <section class="guide-report" data-tone={tone} tabindex={-1} aria-label="Package check">
      <div class="ig-verdict" role="status">
        <I n={!r.ok ? 'AlertCircle' : warn ? 'TriangleAlert' : 'CheckCircle2'} s={19} />
        <strong>{!r.ok ? 'Export blocked' : warn ? 'Ready with warnings' : 'Checks passed'}</strong>
        <span>
          {r.resources} resources · {r.pageCount} pages
        </span>
      </div>
      <p>
        {!r.ok
          ? 'Fix or exclude examples with failed or incomplete checks before downloading the package.'
          : !v.complete
          ? 'Review the missing information below. You can still download a draft.'
          : 'Niten reopened the archive and checked its contents using only declared dependencies.'}
      </p>
      <For each={groupIssues(v.issues)}>
        {(items) => {
          const first = items[0]
          const local = props.terms.find((t) => t.url === first.url && t.resourceType === first.type)
          const available =
            local &&
            !props.included.includes(local.url) &&
            (!first.requested || first.requested === (local.version ?? props.version))
          return (
            <div class="guide-warning">
              <div>
                <strong>
                  {first.message ??
                    (first.kind === 'version'
                      ? first.type + ' needs version ' + first.requested + ' · found ' + first.available
                      : first.type + ' unavailable' + (first.requested ? ' · ' + first.requested : ''))}
                </strong>
                <Show when={first.url}>
                  <code>{first.url}</code>
                  <For each={items}>
                    {(item) => (
                      <span>
                        {item.source} · {item.path}{' '}
                        {link(item.sourceUrl, item.path, item.type === 'ValueSet')}
                      </span>
                    )}
                  </For>
                  <small>
                    {available
                      ? 'Include this resource only if you can redistribute it.'
                      : 'Check the reference or add a dependency that supplies the requested resource.'}
                  </small>
                </Show>
              </div>
              <Show when={available}>
                <button type="button" disabled={props.busy} onClick={() => props.include(local!.url)}>
                  <I n="Plus" />
                  Include {first.type}
                </button>
              </Show>
              <Show when={!available && (first.url || first.kind === 'missing-package')}>
                <button type="button" onClick={props.dependencies}>
                  Review dependencies
                </button>
              </Show>
            </div>
          )
        }}
      </For>
      <Show when={r.checks.length}>
        <div class="ig-verdicts" role="table" aria-label="Example results">
          <div class="ig-check-line" role="row">
            <span role="columnheader">Selected examples</span>
            <span role="columnheader">In project</span>
            <span role="columnheader">In archive</span>
            <span role="columnheader" aria-label="Actions" />
          </div>
          <For each={r.checks}>
            {(row, i) => {
              const packed = v.checks[i()]
              const problem = row.status === 'failed' || row.status === 'incomplete' ? row : packed ?? row
              return (
                <div class="ig-check-line" role="row">
                  <div role="rowheader">
                    {row.name} · Example {row.index + 1}
                    <Show when={problem.path || problem.reason}>
                      <small>
                        {[problem.path, problem.reason].filter(Boolean).join(' · ')}{' '}
                        {link(row.url, problem.path, problem.section === 'Binding')}
                      </small>
                    </Show>
                  </div>
                  <For each={[row, packed]}>
                    {(c) => (
                      <span role="cell" data-verdict={c?.status}>
                        {c?.status ?? 'not checked'}
                        <Show when={c?.errors || c?.warnings}>
                          <small>
                            {[
                              c?.errors ? c.errors + (c.errors === 1 ? ' error' : ' errors') : '',
                              c?.warnings ? c.warnings + (c.warnings === 1 ? ' warning' : ' warnings') : '',
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </small>
                        </Show>
                      </span>
                    )}
                  </For>
                  <div role="cell">
                    <button
                      type="button"
                      aria-label={'Exclude ' + row.name + ' example ' + (row.index + 1)}
                      disabled={props.busy}
                      onClick={() => props.exclude(row.url, row.index)}
                    >
                      Exclude
                    </button>
                  </div>
                </div>
              )
            }}
          </For>
        </div>
      </Show>
      <details>
        <summary>Archive contents and dependencies</summary>
        <For each={r.artifacts}>{(path) => <div>{path}</div>}</For>
        <For each={Object.entries(r.dependencies)}>
          {([name, version]) => (
            <div>
              {name} · {version}
            </div>
          )}
        </For>
        <small>{v.externalResources} external resources loaded · Checked offline without IG Publisher</small>
        <code>SHA-256 · {v.sha256}</code>
      </details>
    </section>
  )
}
