import { createMemo } from 'solid-js'
import { work, canStartClean, sd, issues, results } from '../../../entities/workspace/index.ts'

export const checkStatus = createMemo(() => {
  const data = results()
  const rows = data?.results || []
  const note = (text: string) => ({ color: 'gold', text })
  if (issues().length) return note(issues().length + ' issues')
  if (data?.error) return note('Engine error')
  if (!data) return { color: '', text: 'Compiling…' }
  if (canStartClean() && sd() === work().profiles[0] && rows.length === 2 &&
      rows[0].valid && !rows[1].valid && !rows.some((r: any) => r.incomplete || r.warnings?.length))
    return note('1 of 2 examples passed')
  if (rows.some((r: any) => !r.valid)) return note('Example failed')
  if (rows.some((r: any) => r.incomplete)) return note('Incomplete checks')
  if (rows.some((r: any) => r.warnings?.length)) return note('With warnings')
  return { color: 'green', text: rows.length ? 'Examples passed' : 'Schema ready' }
})
