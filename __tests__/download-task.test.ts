// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { downloadTask, printTask } from '../lib/export'
import type { Task } from '../lib/types'

const task: Task = {
  id: '1',
  title: 'Fix <login>: bug',
  description: '![shot](/uploads/a.png)\n\n<script>alert(1)</script>\n\n- [ ] item',
  tags: ['wip'],
  completed: false,
  archived: false,
  isDoc: false,
  dueDate: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  completedAt: null,
  archivedAt: null,
  urls: [],
}

async function download(format: 'md' | 'html', description = task.description) {
  let blob: Blob | undefined
  URL.createObjectURL = vi.fn((b: Blob) => ((blob = b), 'blob:x'))
  URL.revokeObjectURL = vi.fn()
  let filename = ''
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    filename = this.download
  })
  await downloadTask({ ...task, description }, [{ id: 'wip', label: 'WIP', color: '' }], format)
  return { filename, text: await blob!.text() }
}

describe('downloadTask', () => {
  beforeEach(() => vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline'))))
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('downloads Markdown with absolute upload URLs', async () => {
    const { filename, text } = await download('md')
    expect(filename).toBe('Fix-login-bug.md')
    expect(text).toContain('## Fix <login>: bug')
    expect(text).toContain('Tags: WIP')
    expect(text).toContain(`](${window.location.origin}/uploads/a.png)`)
  })

  it('downloads sanitized HTML', async () => {
    const { filename, text } = await download('html')
    expect(filename).toBe('Fix-login-bug.html')
    expect(text).toContain('<title>Fix &lt;login&gt;: bug</title>')
    expect(text).toContain(`src="${window.location.origin}/uploads/a.png"`)
    expect(text).toContain('Fix &lt;login&gt;: bug</h2>')
    expect(text).toContain('type="checkbox"')
    expect(text).not.toContain('<script>')
  })

  it('embeds only uploaded images in HTML, and keeps the link of one that fails', async () => {
    const origin = window.location.origin
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/a.png')) {
        const res = new Response('png', { headers: { 'Content-Type': 'image/png' } })
        // jsdom's FileReader only takes jsdom's Blob
        res.blob = async () => new Blob(['png'], { type: 'image/png' })
        return res
      }
      if (url.endsWith('/expired.png')) {
        return new Response('login', { headers: { 'Content-Type': 'text/html' } })
      }
      return new Response(null, { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const { text } = await download(
      'html',
      [
        '![a](/uploads/a.png)',
        '![b](/uploads/expired.png)',
        '![c](/uploads/gone.png)',
        '![d](https://example.com/uploads/d.png)',
        '<video src="/uploads/e.mp4" controls></video>',
        '[f](/uploads/f.pdf)',
      ].join('\n\n'),
    )
    expect(text).toMatch(/^<!DOCTYPE html>/)
    expect(text).toContain(`src="data:image/png;base64,${btoa('png')}"`)
    expect(text).not.toContain('/uploads/a.png')
    expect(text).toContain(`src="${origin}/uploads/expired.png"`)
    expect(text).toContain(`src="${origin}/uploads/gone.png"`)
    expect(text).toContain('src="https://example.com/uploads/d.png"')
    expect(text).toContain(`src="${origin}/uploads/e.mp4"`)
    expect(text).toContain(`href="${origin}/uploads/f.pdf"`)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('prints through a hidden iframe and restores the page title', async () => {
    document.title = 'Tickr'
    const appendChild = vi.spyOn(document.body, 'appendChild')
    const print = vi.fn()
    appendChild.mockImplementation(function (this: HTMLElement, node) {
      const iframe = node as HTMLIFrameElement
      HTMLElement.prototype.appendChild.call(this, iframe)
      iframe.contentWindow!.print = print
      iframe.onload!(new Event('load'))
      return node
    })
    await printTask(task, [])
    const iframe = document.querySelector('iframe')!
    expect(iframe.srcdoc).toContain(`src="${window.location.origin}/uploads/a.png"`)
    expect(fetch).not.toHaveBeenCalled()
    expect(print).toHaveBeenCalled()
    expect(document.title).toBe(task.title)
    iframe.contentWindow!.dispatchEvent(new Event('afterprint'))
    expect(document.title).toBe('Tickr')
    expect(document.querySelector('iframe')).toBeNull()
  })
})
