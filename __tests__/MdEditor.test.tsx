// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeImageHandlers, replaceImageWidth } from '../components/MdEditor'

describe('makeImageHandlers', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('removes the placeholder and reports a failed upload', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ error: 'File too large' }, { status: 413 })),
    )
    let value = ''
    const setValue = (next: string | ((v: string) => string)) => {
      value = typeof next === 'function' ? next(value) : next
    }
    const onError = vi.fn()
    const { onDrop } = makeImageHandlers(setValue as never, onError)

    onDrop({
      dataTransfer: { files: [new File(['x'], 'big.png', { type: 'image/png' })] },
      currentTarget: document.createElement('textarea'),
      preventDefault: () => {},
    } as never)

    await vi.waitFor(() =>
      expect(onError).toHaveBeenCalledWith("Couldn't upload big.png: File too large"),
    )
    expect(value).toBe('')
  })

  it('reports the status when the error response is not JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('Payload Too Large', { status: 413 })),
    )
    const onError = vi.fn()
    const { onDrop } = makeImageHandlers((() => {}) as never, onError)

    onDrop({
      dataTransfer: { files: [new File(['x'], 'big.png', { type: 'image/png' })] },
      currentTarget: document.createElement('textarea'),
      preventDefault: () => {},
    } as never)

    await vi.waitFor(() =>
      expect(onError).toHaveBeenCalledWith("Couldn't upload big.png: Upload failed (HTTP 413)"),
    )
  })

  it('keeps a link for every dropped file', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        if (typeof init.body === 'string') return Response.json({})
        const file = (init.body as FormData).get('file') as File
        return Response.json({ url: `/uploads/${file.name}` })
      }),
    )
    let value = ''
    const setValue = (next: string | ((v: string) => string)) => {
      value = typeof next === 'function' ? next(value) : next
    }
    const onError = vi.fn()
    const { onDrop } = makeImageHandlers(setValue as never, onError)

    // The textarea's DOM value stays '' throughout, as it does before React re-renders
    onDrop({
      dataTransfer: {
        files: [
          new File(['a'], 'a.png', { type: 'image/png' }),
          new File(['b'], 'b$&.pdf', { type: 'application/pdf' }),
          new File(['c'], 'c.mp4', { type: 'video/mp4' }),
        ],
      },
      currentTarget: document.createElement('textarea'),
      preventDefault: () => {},
    } as never)

    await vi.waitFor(() =>
      expect(value).toBe(
        '![a.png](/uploads/a.png)[b$&.pdf](/uploads/b$&.pdf)<video src="/uploads/c.mp4" controls></video>',
      ),
    )
    expect(onError).not.toHaveBeenCalled()
  })
})

describe('replaceImageWidth', () => {
  it('sets and updates the width of a video', () => {
    const md = '<video src="/uploads/c.mp4" controls></video>'
    const once = replaceImageWidth(md, '/uploads/c.mp4', 320)
    expect(once).toBe('<video src="/uploads/c.mp4" controls width="320"></video>')
    expect(replaceImageWidth(once, '/uploads/c.mp4', 200)).toBe(
      '<video src="/uploads/c.mp4" controls width="200"></video>',
    )
  })

  it('keeps self-closing tags and other *-width attributes intact', () => {
    expect(replaceImageWidth('<img src="/uploads/a.png" />', '/uploads/a.png', 320)).toBe(
      '<img src="/uploads/a.png" width="320" />',
    )
    expect(
      replaceImageWidth(
        '<img data-width="9" src="/uploads/a.png" width=100/>',
        '/uploads/a.png',
        50,
      ),
    ).toBe('<img data-width="9" src="/uploads/a.png" width="50"/>')
  })

  it('turns Markdown image syntax into a sized img tag', () => {
    expect(replaceImageWidth('![a](/uploads/a.png "t")', '/uploads/a.png', 240)).toBe(
      '<img src="/uploads/a.png" alt="a" width="240">',
    )
  })
})
