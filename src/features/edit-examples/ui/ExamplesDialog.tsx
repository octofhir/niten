import { commit, samples, sd, show, validate } from '../../../entities/workspace/index.ts'
import { DialogForm } from '../../../shared/ui/index.ts'

export function ExamplesDialog() {
  function save(form: FormData) {
    const docs = JSON.parse(String(form.get('docs') || '').trim())
    if (!Array.isArray(docs) || docs.length > 50 || docs.some((x) => x?.resourceType !== sd().type))
      throw Error('Provide a JSON array of up to 50 ' + sd().type + ' resources.')
    commit((w) => (w.samples[sd().url] = docs))
    validate()
  }

  return (
    <DialogForm title="Edit examples" onSave={save} onClose={() => show('')}>
      <p>
        Up to 50 synthetic resources. Examples are saved to the local workspace. Do not use patient
        data.
      </p>
      <textarea rows={14} name="docs" value={JSON.stringify(samples(), null, 2)} required />
    </DialogForm>
  )
}
