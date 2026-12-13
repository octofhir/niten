import { pageBlocks, inlineParts } from '../src/pages.ts'
const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
export function linkTargets(pages = [], items = [], single = false) {
  const targets = new Map()
  for (const p of pages)
    targets.set('page:' + p.slug, { title: p.title, href: single ? '#page-' + p.slug : p.slug + '.html' })
  items.forEach((r, i) => {
    if (!/^[A-Z][A-Za-z0-9]*$/.test(r.resourceType) || !/^[A-Za-z0-9.-]{1,64}$/.test(r.id))
      throw Error('Invalid guide resource path.')
    targets.set('resource:' + r.url, {
      version:r.version,
      title: String(r.title || r.name || r.id).slice(0, 512),
      href: single ? '#r' + i : r.resourceType + '-' + r.id + '.html',
    })
  })
  return targets
}
export function renderBody(body, targets, slug) {
  return pageBlocks(body)
    .map(({ tag, text }) => {
      const content = inlineParts(text)
        .map(({ text, target }) => {
          if (!target) {
            if (/\[\[(page|resource):/.test(text)) throw Error('Incomplete link on page ' + slug + '.')
            return escape(text)
          }
          const item = targets.get(target)
          if (!item)
            throw Error(
              'Unresolved link on page ' +
                slug +
                ': ' +
                target.slice(0, 200) +
                '. Check page slugs and included terminology.'
            )
          return '<a href="' + item.href + '">' + escape(String(item.title)) + '</a>'
        })
        .join('')
      const block = '<' + tag + '>' + content + '</' + tag + '>'
      return tag === 'li' ? '<ul>' + block + '</ul>' : block
    })
    .join('')
    .replaceAll('</ul><ul>', '')
}

export function pageTree(pages, r4, targets) {
  if (!pages?.length) return {}
  const contained = [],
    stack = []
  for (const { slug, depth, title, body } of pages) {
    const html = renderBody(body, targets, slug) || '<p>' + escape(title) + '</p>'
    const id = 'page-' + slug
    if (r4)
      contained.push({
        resourceType: 'Binary',
        id,
        contentType: 'text/html',
        data: Buffer.from(html).toString('base64'),
      })
    const node = {
      title,
      generation: 'html',
      ...(r4 ? { nameReference: { reference: '#' + id } } : { name: slug + '.html', sourceString: html }),
    }
    if (depth) (stack[depth - 1].page ??= []).push(node)
    stack[depth] = node
  }
  return { page: stack[0], ...(r4 ? { contained } : {}) }
}
