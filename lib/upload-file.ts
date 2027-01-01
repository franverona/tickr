async function post(body: FormData | string): Promise<{ url?: string; uploadUrl?: string }> {
  const res = await fetch('/api/upload', {
    method: 'POST',
    body,
    ...(typeof body === 'string' && { headers: { 'Content-Type': 'application/json' } }),
  })
  if (!res.ok) {
    // A proxy 413 or a crash page isn't JSON
    const error = await res
      .json()
      .then((b: { error?: string }) => b.error)
      .catch(() => undefined)
    throw new Error(error ?? `Upload failed (HTTP ${res.status})`)
  }
  return res.json()
}

/** Stores the file and returns its `/uploads/<name>` path */
export async function uploadFile(file: File): Promise<string> {
  // With Vercel Blob the server answers with an address to send the file to; otherwise it takes
  // the file itself
  const direct = await post(JSON.stringify({ name: file.name, type: file.type, size: file.size }))
  if (direct.url && direct.uploadUrl) {
    const res = await fetch(direct.uploadUrl, { method: 'PUT', body: file })
    if (!res.ok) throw new Error(`Upload failed (HTTP ${res.status})`)
    return direct.url
  }
  const form = new FormData()
  form.append('file', file)
  return (await post(form)).url!
}
