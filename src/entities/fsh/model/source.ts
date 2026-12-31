export type SourceFile = { name: string; text: string }
export type FshSource = { canonical: string; files: SourceFile[]; urls: string[] }
export const defaultCanonical = 'https://example.org/fhir'
export const validCanonical = (v: unknown) => typeof v === 'string' && /^https?:\/\/[^\s|?#]+$/.test(v)
export function validateFiles(files: SourceFile[]) {
  if (!Array.isArray(files) || !files.length || files.length > 100)
    throw Error('Choose between 1 and 100 FSH files.')
  const names = new Set<string>()
  let size = 0
  for (const f of files) {
    if (
      !f ||
      typeof f.name !== 'string' ||
      !/^[^/\\:\x00-\x1f]{1,240}\.fsh$/i.test(f.name) ||
      typeof f.text !== 'string' ||
      /\p{Surrogate}/u.test(f.text)
    )
      throw Error('Choose valid UTF-8 .fsh files.')
    const name = f.name.toLowerCase()
    if (names.has(name)) throw Error('Two files have the same name. Rename one of them before importing.')
    names.add(name)
    size += f.text.length
  }
  if (size > 500000) throw Error('Choose a smaller set of files. Up to 500,000 characters fit in one import.')
  if (!files.some((f) => f.text.trim())) throw Error('Choose a file or paste its contents first.')
}
export function validateSources(groups?: FshSource[]) {
  if (groups === undefined) return
  if (!Array.isArray(groups)) throw Error('Invalid FSH originals in this backup.')
  const known = new Set<string>()
  for (const group of groups) {
    if (!group || !validCanonical(group.canonical) || !Array.isArray(group.urls) || !group.urls.length)
      throw Error('An original FSH file is missing its profile information.')
    for (const url of group.urls) {
      if (!validCanonical(url) || known.has(url))
        throw Error('Invalid or repeated profile URL in FSH originals.')
      known.add(url)
    }
    validateFiles(group.files)
  }
}
