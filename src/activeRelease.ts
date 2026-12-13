import { releases, type Release } from './releases'
const requested = new URL(location.href).searchParams.get('release')?.toUpperCase() ?? 'R4'
const choice = (Object.keys(releases) as Release[]).find((v) => releases[v] === requested)
if (!choice) {
  document.getElementById('app')!.innerText =
    'Unknown FHIR release. Choose ?release=R4, ?release=R5 or ?release=R6.'
  throw Error('Unknown FHIR release')
}
export const fhirVersion = choice
export const release = releases[choice]
export const packageName = 'hl7.fhir.' + release.toLowerCase() + '.core'
document.title = 'Niten · ' + release + ' profile designer'
