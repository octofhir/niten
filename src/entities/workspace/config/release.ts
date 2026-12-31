import { startError } from '../../../shared/ui/index.ts'
import { releases, type Release } from '../../../shared/fhir/index.ts'

const requested = new URL(location.href).searchParams.get('release')?.toUpperCase() ?? 'R4'
const choice = (Object.keys(releases) as Release[]).find((v) => releases[v] === requested)
if (!choice) {
  startError(
    'Choose a FHIR release',
    'Niten could not recognize the release in this link. Each release has its own local workspace.',
    Object.entries(releases).map(([version, tag]) => [tag + ' · ' + version, '/?release=' + tag])
  )
}
export const fhirVersion = choice
export const release = releases[choice]
export const packageName = 'hl7.fhir.' + release.toLowerCase() + '.core'
document.title = 'Niten · ' + release + ' profile designer'
