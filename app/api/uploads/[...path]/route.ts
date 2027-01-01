import { createReadStream } from 'fs'
import { open } from 'fs/promises'
import { NextRequest, NextResponse } from 'next/server'
import path from 'path'
import { Readable } from 'stream'
import { hasAccess } from '@/lib/auth'
import { openBlob, UPLOADS_DIR } from '@/lib/upload-store'
import { UPLOAD_EXT_TO_MIME, usesBlob } from '@/lib/upload-types'

const RANGE_CHUNK_BYTES = 4 * 1024 * 1024

function uploadHeaders(name: string): Record<string, string> {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  const contentType = UPLOAD_EXT_TO_MIME[ext] ?? 'application/octet-stream'
  return {
    'Content-Type': contentType,
    'Cache-Control': 'private, max-age=31536000, immutable',
    'Accept-Ranges': 'bytes',
    // Served from the app's origin, so no sniffing and sandboxed. Not PDFs:
    // Chrome won't render one under a sandbox CSP.
    'X-Content-Type-Options': 'nosniff',
    // next.config.ts's anti-framing headers skip uploads, so they're set here
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy':
      contentType === 'application/pdf'
        ? "frame-ancestors 'none'"
        : "sandbox; frame-ancestors 'none'",
  }
}

async function serveBlob(segments: string[], range: RegExpExecArray | null) {
  const [name] = segments
  if (segments.length !== 1 || !/^\w[\w.-]*$/.test(name)) {
    return new NextResponse(null, { status: 404 })
  }
  let wanted: string | undefined
  if (range && (range[1] || range[2])) {
    // Open-ended ranges get a chunk at a time, as below
    const end = range[1] && !range[2] ? Number(range[1]) + RANGE_CHUNK_BYTES - 1 : range[2]
    wanted = `bytes=${range[1]}-${end}`
  }
  const file = await openBlob(name, wanted)
  if (!file) return new NextResponse(null, { status: 404 })
  if (file === 'bad-range') return new NextResponse(null, { status: 416 })
  const contentRange = file.headers.get('content-range')
  // Blob answers a range past the end with a 206 that ends before it starts
  const [, start, end, size] = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(contentRange ?? '') ?? []
  if (Number(start) > Number(end)) {
    await file.stream.cancel()
    return new NextResponse(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${size}` },
    })
  }
  const length = file.headers.get('content-length')
  return new NextResponse(file.stream, {
    status: contentRange ? 206 : 200,
    headers: {
      ...uploadHeaders(name),
      ...(length && { 'Content-Length': length }),
      ...(contentRange && { 'Content-Range': contentRange }),
    },
  })
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  if (!hasAccess(req.headers, req.cookies)) return new NextResponse(null, { status: 401 })

  const segments = (await ctx.params).path
  // Video seeking needs ranges, and Safari won't play without them. Single range only.
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') ?? '')
  if (usesBlob()) return serveBlob(segments, range)

  const filePath = path.join(UPLOADS_DIR, ...segments)

  if (!filePath.startsWith(UPLOADS_DIR + path.sep) && filePath !== UPLOADS_DIR) {
    return new NextResponse(null, { status: 403 })
  }

  let file
  try {
    file = await open(filePath)
  } catch {
    return new NextResponse(null, { status: 404 })
  }
  try {
    const info = await file.stat()
    // A directory opens fine but can't be streamed
    if (!info.isFile()) return new NextResponse(null, { status: 404 })
    const { size } = info
    let status = 200
    let start = 0
    let end = size - 1
    if (range && (range[1] || range[2])) {
      if (range[1]) {
        start = Number(range[1])
        // Open-ended ranges get a chunk at a time, so seeking doesn't read the whole file
        end = Math.min(range[2] ? Number(range[2]) : start + RANGE_CHUNK_BYTES - 1, size - 1)
      } else {
        start = Math.max(size - Number(range[2]), 0) // suffix: the last N bytes
      }
      if (start > end || start >= size) {
        return new NextResponse(null, {
          status: 416,
          headers: { 'Content-Range': `bytes */${size}` },
        })
      }
      status = 206
    }
    // Streamed, so a 100 MB video isn't buffered in memory per request
    const body =
      size === 0
        ? null
        : (Readable.toWeb(createReadStream(filePath, { start, end })) as ReadableStream)

    return new NextResponse(body, {
      status,
      headers: {
        ...uploadHeaders(filePath),
        'Content-Length': String(end - start + 1),
        ...(status === 206 && { 'Content-Range': `bytes ${start}-${end}/${size}` }),
      },
    })
  } catch {
    return new NextResponse(null, { status: 404 })
  } finally {
    await file.close()
  }
}
