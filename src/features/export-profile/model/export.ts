import { active, results, sd, show, toast } from '../../../entities/workspace/index.ts'
import { download } from '../../../shared/lib/index.ts'

export const textFor = (f: string) =>
  JSON.stringify(f === 'SD JSON' ? active() : results()?.schema, null, 2) ||
  results()?.error ||
  'Compiling schema…'

export function saveAs(f: string) {
  if (f === 'FSH') return show('Export FSH')
  if (f === 'FHIRSchema' && !results()?.schema) {
    toast('Schema unavailable')
    return
  }
  download(
    sd().id + ({ FSH: '.fsh', 'SD JSON': '.json', FHIRSchema: '.fhirschema.json' }[f] || '.txt'),
    textFor(f)
  )
}
