// All compilers run locally. Isolate their output and keep profile
// compilation and snapshot comparisons off the editor's HTTP event loop.
import { compile, compatibility } from './fsh-compile.mjs'
import { reviewExport } from './fsh-review.mjs'

let input = ''
process.stdin.setEncoding('utf8')
for await (const chunk of process.stdin) input += chunk
console.log = console.warn = console.info = () => {}
try {
  const {
    source,
    files = [{ name: 'profiles.fsh', text: source }],
    profiles,
    original,
    canonical,
    fhirVersion = '4.0.1',
    sushi,
  } = JSON.parse(input)
  const result = profiles
    ? reviewExport({ profiles, files, original, canonical, fhirVersion })
    : compile(files, fhirVersion, canonical)
  if (sushi === true)
    result.compatibility = await compatibility(
      result.files ?? files,
      profiles ?? result.profiles,
      fhirVersion,
      result.mode && result.mode !== 'generated' ? original.canonical : canonical
    )
  process.stdout.write(JSON.stringify(result))
} catch (error) {
  process.stdout.write(
    JSON.stringify({
      diagnostics: error.diagnostics ?? [{ message: error.message }],
      warnings: error.warnings ?? [],
    })
  )
}
