import { pageBlocks } from '../src/pages.ts'
const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
export function renderBody(body) {
  return pageBlocks(body)
    .map(({ tag, text }) => {
      const block = '<' + tag + '>' + escape(text) + '</' + tag + '>'
      return tag === 'li' ? '<ul>' + block + '</ul>' : block
    })
    .join('')
    .replaceAll('</ul><ul>', '')
}

export function pageTree(pages, r4) {
  if (!pages?.length) return {}
  const contained = [],
    stack = []
  for (const { slug, depth, title, body } of pages) {
    const html = renderBody(body) || '<p>' + escape(title) + '</p>'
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
