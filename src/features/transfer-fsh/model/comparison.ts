export type Difference = {
  url: string
  id: string
  field: string
  before?: unknown
  after?: unknown
  layer: 'definition' | 'effective'
}

export function detail(value: unknown) {
  if (value === undefined) return 'Not set'
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
}
export const fields: Record<string, string> = {
  min: 'Minimum',
  max: 'Maximum',
  type: 'Allowed types',
  mustSupport: 'Must Support',
  element: 'Element',
  binding: 'Value set binding',
  constraint: 'Invariant',
  sliceOrder: 'Slice order',
  definition: 'Definition',
  short: 'Short description',
  text: 'Narrative',
}

export type Diagnostic = { file?: number; line?: number; message: string }
export type Comparison = {
  warnings?: Diagnostic[]
  diagnostics?: Diagnostic[]
  notes?: string[]
  changes?: Difference[]
}
export const mismatch = (r?: Comparison) =>
  !!(r?.warnings?.length || r?.diagnostics?.length || r?.notes?.length || r?.changes?.length)
