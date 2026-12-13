export function validDependencies(profiles, deps) {
  if (deps === undefined) return true
  return (
    !!deps &&
    typeof deps === 'object' &&
    !Array.isArray(deps) &&
    !Object.hasOwn(deps, profiles[0]?.url) &&
    Object.entries(deps).every(
      ([url, d]) =>
        profiles.some((p) => p?.url === url) &&
        typeof d?.name === 'string' &&
        d.name.trim() &&
        typeof d.version === 'string' &&
        d.version.trim() &&
        typeof d.core === 'boolean'
    )
  )
}
