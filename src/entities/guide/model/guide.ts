import { type GuidePage } from './pages.ts'

export type Guide = {
  pages?: GuidePage[]
  packageId: string
  version: string
  canonical: string
  title: string
  publisher?: string
  description?: string
  terminology?: string[]
  packages?: Record<string, string>
}
