import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const DATA = Buffer.from('0123456789')
vi.mock('fs/promises', () => ({
  open: vi.fn(async () => ({
    stat: async () => ({ size: DATA.length, isFile: () => true }),
    close: async () => {},
  })),
}))

vi.mock('fs', async () => {
  const { Readable } = await import('stream')
  return {
    createReadStream: vi.fn((_path: string, { start, end }: { start: number; end: number }) =>
      Readable.from([DATA.subarray(start, end + 1)]),
    ),
  }
})

const blobGet = vi.hoisted(() => vi.fn())
vi.mock('@vercel/blob', () => ({ get: blobGet }))

import { GET } from '../app/api/uploads/[...path]/route'

function get(file: string, headers: Record<string, string> = {}) {
  return GET(
    new NextRequest(`http://localhost/uploads/${file}`, {
      headers: { host: 'localhost', ...headers },
    }),
    {
      params: Promise.resolve({ path: [file] }),
    },
  )
}

describe('GET /uploads/*', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('needs a session once the login is configured, and is never cached publicly', async () => {
    expect((await get('notes.txt')).headers.get('cache-control')).toMatch(/^private/)
    vi.stubEnv('SESSION_SECRET', 's'.repeat(32))
    expect((await get('notes.txt')).status).toBe(401)
  })

  it('sends nosniff and a sandbox CSP for non-PDF files', async () => {
    const res = await get('notes.txt')
    expect(res.headers.get('content-type')).toBe('text/plain')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('content-security-policy')).toBe("sandbox; frame-ancestors 'none'")
    expect(res.headers.get('x-frame-options')).toBe('DENY')
  })

  it('leaves PDFs unsandboxed so the browser can render them', async () => {
    const res = await get('spec.pdf')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('content-security-policy')).toBe("frame-ancestors 'none'")
    expect(res.headers.get('x-frame-options')).toBe('DENY')
  })

  it('sends the whole file without a Range header', async () => {
    const res = await get('clip.mp4')
    expect(res.status).toBe(200)
    expect(res.headers.get('accept-ranges')).toBe('bytes')
    expect(await res.text()).toBe('0123456789')
  })

  it.each([
    ['bytes=2-5', 'bytes 2-5/10', '2345'],
    ['bytes=7-', 'bytes 7-9/10', '789'],
    ['bytes=-3', 'bytes 7-9/10', '789'],
    ['bytes=8-100', 'bytes 8-9/10', '89'],
  ])('serves %s as a partial response', async (range, contentRange, body) => {
    const res = await get('clip.mp4', { range })
    expect(res.status).toBe(206)
    expect(res.headers.get('content-range')).toBe(contentRange)
    expect(await res.text()).toBe(body)
  })

  it.each(['bytes=10-', 'bytes=5-2'])('rejects the unsatisfiable range %s', async (range) => {
    const res = await get('clip.mp4', { range })
    expect(res.status).toBe(416)
    expect(res.headers.get('content-range')).toBe('bytes */10')
  })

  describe('from Vercel Blob', () => {
    beforeEach(() => {
      blobGet.mockReset()
      vi.stubEnv('BLOB_STORE_ID', 'store_x')
    })
    const found = (body: string, headers: Record<string, string>) =>
      blobGet.mockResolvedValue({ stream: new Response(body).body, headers: new Headers(headers) })

    it('never reaches Blob without a session', async () => {
      vi.stubEnv('SESSION_SECRET', 's'.repeat(32))
      expect((await get('a.png')).status).toBe(401)
      expect(blobGet).not.toHaveBeenCalled()
    })

    it("sends the file with our own headers, not Blob's", async () => {
      found('hi', { 'content-length': '2', 'content-type': 'text/html' })
      const res = await get('notes.txt')
      expect(res.status).toBe(200)
      expect(await res.text()).toBe('hi')
      expect(res.headers.get('content-type')).toBe('text/plain')
      expect(res.headers.get('content-security-policy')).toBe("sandbox; frame-ancestors 'none'")
      expect(res.headers.get('x-content-type-options')).toBe('nosniff')
      expect(res.headers.get('cache-control')).toMatch(/^private/)
    })

    it.each([
      ['bytes=2-5', 'bytes=2-5'],
      ['bytes=-3', 'bytes=-3'],
      ['bytes=7-', 'bytes=7-4194310'],
    ])('passes %s on', async (range, sent) => {
      found('2345', { 'content-length': '4', 'content-range': 'bytes 2-5/10' })
      const res = await get('clip.mp4', { range })
      expect(blobGet.mock.calls[0][1].headers.Range).toBe(sent)
      expect(res.status).toBe(206)
      expect(res.headers.get('content-range')).toBe('bytes 2-5/10')
    })

    it('answers 416 past the end, and fails on any other error', async () => {
      blobGet.mockRejectedValue(
        new Error('Vercel Blob: Failed to fetch blob: 416 Requested Range Not Satisfiable'),
      )
      expect((await get('clip.mp4', { range: 'bytes=10-' })).status).toBe(416)
      blobGet.mockRejectedValue(new Error('Vercel Blob: suspended'))
      await expect(get('clip.mp4')).rejects.toThrow('suspended')
    })

    it("turns Blob's impossible 206 for a range past the end into a 416", async () => {
      found('', { 'content-range': 'bytes 99-9/10' })
      const res = await get('clip.mp4', { range: 'bytes=99-' })
      expect(res.status).toBe(416)
      expect(res.headers.get('content-range')).toBe('bytes */10')
    })

    it('answers 404 to a missing file or anything but a plain name', async () => {
      blobGet.mockResolvedValue(null)
      expect((await get('gone.png')).status).toBe(404)
      blobGet.mockClear()
      for (const name of ['https://evil.example/a.png', '../a.png', '.a', 'a/b.png']) {
        expect((await get(name)).status).toBe(404)
      }
      expect(blobGet).not.toHaveBeenCalled()
    })
  })
})
