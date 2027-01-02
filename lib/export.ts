import { createElement } from 'react'
import { localDateKey } from './dates'
import { sanitizeMarkdown } from './markdown-sanitize'
import { taskToMarkdown } from './standup'
import type { Tag, Task } from './types'

export function exportToJSON(tasks: Task[], tags: Tag[]): string {
  const tagMap = new Map(tags.map((t) => [t.id, t]))
  const data = tasks.map((task) => ({
    id: task.id,
    title: task.title,
    description: task.description,
    tags: task.tags.map((id) => {
      const tag = tagMap.get(id)
      return tag ? { label: tag.label, color: tag.color } : { label: id, color: '' }
    }),
    completed: task.completed,
    archived: task.archived,
    isDoc: task.isDoc,
    dueDate: task.dueDate,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    completedAt: task.completedAt,
    archivedAt: task.archivedAt,
    links: task.urls.map((u) => ({
      url: u.url,
      label: u.label,
      ...(u.status && { status: u.status }),
    })),
  }))
  return JSON.stringify(data, null, 2)
}

// Written next to the task file because tasks only carry the tags they use:
// without this a restore loses every unused tag, in either format.
export function exportTagsToJSON(tags: Tag[]): string {
  return JSON.stringify(
    tags.map(({ label, color }) => ({ label, color })),
    null,
    2,
  )
}

function csvCell(raw: string): string {
  // Spreadsheets run cells starting with these as formulas; parseCSVContent
  // removes the guard. A leading ' is guarded too, so that round trip is exact.
  const value = /^[=+\-@\t\r']/.test(raw) ? `'${raw}` : raw
  if (/[",\n\r]/.test(value)) return '"' + value.replace(/"/g, '""') + '"'
  return value
}

// List cells join entries with "; " and split each "label::value" on the
// first "::", so backslash-escape those delimiters inside labels and values
const escapeLabel = (s: string) => s.replace(/[\\;:]/g, '\\$&')
const escapeValue = (s: string) => s.replace(/[\\;]/g, '\\$&')

export function exportToCSV(tasks: Task[], tags: Tag[]): string {
  const tagMap = new Map(tags.map((t) => [t.id, t]))
  const headers = [
    'Title',
    'Tags',
    'Status',
    'Completed',
    'Archived',
    'Is Doc',
    'Due Date',
    'Description',
    'Created At',
    'Updated At',
    'Completed At',
    'Archived At',
    'Links',
  ]
  const rows = tasks.map((task) => {
    const status = task.archived ? 'Archived' : task.completed ? 'Completed' : 'Active'
    const tagCells = task.tags
      .map((id) => {
        const tag = tagMap.get(id)
        return tag ? `${escapeLabel(tag.label)}::${escapeValue(tag.color)}` : escapeLabel(id)
      })
      .join('; ')
    const linkCells = task.urls
      .map((u) => `${escapeLabel(u.label)}::${escapeValue(u.url)}`)
      .join('; ')
    return [
      task.title,
      tagCells,
      status,
      String(task.completed),
      String(task.archived),
      String(task.isDoc),
      task.dueDate ?? '',
      task.description,
      task.createdAt,
      task.updatedAt,
      task.completedAt ?? '',
      task.archivedAt ?? '',
      linkCells,
    ]
      .map(csvCell)
      .join(',')
  })
  return [headers.join(','), ...rows].join('\n')
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

// Only local paths: /uploads/ at the start of a line or after whitespace, (, a
// quote, [ or <. Leaves other hosts' URLs (e.g. GitLab's /proj/uploads/…) alone. The name starts
// with \w so `/uploads/.` or `/uploads/..` in prose isn't read as a directory.
const LOCAL_UPLOAD_RE = /(?<=^|[\s("'[<])\/uploads\/(\w[\w.-]*)/gm

/** Rewrites local /uploads/ paths to relative uploads/ so the ZIP is self-contained */
export function relativizeUploads(description: string): string {
  return description.replace(LOCAL_UPLOAD_RE, 'uploads/$1')
}

/** `/uploads/<file>` paths the task descriptions link to (what the ZIP bundles) */
export function referencedUploads(tasks: Task[]): string[] {
  const paths = new Set<string>()
  for (const task of tasks) {
    for (const [, filename] of task.description.matchAll(LOCAL_UPLOAD_RE)) {
      paths.add(`/uploads/${filename}`)
    }
  }
  return [...paths]
}

// Returns the attachments that couldn't be included
export async function exportToZip(
  tasks: Task[],
  tags: Tag[],
  format: 'json' | 'csv',
): Promise<string[]> {
  const JSZip = (await import('jszip')).default
  const zip = new JSZip()

  // Rewritten before serializing: in JSON a newline becomes a literal \n, which
  // would hide the start-of-line boundary from LOCAL_UPLOAD_RE
  const archived = tasks.map((t) => ({ ...t, description: relativizeUploads(t.description) }))
  const content = format === 'json' ? exportToJSON(archived, tags) : exportToCSV(archived, tags)
  zip.file(`tasks.${format}`, content)
  zip.file('tags.json', exportTagsToJSON(tags))

  const skipped: string[] = []
  const imagePaths = referencedUploads(tasks)
  if (imagePaths.length > 0) {
    const uploadsFolder = zip.folder('uploads')!
    // A few at a time: uploads can be 100 MB videos, and thousands of parallel
    // fetches stall the tab and the server
    const queue = [...imagePaths]
    const worker = async () => {
      for (let imagePath; (imagePath = queue.shift());) {
        const name = imagePath.split('/').pop()!
        try {
          const res = await fetch(imagePath)
          if (!res.ok) throw new Error(`Fetch failed with status ${res.status}`)
          uploadsFolder.file(name, await res.arrayBuffer())
        } catch {
          skipped.push(name)
        }
      }
    }
    await Promise.all(Array.from({ length: 4 }, worker))
  }

  const blob = await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  })

  downloadBlob(blob, `tickr-tasks-${localDateKey()}.zip`)
  return skipped
}

function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!,
  )
}

const HTML_STYLE = `body{font:16px/1.6 system-ui,sans-serif;max-width:50rem;margin:2rem auto;padding:0 1rem;color:#1f2328}
img,video{max-width:100%}pre,code{background:#f6f8fa;border-radius:4px}pre{padding:1rem;overflow:auto}
@media print{body{margin:0;max-width:none}pre{white-space:pre-wrap}img{break-inside:avoid}}
table{border-collapse:collapse}td,th{border:1px solid #d0d7de;padding:4px 8px}.anchor,.copied{display:none}`

// Absolute, so links still open the app from a downloaded file. With the login on, images don't
// load that way: the browser only sends the session cookie when a link is followed.
function absoluteUploads(task: Task): Task {
  const origin = window.location.origin
  return { ...task, description: task.description.replace(LOCAL_UPLOAD_RE, `${origin}/uploads/$1`) }
}

/** One task or doc as a standalone HTML page, rendered like the in-app preview */
async function taskToHtml(task: Task, tags: Tag[]): Promise<string> {
  // Loaded only when needed
  const [{ renderToStaticMarkup }, { default: MarkdownPreview }, { remarkOutlineList }] =
    await Promise.all([
      import('react-dom/server'),
      import('@uiw/react-markdown-preview'),
      import('../components/MdEditor'),
    ])
  // The preview parses raw HTML, so a title like "Fix <input>" would vanish
  const source = taskToMarkdown({ ...task, title: task.title.replace(/</g, '&lt;') }, tags)
  const body = renderToStaticMarkup(
    createElement(MarkdownPreview, {
      source,
      skipHtml: false,
      remarkPlugins: [remarkOutlineList],
      rehypePlugins: [sanitizeMarkdown],
    }),
  )
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${escapeHtml(task.title)}</title><style>${HTML_STYLE}</style></head>
<body>${body}</body></html>`
}

/** Embeds uploaded images as data URLs. One that can't be fetched keeps its link. */
async function embedUploadedImages(html: string): Promise<string> {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  // React adds one per image, which would still request it from the app
  doc.querySelectorAll('link[rel=preload]').forEach((link) => link.remove())
  const images = [...doc.querySelectorAll('img')].filter((img) =>
    img.src.startsWith(`${window.location.origin}/uploads/`),
  )
  await Promise.all(
    images.map(async (img) => {
      try {
        const res = await fetch(img.src)
        // An expired session answers with the login page
        if (!res.ok || !res.headers.get('content-type')?.startsWith('image/')) return
        const blob = await res.blob()
        img.src = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(reader.result as string)
          reader.onerror = () => reject(reader.error)
          reader.readAsDataURL(blob)
        })
      } catch {}
    }),
  )
  return `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`
}

/** Downloads one task or doc as a standalone .md or .html file */
export async function downloadTask(task: Task, tags: Tag[], format: 'md' | 'html'): Promise<void> {
  const exported = absoluteUploads(task)
  const filename = `${task.title.replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '') || 'task'}.${format}`
  const content =
    format === 'md'
      ? taskToMarkdown(exported, tags)
      : await embedUploadedImages(await taskToHtml(exported, tags))
  downloadBlob(
    new Blob([content], { type: format === 'md' ? 'text/markdown' : 'text/html' }),
    filename,
  )
}

/** Opens the print dialog (and so Save as PDF) for one task or doc, images included */
export async function printTask(task: Task, tags: Tag[]): Promise<void> {
  const html = await taskToHtml(absoluteUploads(task), tags)
  const iframe = document.createElement('iframe')
  iframe.style.cssText = 'position:fixed;width:0;height:0;border:0'
  iframe.srcdoc = html
  // The load event waits for the images, so they're in the PDF
  await new Promise<void>((resolve) => {
    iframe.onload = () => resolve()
    document.body.appendChild(iframe)
  })
  // Browsers name the PDF after the top page's title, not the iframe's
  const title = document.title
  document.title = task.title
  const win = iframe.contentWindow!
  win.addEventListener('afterprint', () => {
    document.title = title
    iframe.remove()
  })
  win.focus()
  win.print()
}
