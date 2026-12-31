export type SD = Record<string, any>
export type Element = Record<string, any>
export const HL7 = 'http://hl7.org/fhir/StructureDefinition/'
export const canonical = 'https://example.org/fhir/StructureDefinition/'
export const slug = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
