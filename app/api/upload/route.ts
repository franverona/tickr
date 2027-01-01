import { randomUUID } from 'crypto'
import { writeFile, mkdir } from 'fs/promises'
import { NextRequest, NextResponse } from 'next/server'
import path from 'path'
import { hasAccess } from '@/lib/auth'
import { createBlobUploadUrl, UPLOADS_DIR } from '@/lib/upload-store'
import { UPLOAD_EXT_TO_MIME, usesBlob } from '@/lib/upload-types'

const MAX_SIZE_BYTES = 100 * 1024 * 1024

// Reversed so the first extension listed for a type wins (jpg over jpeg)
const MIME_TO_EXT = Object.fromEntries(
  Object.entries(UPLOAD_EXT_TO_MIME)
    .reverse()
    .map(([ext, mime]) => [mime, ext]),
)

// Browsers often send an empty or vendor type for .md, .csv and .zip. Both are
// client-declared, but files are served with nosniff and a sandbox CSP anyway.
function uploadExtension(file: { name: string; type: string }): string | null {
  if (Object.hasOwn(MIME_TO_EXT, file.type)) return MIME_TO_EXT[file.type]
  const ext = path.extname(file.name).slice(1).toLowerCase()
  return Object.hasOwn(UPLOAD_EXT_TO_MIME, ext) ? ext : null
}

// Room for multipart boundaries and part headers on top of the file itself
const MAX_BODY_BYTES = MAX_SIZE_BYTES + 64 * 1024

// Answers {} when the files are kept in public/uploads: the browser then sends the file here
async function directUpload(req: NextRequest): Promise<NextResponse> {
  if (!usesBlob()) return NextResponse.json({})

  const { name, type, size } = (await req.json().catch(() => null)) ?? {}
  if (
    typeof name !== 'string' ||
    typeof type !== 'string' ||
    !Number.isSafeInteger(size) ||
    size < 0
  ) {
    return NextResponse.json({ error: 'Malformed upload' }, { status: 400 })
  }
  const ext = uploadExtension({ name, type })
  if (!ext) {
    return NextResponse.json({ error: 'Unsupported file type' }, { status: 400 })
  }
  if (size > MAX_SIZE_BYTES) {
    return NextResponse.json({ error: 'File exceeds 100 MB limit' }, { status: 400 })
  }
  const filename = `${randomUUID()}.${ext}`
  return NextResponse.json({
    url: `/uploads/${filename}`,
    uploadUrl: await createBlobUploadUrl(filename, size),
  })
}

export async function POST(req: NextRequest) {
  if (!hasAccess(req.headers, req.cookies)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // Route handlers get no CSRF check, unlike Server Actions
  const origin = req.headers.get('origin')
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host')
  if (origin) {
    let originHost: string | null = null
    try {
      originHost = new URL(origin).host
    } catch {}
    if (originHost !== host) {
      return NextResponse.json({ error: 'Cross-origin upload rejected' }, { status: 403 })
    }
  }

  // Reject on the declared size before formData() buffers the whole body
  const contentLength = Number(req.headers.get('content-length'))
  if (!contentLength) {
    return NextResponse.json({ error: 'Content-Length required' }, { status: 411 })
  }
  if (contentLength > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'File exceeds 100 MB limit' }, { status: 413 })
  }

  if (req.headers.get('content-type')?.startsWith('application/json')) return directUpload(req)
  // Vercel's disk is read-only, and a file saved elsewhere would be missing from Blob
  if (usesBlob()) {
    return NextResponse.json({ error: 'Reload the page and try again' }, { status: 400 })
  }

  let formData: FormData
  try {
    formData = await req.formData()
  } catch {
    return NextResponse.json({ error: 'Malformed upload' }, { status: 400 })
  }
  const file = formData.get('file')

  if (!(file instanceof File)) {
    return NextResponse.json({ error: 'No file provided' }, { status: 400 })
  }
  const ext = uploadExtension(file)
  if (!ext) {
    return NextResponse.json({ error: 'Unsupported file type' }, { status: 400 })
  }
  if (file.size > MAX_SIZE_BYTES) {
    return NextResponse.json({ error: 'File exceeds 100 MB limit' }, { status: 400 })
  }

  const filename = `${randomUUID()}.${ext}`
  const dest = path.join(UPLOADS_DIR, filename)

  await mkdir(UPLOADS_DIR, { recursive: true })
  await writeFile(dest, Buffer.from(await file.arrayBuffer()))

  return NextResponse.json({ url: `/uploads/${filename}` })
}
