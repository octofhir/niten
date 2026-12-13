import {termTables} from './termTables.mjs'
import { zipSync } from 'fflate'
import { esc, rules } from './guideHtml.mjs'
import { renderBody } from './pages.mjs'

const style = `
*{box-sizing:border-box}body{margin:0;color:#24263b;background:#fafaff;font:16px/1.6 system-ui;overflow-wrap:anywhere}
a{color:#5438b8;text-underline-offset:3px}a:hover{color:#281b64}
header{background:#24203f;color:white;padding:20px 5%;display:flex;gap:18px;align-items:center;justify-content:space-between;flex-wrap:wrap}
header a,header a:hover{color:white;font-weight:700;font-size:19px;text-decoration:none}
header span{font:13px monospace;color:#d3cafc}
.layout{margin:auto;max-width:1200px;display:grid;grid-template-columns:minmax(190px,24%) minmax(0,1fr);gap:4%;padding:40px 4%}
aside{position:sticky;top:24px;max-height:90vh;overflow:auto;align-self:start}
small{color:#655596;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.1em}
nav{display:grid;gap:3px;margin:10px 0 24px}
nav a{border-radius:7px;padding:7px 10px;color:#454264;text-decoration:none;font-size:14px}
nav a:hover,nav [aria-current]{background:#eae5ff;color:#492baf}
nav [aria-current]{font-weight:650}
main{min-width:0}h1,h2,h3,h4{letter-spacing:-.025em;line-height:1.2}h1{font-size:clamp(28px,4vw,40px);margin:.4em 0 .7em}
h3{margin:1.7em 0 .4em;font-size:22px}h4{font-size:19px}h5{font-size:16px}
article{padding:clamp(18px,3vw,40px);background:white;border:1px solid #e3e2ec;border-radius:16px}
footer{display:flex;justify-content:space-between;gap:16px;padding-top:26px}
code,pre{font:13px/1.6 ui-monospace,monospace;color:#4c4185}pre{white-space:pre-wrap;padding:16px;background:#f6f5fb}
table{border-collapse:collapse;width:100%;font-size:14px;table-layout:fixed}
caption,td,th{text-align:left;border-bottom:1px solid #ddd;padding:10px;vertical-align:top}
th{background:#f4f2ff}th:nth-child(2){width:16%}
summary{cursor:pointer;color:#5438b8}details{margin-top:20px}
.card{display:block;border-top:1px solid #ecebf4;padding:15px 0;text-decoration:none}
.card strong,.card code{display:block}
@media(max-width:760px){.layout{display:block;padding:20px 4%}aside{position:static;max-height:14rem;margin-bottom:20px}td,th{padding:4px;font-size:12px}}
`
export function guideSite(files, items, examples, pages = [], targets) {
  const m = files['package.json']
  const entries = Object.create(null)
  let size = 0,
    count = 0
  function write(path, content) {
    if (
      !/^[a-zA-Z0-9.-]+$/.test(path) ||
      Object.hasOwn(entries, path) ||
      /^(con|nul|prn|aux|com[1-9]|lpt[1-9])\./i.test(path)
    )
      throw Error('Invalid or reserved site filename: ' + path)
    const data = Buffer.from(content)
    size += data.length
    if (size > 64 * 1024 * 1024 || ++count > 4096) throw Error('Site exceeds 64 MiB or 4096 files.')
    entries[path] = data
  }
  const chapters = pages.length ? pages : [{ title: 'Overview', slug: 'index', body: '', depth: 0 }]
  const docs = chapters.map((p) => ({
    title: p.title,
    href: p.slug + '.html',
    depth: p.depth,
    kind: 'Guide',
    body: () => renderBody(p.body, targets, p.slug),
  }))
  const resources = items.map((r) => {
    const { title, href } = targets.get('resource:' + r.url)
    const json = href.replace(/\.html$/, '.json')
    write(json, JSON.stringify(r, null, 2))
    return {
      title,
      href,
      kind: r.resourceType,
      body: () => {
        const rows = r.resourceType === 'StructureDefinition' ? rules(r) : ''
        const base = targets.get('resource:' + r.baseDefinition)
        const parent = base
          ? '<a href="' + base.href + '">' + esc(base.title) + '</a>'
          : esc(r.baseDefinition)
        return `<code>${esc(r.url)}</code><p>${esc(r.description)}</p>
 ${r.baseDefinition ? '<p>Base · ' + parent + '</p>' : ''}
 <a href="${json}" download>Download FHIR JSON</a>
 ${
   rows
     ? '<table><caption>Local rules with effective cardinalities</caption><thead><tr><th>Element</th><th>Range</th><th>Type</th><th>Constraints</th></tr></thead><tbody>' +
       rows +
       '</tbody></table>'
     : ''
 }
 ${termTables(r,targets,esc)}
 <details><summary>FHIR JSON</summary><pre>${esc(entries[json].toString())}</pre></details>`
      },
    }
  })
  const samples = examples.map(({ resource, url }, i) => {
    const json = 'example.' + (i + 1) + '.json'
    write(json, JSON.stringify(resource, null, 2))
    const profile = targets.get('resource:' + url)
    return {
      title: resource.resourceType + '/' + resource.id,
      kind: 'Example',
      href: 'example.' + (i + 1) + '.html',
      body: () =>
        `<p>Profile · <a href="${profile.href}">${esc(
          profile.title
        )}</a></p><a href="${json}" download>Download FHIR JSON</a><pre>${esc(
          entries[json].toString()
        )}</pre>`,
    }
  })
  const catalog = {
    title: 'Artifacts',
    kind: 'Reference',
    href: 'artifacts.index.html',
    body: () =>
      [...resources, ...samples]
        .map(
          (r) =>
            `<a class="card" href="${r.href}"><small>${esc(r.kind)}</small><strong>${esc(
              r.title
            )}</strong></a>`
        )
        .join(''),
  }
  const all = [...docs, catalog, ...resources, ...samples]
  const link = (r, current) =>
    `<a href="${r.href}" style="padding-left:${10 + (r.depth || 0) * 14}px" ${
      r === current ? 'aria-current="page"' : ''
    }>${esc(r.title)}</a>`
  for (const [i, r] of all.entries()) {
    const previous = all[i - 1],
      next = all[i + 1]
    write(
      r.href,
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';base-uri 'none';form-action 'none'"><title>${esc(
        r.title
      )} · ${esc(m.title)}</title><style>${style}</style></head>
 <body><header><a href="index.html">${esc(m.title)}</a><span>FHIR ${esc(m.fhirVersions[0])} · ${esc(
        m.version
      )} · DRAFT</span></header>
 <div class="layout"><aside><small>Contents</small><nav>${docs
   .map((d) => link(d, r))
   .join('')}</nav><small>Reference</small><nav>${link(catalog, r)}${
        resources.length <= 24 ? resources.map((d) => link(d, r)).join('') : ''
      }</nav>
 ${
   samples.length && samples.length <= 12
     ? '<small>Examples</small><nav>' + samples.map((d) => link(d, r)).join('') + '</nav>'
     : ''
 }</aside>
 <main><article><small>${esc(r.kind)}</small><h1>${esc(r.title)}</h1>
 ${i === 0 && m.description !== m.title ? '<p>' + esc(m.description) + '</p>' : ''}${r.body()}
 ${
   i === 0
     ? '<h3>Package</h3><code>' +
       esc(m.name) +
       '#' +
       esc(m.version) +
       '</code><p>' +
       esc(m.author) +
       '</p><details><summary>Dependencies</summary>' +
       Object.entries(m.dependencies)
         .map(([name, v]) => '<div><code>' + esc(name) + '#' + esc(v) + '</code></div>')
         .join('') +
       '</details>'
     : ''
 }
 </article><footer><span>${previous ? '← ' + link(previous, r) : ''}</span><span>${
        next ? link(next, r) + ' →' : ''
      }</span></footer></main></div></body></html>`
    )
  }
  return Buffer.from(zipSync(entries, { level: 6, mtime: new Date(2000, 0, 1) }))
}
