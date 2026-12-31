import { compile } from './fsh-compile.mjs'
import { checkFSH } from './fsh-check.mjs'
import { pathOf } from '../../src/entities/fsh/index.ts'
import { entries } from '../../src/entities/profile/index.ts'

// Patch only plain cardinality / MS lines. Don't rewrite macros, multiline
// text or shared RuleSets. Maki must still reproduce the whole selected set.
function patchSource(files, changes, desired) {
  const result = structuredClone(files)
  const edits = new Map()
  for (const c of changes) {
    if (c.layer !== 'definition') continue
    if (!['min', 'max', 'mustSupport', 'element'].includes(c.field)) return
    const profile = desired.find((p) => p.url === c.url)
    const e = profile && entries(profile).find((e) => e.id === c.id)
    if (
      !e ||
      (c.field === 'element' &&
        (c.after || Object.keys(e).some((k) => !['id', 'path', 'min', 'max', 'mustSupport'].includes(k))))
    )
      return
    if (!edits.has(profile.name)) edits.set(profile.name, new Map())
    edits.get(profile.name).set(e.id, e)
  }
  if (!edits.size) return
  for (const file of result) {
    if (/"""|\/\*/.test(file.text)) return
    const lines = file.text.split(/(?<=\n)/)
    for (let i = lines.length - 1; i >= 0; i--) {
      const header = lines[i].match(/^\s*(?:Profile|Extension):\s*(\w+)\s*(?:\/\/.*)?\s*$/)
      const rows = header && edits.get(header[1])
      if (!rows) continue
      let end = i + 1
      while (
        end < lines.length &&
        !/^\s*(?:Profile|Extension|Invariant|Instance|Alias|ValueSet|CodeSystem|RuleSet|Mapping|Logical|Resource):/.test(
          lines[end]
        )
      )
        end++
      while (end > i + 1 && !lines[end - 1].trim()) end--
      const nl = file.text.includes('\r\n') ? '\r\n' : '\n'
      const added = []
      for (const row of rows.values()) {
        const path = pathOf(row.id)
        const card = row.min != null || row.max != null ? (row.min ?? '') + '..' + (row.max ?? '') : ''
        const rule = [card, row.mustSupport ? 'MS' : ''].filter(Boolean).join(' ')
        if (!rule) return
        let hit = false
        for (let j = i + 1; j < end; j++) {
          const m = lines[j].match(
            /^(\*\s+)(\S+)([ \t]+)(?:\d*\.\.(?:\d+|\*)?(?:[ \t]+MS)?|MS)([ \t]*(?:\/\/[^\r\n]*)?\r?\n?)$/
          )
          if (!m || m[2] !== path) continue
          if (hit) return
          const prior = lines[j].slice(m[1].length + path.length + m[3].length, lines[j].length - m[4].length)
          // Keep an explicit inherited upper bound if only the flag changed.
          const onlyMS = changes
            .filter(
              (c) =>
                c.layer === 'definition' &&
                c.id === row.id &&
                desired.find((p) => p.url === c.url)?.name === header[1]
            )
            .every((c) => c.field === 'mustSupport')
          const replacement = onlyMS
            ? prior.replace(/(?:^|[ \t]+)MS$/, '') + (row.mustSupport ? ' MS' : '')
            : rule
          if (!replacement.trim()) return
          lines[j] = m[1] + path + m[3] + replacement + m[4]
          hit = true
        }
        if (!hit) added.push('* ' + path + ' ' + rule)
      }
      if (added.length) {
        const prefix = lines[end - 1].endsWith('\n') ? '' : nl
        lines.splice(end, 0, prefix + added.join(nl) + nl)
      }
      edits.delete(header[1])
    }
    file.text = lines.join('')
  }
  if (!edits.size) return result
}

export function reviewExport({ profiles, files, original, canonical, fhirVersion }) {
  if (!Array.isArray(profiles) || !profiles.length) throw Error('Choose a profile to check.')
  function check(input, base, mode) {
    const result = compile(input, fhirVersion, base)
    const report = checkFSH(profiles, result.profiles, fhirVersion)
    return { ...report, warnings: result.warnings, mode, files: input }
  }
  if (original) {
    try {
      const source = check(original.files, original.canonical, 'original')
      if (!source.changes.length) return source
      const patched = patchSource(original.files, source.changes, profiles)
      if (patched) {
        const candidate = check(patched, original.canonical, 'updated')
        if (!candidate.changes.length && !candidate.notes.length && !candidate.warnings.length)
          return candidate
      }
    } catch {
      // A backup may contain older sources. Never mistake the saved input
      // for the current edits when it doesn't compile and compare cleanly.
    }
  }
  return check(files, canonical, 'generated')
}
