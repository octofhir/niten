// Summarize authored rules. Composition is not a computed expansion.
export function termTables(r, targets, esc) {
  const table = (name, headers, rows) =>
    rows.length
      ? '<table><caption>' +
        name +
        '</caption><thead><tr>' +
        headers.map((h) => '<th>' + h + '</th>').join('') +
        '</tr></thead><tbody>' +
        rows.join('') +
        '</tbody></table>'
      : ''
  const row = (...cells) => '<tr>' + cells.map((c) => '<td>' + c + '</td>').join('') + '</tr>'
  const entries = (value) => (Array.isArray(value) ? value : [])
  if (r.resourceType === 'CodeSystem') {
    const rows = []
    function visit(nodes, parent = '', depth = 0) {
      if (depth > 50) throw Error('Code hierarchy is too deep.')
      for (const c of entries(nodes)) {
        rows.push(row('<code>' + esc(c.code) + '</code>', esc(parent), esc(c.display), esc(c.definition)))
        visit(c.concept, c.code, depth + 1)
      }
    }
    visit(r.concept)
    return table('Concepts', ['Code', 'Parent', 'Display', 'Definition'], rows)
  }
  if (r.resourceType !== 'ValueSet' || !r.compose) return ''
  const rows = []
  function link(ref, version) {
    const [url, pin] = String(ref).split('|')
    const target = targets.get('resource:' + url)
    const label = esc(url) + (version || pin ? ' | ' + esc(version || pin) : '')
    return target && (!(version || pin) || target.version === (version || pin))
      ? '<a href="' + target.href + '">' + label + '</a>'
      : label
  }
  for (const kind of ['include', 'exclude']) {
    for (const part of entries(r.compose[kind])) {
      const refs = [
        ...(part.system ? [link(part.system, part.version)] : []),
        ...entries(part.valueSet).map((v) => link(v)),
      ]
      const rules = [
        ...entries(part.concept).map((c) => esc(c.code) + (c.display ? ' · ' + esc(c.display) : '')),
        ...entries(part.filter).map((f) => [f.property, f.op, f.value].map(esc).join(' ')),
      ]
      rows.push(
        row(
          kind === 'include' ? 'Include' : 'Exclude',
          rules.length ? (part.filter ? 'Filters' : 'Codes') : 'All',
          refs.join('<br>'),
          rules.join('<br>')
        )
      )
    }
  }
  return table('Composition', ['Rule', 'Scope', 'Source', 'Criteria'], rows)
}
