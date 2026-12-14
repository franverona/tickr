// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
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

async function download(format: 'md' | 'html') {
  let blob: Blob | undefined
  URL.createObjectURL = vi.fn((b: Blob) => ((blob = b), 'blob:x'))
  URL.revokeObjectURL = vi.fn()
  let filename = ''
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    filename = this.download
  })
  await downloadTask(task, [{ id: 'wip', label: 'WIP', color: '' }], format)
  return { filename, text: await blob!.text() }
}

describe('downloadTask', () => {
  afterEach(() => vi.restoreAllMocks())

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
    expect(print).toHaveBeenCalled()
    expect(document.title).toBe(task.title)
    iframe.contentWindow!.dispatchEvent(new Event('afterprint'))
    expect(document.title).toBe('Tickr')
    expect(document.querySelector('iframe')).toBeNull()
  })
})
