const text = { type: 'string', pattern: '\\S' }
const invariant = {
  type: 'object',
  required: ['key', 'severity', 'human', 'expression'],
  additionalProperties: false,
  properties: {
    key: { type: 'string', pattern: '^[A-Za-z0-9.-]{1,64}$' },
    severity: { type: 'string', enum: ['error', 'warning'] },
    human: text,
    expression: { ...text, description: 'FHIRPath expression evaluated in the element context.' },
    source: { ...text, description: 'If supplied, must be the edited profile URL.' },
  },
}
export const fields = {
  min: { type: ['integer', 'null'], minimum: 0, maximum: 2147483647 },
  max: { type: ['string', 'null'], pattern: '^(0|[1-9][0-9]*|[*])$' },
  mustSupport: { type: ['boolean', 'null'] },
  short: { type: ['string', 'null'], minLength: 1 },
  definition: { type: ['string', 'null'], minLength: 1 },
  binding: {
    type: ['object', 'null'],
    description: 'Replace the local value set binding. Use null to inherit.',
    required: ['strength', 'valueSet'],
    additionalProperties: false,
    properties: {
      strength: { type: 'string', enum: ['required', 'extensible', 'preferred', 'example'] },
      valueSet: {
        type: 'string',
        pattern: '^(?:https?://[^\\s|#/?]+(?:[/?][^\\s|#]*)?|urn:[A-Za-z0-9-]+:[^\\s|#]+)(?:\\|[^\\s|#]+)?$',
        description: 'HTTP(S) canonical or URN with an optional |version.',
      },
      description: text,
    },
  },
  constraint: {
    type: ['array', 'null'],
    description: 'Replace all local invariants on this element. Use unique keys or null to clear.',
    minItems: 1,
    items: invariant,
  },
}

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Object.assign(new Error(message), { code: 'invalid_input' })
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// Both editable rule shapes have only string leaves. Keep the CLI checks
// aligned with the schema returned by MCP tools/list.
function checkRule(
  value: unknown,
  schema: { required: string[]; properties: Record<string, { enum?: string[]; pattern?: string }> },
  label: string
) {
  check(
    object(value) && schema.required.every((key) => Object.hasOwn(value, key)),
    label + ' requires ' + schema.required.join(', ') + '.'
  )
  for (const [key, item] of Object.entries(value)) {
    check(Object.hasOwn(schema.properties, key), 'Unexpected field in ' + label + '.')
    const field = schema.properties[key]
    check(
      typeof item === 'string' &&
        (!field.enum || field.enum.includes(item)) &&
        (!field.pattern || new RegExp(field.pattern).test(item)),
      'Invalid value for ' + label + '.' + key + '.'
    )
  }
}

export function checkChanges(changes: unknown, url: string): asserts changes is Record<string, unknown> {
  check(object(changes) && Object.keys(changes).length > 0, 'Provide at least one change.')
  for (const [k, v] of Object.entries(changes)) {
    check(Object.hasOwn(fields, k), 'Unsupported edit field. See niten_describe.')
    if (v === null) continue
    if (k === 'binding') {
      checkRule(v, fields.binding, k)
      continue
    }
    if (k === 'constraint') {
      check(Array.isArray(v) && v.length > 0, 'Use a nonempty constraint array or null to clear.')
      const keys = new Set()
      for (const [i, item] of v.entries()) {
        checkRule(item, invariant, 'constraint[' + i + ']')
        check(item.source === undefined || item.source === url, 'Only local invariants can be edited.')
        check(!keys.has(item.key), 'Duplicate invariant key in constraint.')
        keys.add(item.key)
      }
      continue
    }
    const valid =
      k === 'min'
        ? typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= fields.min.maximum
        : k === 'max'
          ? typeof v === 'string' && new RegExp(fields.max.pattern).test(v)
          : k === 'mustSupport'
            ? typeof v === 'boolean'
            : typeof v === 'string' && v.trim().length > 0
    check(valid, 'Invalid value for ' + k + '.')
  }
}
