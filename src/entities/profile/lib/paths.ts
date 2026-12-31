export const pathOf = (id: string) => id.replace(/:[^.]+/g, '')
export const last = (id: string) => id.split('.').pop()!
export const sliceName = (id: string) => {
  const start = id.indexOf(':', id.lastIndexOf('.') + 1)
  if (start === -1) return undefined
  const end = id.indexOf(':', start + 1)
  return id.slice(start + 1, end === -1 ? undefined : end)
}
export const sliceId = (id: string, name: string) => id + (sliceName(id) ? '/' : ':') + name
export const parent = (id: string) =>
  id.slice(0, Math.max(0, id.lastIndexOf('.'), id.lastIndexOf(':'), id.lastIndexOf('/')))
export const label = (id: string) => last(id).split(/[:/]/).pop()!
