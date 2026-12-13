import {termTables} from './termTables.mjs'
import { renderBody, linkTargets } from './pages.mjs'
// Keep the guide portable. Only the renderer supplies markup or href attributes.
export const esc = (value) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
export function rules(sd) {
  const effective = new Map(sd.snapshot.element.map((e) => [e.id, e]))
  return sd.differential.element
    .map((delta) => {
      const e = effective.get(delta.id)
      const detail = [
        delta.short,
        delta.definition,
        delta.mustSupport ? 'Must support' : '',
        delta.binding && [delta.binding.strength, delta.binding.valueSet].join(' '),
        ...Object.entries(delta)
          .filter(([k]) => /^(fixed|pattern)[A-Z]/.test(k))
          .map(([k, v]) => k + ' ' + JSON.stringify(v)),
        ...(delta.constraint ?? []).map((c) => c.key + ' · ' + (c.expression || c.human)),
      ].filter(Boolean)
      return `<tr><td><code>${esc(e.id)}</code></td><td>${esc(e.min)}..${esc(e.max)}</td><td>${esc(
        e.type?.map((t) => [t.code, ...(t.profile ?? []), ...(t.targetProfile ?? [])].join(' ')).join(', ')
      )}</td><td>${detail.map(esc).join('<br>')}</td></tr>`
    })
    .join('')
}
export function guideHtml(files, index, examples = [], pages = []) {
  const m = files['package.json']
  const items = index.map((i) => files[i.filename]).filter((r) => r.resourceType !== 'ImplementationGuide')
  const targets = linkTargets(pages, items, true)
  const section = (r, i) => {
    const rows = r.resourceType === 'StructureDefinition' ? rules(r) : ''
    return `<article id="r${i}"><small>${esc(r.resourceType)} · ${esc(r.version)}</small>
 <h2>${esc(r.title || r.name || r.id)}</h2><code>${esc(r.url)}</code>
 ${r.baseDefinition ? '<p>Base · ' + esc(r.baseDefinition) + '</p>' : ''}
 <p>${esc(r.description)}</p>
 ${
   rows
     ? '<table><caption>Local rules with effective cardinalities</caption><thead><tr><th>Element</th><th>Range</th><th>Type</th><th>Constraints</th></tr></thead><tbody>' +
       rows +
       '</tbody></table>'
     : ''
 }
 ${termTables(r,targets,esc)}
 <details><summary>FHIR JSON</summary><pre>${esc(
   JSON.stringify(r, null, 2)
 )}</pre></details><a href="#top">Back to contents ↑</a></article>`
  }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>${esc(
    m.title
  )}</title>
 <style>body{margin:auto;max-width:68rem;padding:3vw;color:#22243c;background:#faf9ff;font:16px/1.5 system-ui;overflow-wrap:anywhere}header,article{padding:clamp(1rem,4vw,3rem);margin:1rem 0;background:white;border:1px solid #e5e4f2;border-radius:14px}header{background:#262044;color:white}small{letter-spacing:.06em}h1,h2{margin:.3rem 0}a,summary,article small{color:#5640ae}nav{display:flex;flex-wrap:wrap;gap:.8rem}summary{cursor:pointer}details{margin:1.5rem 0}table{border-collapse:collapse;width:100%;table-layout:fixed;font-size:.9rem}caption,th,td{text-align:left;padding:.65rem;vertical-align:top;border-bottom:1px solid #ddd}th{background:#eeebff}th:nth-child(2){width:13%}pre{white-space:pre-wrap;padding:1rem;background:#f6f5fb}</style></head>
 <body id="top"><header><small>FHIR ${esc(m.fhirVersions[0])} · DRAFT · ${esc(m.name)}#${esc(
    m.version
  )}</small><h1>${esc(m.title)}</h1>${esc(m.author)}<p>${esc(
    m.description === m.title ? '' : m.description
  )}</p>${esc(m.canonical)}</header>
 <h2>Contents</h2>
 ${
   pages.length
     ? '<nav aria-label="Guide pages" style="display:grid">' +
       pages
         .map(
           (p) =>
             '<a style="margin-left:' + p.depth + 'em" href="#page-' + p.slug + '">' + esc(p.title) + '</a>'
         )
         .join('') +
       '</nav><h3>Artifacts</h3>'
     : ''
 }
 <nav>${items
   .map((r, i) => '<a href="#r' + i + '">' + esc(r.title || r.name || r.id) + '</a>')
   .join('')}</nav>
 <h3>Dependencies</h3>${Object.entries(m.dependencies)
   .map(([id, v]) => '<code>' + esc(id) + '#' + esc(v) + '</code>')
   .join(' · ')}
 ${pages
   .map(
     (p) =>
       '<article id="page-' +
       p.slug +
       '"><h2>' +
       esc(p.title) +
       '</h2>' +
       renderBody(p.body, targets, p.slug) +
       '<a href="#top">Back to contents ↑</a></article>'
   )
   .join('')}
 ${items.map(section).join('')}
 ${
   examples.length
     ? '<h2>Examples</h2>' +
       examples
         .map(
           ({ name, resource }) =>
             '<article><small>' +
             esc(name) +
             '</small><h3>' +
             esc(resource.resourceType) +
             '/' +
             esc(resource.id) +
             '</h3><pre>' +
             esc(JSON.stringify(resource, null, 2)) +
             '</pre></article>'
         )
         .join('')
     : ''
 }</body></html>`
}
