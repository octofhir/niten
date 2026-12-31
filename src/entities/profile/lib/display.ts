import { type Element } from '../../../shared/fhir/index.ts'

export const card = (e?: Element) => (e?.min ?? 0) + '..' + (e?.max ?? '*')
export const typeNames = (e?: Element): string[] => (e?.type || []).map((t) => t.code)
