// Some endpoints return a structured diagnostic report even on a non-2xx
// response. Only require a success status for calls with an explicit fallback.
export async function postJson<T = any>(
  path: string,
  data: object,
  options: { signal?: AbortSignal; fallback?: string } = {}
): Promise<T> {
  const response = await fetch('/api/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    signal: options.signal,
  })
  const result = await response.json()
  if (result.error || (!response.ok && options.fallback))
    throw Object.assign(Error(result.error || options.fallback), { code: result.code })
  return result
}
