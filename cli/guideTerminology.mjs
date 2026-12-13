// Report only relationships to known workspace resources. A declared dependency
// may supply a different edition, so an omitted local copy is advisory.
export function terminologyWarnings(w, guide) {
  const selected = new Set(guide.terminology ?? [])
  const local = new Map((w.terminology ?? []).map((t) => [t.resourceType + ' ' + t.url, t]))
  const warnings = new Map()
  function reference(source, type, canonical, version) {
    if (typeof canonical !== 'string') return
    const [url, pin] = canonical.split('|')
    const term = local.get(type + ' ' + url)
    if (!term) return
    const requested = version || pin
    const available = term.version ?? guide.version
    const reason = !selected.has(url)
      ? 'omitted'
      : requested && requested !== '*' && requested !== available
      ? 'version-mismatch'
      : null
    if (reason) {
      const item = {
        source,
        type,
        url,
        reason,
        ...(requested && { requested }),
        ...(reason === 'version-mismatch' && { available }),
      }
      warnings.set(JSON.stringify(item), item)
    }
  }
  for (const p of w.profiles) {
    if (w.dependencies?.[p.url]) continue
    for (const e of p.differential.element) {
      const source = p.name + ' · ' + e.id
      reference(source, 'ValueSet', e.binding?.valueSet)
      if (Array.isArray(e.binding?.additional))
        for (const b of e.binding.additional) reference(source, 'ValueSet', b?.valueSet)
    }
  }
  for (const t of w.terminology ?? []) {
    if (!selected.has(t.url)) continue
    const source = t.name || t.url
    if (t.resourceType === 'ConceptMap') {
      for (const group of t.group) {
        reference(source, 'CodeSystem', group.source, group.sourceVersion)
        reference(source, 'CodeSystem', group.target, group.targetVersion)
      }
      for (const field of [
        'sourceCanonical',
        'targetCanonical',
        'sourceScopeCanonical',
        'targetScopeCanonical',
      ])
        reference(source, 'ValueSet', t[field])
    } else if (t.resourceType === 'CodeSystem') {
      reference(source, 'CodeSystem', t.supplements)
      reference(source, 'ValueSet', t.valueSet)
    } else {
      for (const field of ['include', 'exclude']) {
        const groups = t.compose?.[field]
        if (!Array.isArray(groups)) continue
        for (const group of groups) {
          reference(
            source,
            'CodeSystem',
            group?.system,
            typeof group?.version === 'string' ? group.version : undefined
          )
          if (Array.isArray(group?.valueSet))
            for (const url of group.valueSet) reference(source, 'ValueSet', url)
        }
      }
    }
  }
  return [...warnings.values()]
}
