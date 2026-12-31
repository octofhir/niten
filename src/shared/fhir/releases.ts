import { type SD } from './primitives.ts'

export const releases = { '4.0.1': 'R4', '5.0.0': 'R5', '6.0.0-ballot5': 'R6' } as const
export type Release = keyof typeof releases
export function releaseOf(profiles: SD[]): Release {
  const version = profiles[0]?.fhirVersion ?? '4.0.1'
  if (typeof version !== 'string' || !Object.hasOwn(releases, version))
    throw Error('Unsupported FHIR version. Use R4 4.0.1, R5 5.0.0 or R6 6.0.0-ballot5.')
  if (profiles.some((p) => (p?.fhirVersion ?? '4.0.1') !== version))
    throw Error(
      'Profiles from different FHIR releases cannot share a workspace. Create a workspace for the other release.'
    )
  return version as Release
}
