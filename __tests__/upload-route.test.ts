import { rm } from 'fs/promises'
import { NextRequest } from 'next/server'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { issueSignedToken, presignUrl } = vi.hoisted(() => ({
  issueSignedToken: vi.fn(async () => ({})),
  presignUrl: vi.fn(async () => ({ presignedUrl: 'https://vercel.com/api/blob/?signed' })),
}))
vi.mock('@vercel/blob', () => ({ issueSignedToken, presignUrl }))

import { POST } from '../app/api/upload/route'

function upload(headers: Record<string, string>) {
  // An empty form: requests that pass the checks stop at "No file provided",
  // so nothing is written to public/uploads
  return POST(
    new NextRequest('http://localhost:9876/api/upload', {
      method: 'POST',
      headers: {
        host: 'localhost:9876',
        'content-type': 'multipart/form-data; boundary=x',
        ...headers,
      },
      body: '--x--\r\n',
    }),
  )
}

describe('POST /api/upload', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('needs a session once the login is configured', async () => {
    vi.stubEnv('SESSION_SECRET', 's'.repeat(32))
    const res = await upload({ origin: 'http://localhost:9876', 'content-length': '7' })
    expect(res.status).toBe(401)
  })

  it('rejects a cross-origin request', async () => {
    const res = await upload({ origin: 'https://evil.example', 'content-length': '7' })
    expect(res.status).toBe(403)
  })

  it('rejects a declared body over the limit before parsing it', async () => {
    const res = await upload({ origin: 'http://localhost:9876', 'content-length': '500000000' })
    expect(res.status).toBe(413)
  })

  it('accepts a same-origin request within the limit', async () => {
    const res = await upload({ origin: 'http://localhost:9876', 'content-length': '7' })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'No file provided' })
  })

  it('answers 400, not 500, to a malformed multipart body', async () => {
    const res = await POST(
      new NextRequest('http://localhost:9876/api/upload', {
        method: 'POST',
        headers: {
          host: 'localhost:9876',
          origin: 'http://localhost:9876',
          'content-type': 'multipart/form-data; boundary=x',
          'content-length': '7',
        },
        body: 'garbage',
      }),
    )
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Malformed upload' })
  })

  describe('file types', () => {
    async function uploadFile(file: File) {
      const body = new FormData()
      body.append('file', file)
      const res = await POST(
        new NextRequest('http://localhost:9876/api/upload', {
          method: 'POST',
          headers: { host: 'localhost:9876', 'content-length': '1000' },
          body,
        }),
      )
      const json = await res.json()
      if (json.url) await rm(path.join(process.cwd(), 'public', json.url))
      return { status: res.status, json }
    }

    it('falls back to the extension when the browser sends no type', async () => {
      const { status, json } = await uploadFile(new File(['# hi'], 'notes.md', { type: '' }))
      expect(status).toBe(200)
      expect(json.url).toMatch(/^\/uploads\/[\w-]+\.md$/)
    })

    it('names a file by its declared type first', async () => {
      const { json } = await uploadFile(new File(['x'], 'photo.jpeg', { type: 'image/jpeg' }))
      expect(json.url).toMatch(/\.jpg$/)
    })

    it.each([
      ['clip.mov', 'video/quicktime'],
      ['clip.mp4', 'video/mp4'],
      ['clip.webm', 'video/webm'],
    ])('accepts the video %s', async (name, type) => {
      const { status, json } = await uploadFile(new File(['x'], name, { type }))
      expect(status).toBe(200)
      expect(json.url).toMatch(new RegExp(`\\.${name.split('.')[1]}$`))
    })

    it.each([
      ['run.exe', 'application/x-msdownload'],
      ['x.constructor', ''],
    ])('rejects %s', async (name, type) => {
      const { status, json } = await uploadFile(new File(['x'], name, { type }))
      expect(status).toBe(400)
      expect(json).toEqual({ error: 'Unsupported file type' })
    })
  })

  describe('direct uploads', () => {
    const ask = (body: unknown, headers: Record<string, string> = {}) =>
      POST(
        new NextRequest('http://localhost:9876/api/upload', {
          method: 'POST',
          headers: {
            host: 'localhost:9876',
            origin: 'http://localhost:9876',
            'content-type': 'application/json',
            'content-length': '100',
            ...headers,
          },
          body: JSON.stringify(body),
        }),
      )
    const video = { name: 'clip.mp4', type: 'video/mp4', size: 30_000_000 }

    beforeEach(() => {
      vi.clearAllMocks()
      vi.stubEnv('BLOB_STORE_ID', 'store_x')
    })

    it('asks for the file itself when Vercel Blob is not connected', async () => {
      vi.stubEnv('BLOB_STORE_ID', '')
      expect(await (await ask(video)).json()).toEqual({})
      expect(issueSignedToken).not.toHaveBeenCalled()
    })

    it('signs an address for one new file of the declared size', async () => {
      const { url, uploadUrl } = await (await ask(video)).json()
      expect(url).toMatch(/^\/uploads\/[\w-]+\.mp4$/)
      expect(uploadUrl).toBe('https://vercel.com/api/blob/?signed')
      const limits = { pathname: url.slice('/uploads/'.length), maximumSizeInBytes: video.size }
      expect(issueSignedToken).toHaveBeenCalledWith(
        expect.objectContaining({ ...limits, operations: ['put'] }),
      )
      expect(presignUrl).toHaveBeenCalledWith(
        {},
        expect.objectContaining({ ...limits, access: 'private', allowOverwrite: false }),
      )
    })

    it.each([
      ['an unsupported type', { ...video, name: 'run.exe', type: '' }, 'Unsupported file type'],
      ['a file over 100 MB', { ...video, size: 104857601 }, 'File exceeds 100 MB limit'],
      ['a negative size', { ...video, size: -1 }, 'Malformed upload'],
      ['a made-up size', { ...video, size: '5' }, 'Malformed upload'],
      ['no details', null, 'Malformed upload'],
    ])('refuses %s', async (_, body, error) => {
      const res = await ask(body)
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error })
      expect(issueSignedToken).not.toHaveBeenCalled()
    })

    it('signs nothing for another site or without a session', async () => {
      expect((await ask(video, { origin: 'https://evil.example' })).status).toBe(403)
      vi.stubEnv('SESSION_SECRET', 's'.repeat(32))
      expect((await ask(video)).status).toBe(401)
      expect(issueSignedToken).not.toHaveBeenCalled()
    })

    it("doesn't save a file to disk when Vercel Blob is connected", async () => {
      const res = await upload({ origin: 'http://localhost:9876', 'content-length': '7' })
      expect(res.status).toBe(400)
      expect((await res.json()).error).toMatch(/Reload/)
    })
  })
})
