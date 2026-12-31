export type GuidePage = { slug: string; title: string; depth: number; body: string }

export function validatePages(pages: GuidePage[]) {
  if (!Array.isArray(pages) || pages.length > 100) throw Error('Use a list of up to 100 guide pages.')
  const slugs = new Set()
  let size = 0
  for (const [i, p] of pages.entries()) {
    if (
      !p ||
      Object.keys(p).some((k) => !['slug', 'title', 'depth', 'body'].includes(k)) ||
      typeof p.title !== 'string' ||
      !p.title.trim() ||
      p.title.length > 160 ||
      typeof p.body !== 'string' ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(p.title + p.body)
    )
      throw Error('Check title and body of page ' + (i + 1) + '.')
    if (
      typeof p.slug !== 'string' ||
      !/^[a-z][a-z0-9-]{0,53}$/.test(p.slug) ||
      slugs.has(p.slug) ||
      (!i && p.slug !== 'index')
    )
      throw Error('Page ' + (i + 1) + ' needs a unique lowercase slug. Start with index.')
    if (
      !Number.isInteger(p.depth) ||
      (i === 0 ? p.depth !== 0 : p.depth < 1 || p.depth > 5 || p.depth > pages[i - 1].depth + 1)
    )
      throw Error('Invalid nesting at page ' + (i + 1) + '.')
    slugs.add(p.slug)
    size += p.body.length
  }
  if (size > 500000) throw Error('Guide pages exceed 500,000 characters.')
}

// Keep each subtree contiguous when changing its position.
export function afterBranch(rows: GuidePage[], i: number) {
  let j = i + 1
  while (j < rows.length && rows[j].depth > rows[i].depth) j++
  return j
}
export function movePage(rows: GuidePage[], i: number, action: 'up' | 'down' | 'indent' | 'outdent') {
  if (i <= 0 || !rows[i]) return
  const end = afterBranch(rows, i),
    branch = rows.slice(i, end)
  const depth = rows[i].depth
  let prev = i - 1
  while (rows[prev].depth > depth) prev--
  const hasPrev = rows[prev].depth === depth
  const next = rows[end]?.depth === depth
  if (action === 'up' && hasPrev)
    return {
      rows: [...rows.slice(0, prev), ...branch, ...rows.slice(prev, i), ...rows.slice(end)],
      index: prev,
    }
  if (action === 'down' && next) {
    const stop = afterBranch(rows, end)
    return {
      rows: [...rows.slice(0, i), ...rows.slice(end, stop), ...branch, ...rows.slice(stop)],
      index: i + stop - end,
    }
  }
  if (action === 'indent' && hasPrev && branch.every((p) => p.depth < 5))
    return {
      rows: [...rows.slice(0, i), ...branch.map((p) => ({ ...p, depth: p.depth + 1 })), ...rows.slice(end)],
      index: i,
    }
  if (action === 'outdent' && depth > 1) {
    let stop = end
    while (stop < rows.length && rows[stop].depth >= depth) stop++
    return {
      rows: [
        ...rows.slice(0, i),
        ...rows.slice(end, stop),
        ...branch.map((p) => ({ ...p, depth: p.depth - 1 })),
        ...rows.slice(stop),
      ],
      index: i + stop - end,
    }
  }
}

export function pageBlocks(body: string) {
  return body
    .split(/\r?\n/)
    .map((line) => {
      const match = /^(#{1,3}|-) +(.+)/.exec(line)
      return {
        tag: match
          ? ({ '#': 'h3', '##': 'h4', '###': 'h5', '-': 'li' } as Record<string, string>)[match[1]]
          : 'p',
        text: match?.[2] ?? line,
      }
    })
    .filter((b) => b.text.trim())
}

// Only page slugs and known canonicals can become links. Never use authored text as an href.
export function inlineParts(text: string) {
  const parts: { text: string; target?: string }[] = []
  let offset = 0
  for (const match of text.matchAll(/\[\[((?:page|resource):[^\]\r\n]*)\]\]/g)) {
    if (match.index > offset) parts.push({ text: text.slice(offset, match.index) })
    parts.push({ text: match[0], target: match[1] })
    offset = match.index + match[0].length
  }
  if (offset < text.length) parts.push({ text: text.slice(offset) })
  return parts
}
