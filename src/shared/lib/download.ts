export function download(file: string, body: any) {
  const a = document.createElement('a')
  a.download = file
  a.href = URL.createObjectURL(
    body instanceof Blob ? body : new Blob([typeof body === 'string' ? body : JSON.stringify(body, null, 2)], {
      type: file.endsWith('.fsh') ? 'text/plain' : 'application/json',
    })
  )
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 3000)
}
