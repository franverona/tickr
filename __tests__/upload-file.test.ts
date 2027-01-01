import { afterEach, describe, expect, it, vi } from 'vitest'
import { uploadFile } from '../lib/upload-file'

const file = new File(['video'], 'clip.mp4', { type: 'video/mp4' })
const signed = { url: '/uploads/new.mp4', uploadUrl: 'https://vercel.com/api/blob/?signed' }

describe('uploadFile', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('sends the file straight to Blob when the server signs an address', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json(signed))
      .mockResolvedValueOnce(Response.json({}))
    vi.stubGlobal('fetch', fetchMock)
    expect(await uploadFile(file)).toBe('/uploads/new.mp4')
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      name: 'clip.mp4',
      type: 'video/mp4',
      size: 5,
    })
    expect(fetchMock).toHaveBeenLastCalledWith(signed.uploadUrl, { method: 'PUT', body: file })
  })

  it('fails when Blob refuses the file, so no broken link is saved', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(Response.json(signed))
        .mockResolvedValueOnce(Response.json({ error: {} }, { status: 403 })),
    )
    await expect(uploadFile(file)).rejects.toThrow('Upload failed (HTTP 403)')
  })
})
