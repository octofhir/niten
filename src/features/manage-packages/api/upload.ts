export async function uploadPackage(file: File, fhirVersion: string) {
  const response = await fetch('/api/packages/upload', {
    method: 'POST',
    body: file,
    headers: { 'Content-Type': 'application/gzip', 'X-FHIR-Version': fhirVersion },
  })
  const result = await response.json()
  if (result.error) throw Error(result.error)
  return result
}
