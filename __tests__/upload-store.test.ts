import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const blob = vi.hoisted(() => ({ del: vi.fn(), get: vi.fn(), list: vi.fn() }))
vi.mock('@vercel/blob', () => blob)

import { getUploadStore } from '../lib/upload-store'

describe('the Vercel Blob store', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', 'token')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('is only used when connected', () => {
    expect(getUploadStore().label).toBe('Vercel Blob')
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', '')
    vi.stubEnv('BLOB_STORE_ID', '')
    expect(getUploadStore().label).toMatch(/public.uploads$/)
  })

  it('tells a missing file from one it could not read', async () => {
    blob.get.mockResolvedValueOnce({ stream: new Response('png').body })
    expect(Buffer.from((await getUploadStore().read('a.png'))!).toString()).toBe('png')
    blob.get.mockResolvedValueOnce(null)
    expect(await getUploadStore().read('gone.png')).toBeNull()
    blob.get.mockRejectedValueOnce(new Error('suspended'))
    await expect(getUploadStore().read('a.png')).rejects.toThrow('suspended')
  })

  it('lists every page', async () => {
    const file = (pathname: string) => ({ pathname, size: 1, uploadedAt: new Date(5) })
    blob.list
      .mockResolvedValueOnce({ blobs: [file('a.png')], hasMore: true, cursor: 'next' })
      .mockResolvedValueOnce({ blobs: [file('b.png')], hasMore: false })
    expect(await getUploadStore().list()).toEqual([
      { name: 'a.png', bytes: 1, modifiedMs: 5 },
      { name: 'b.png', bytes: 1, modifiedMs: 5 },
    ])
    expect(blob.list).toHaveBeenLastCalledWith({ cursor: 'next' })
  })

  it('deletes in batches the API accepts', async () => {
    await getUploadStore().remove(Array.from({ length: 1001 }, (_, i) => `${i}.png`))
    expect(blob.del.mock.calls.map(([names]) => names.length)).toEqual([1000, 1])
  })
})
