import type { JSZipObject } from 'jszip'
import { isLinkStatus, type LinkStatus } from './types'
import { uploadFile } from './upload-file'
import { UPLOAD_EXT_TO_MIME } from './upload-types'

export interface ImportedTag {
  label: string
  color: string
}

export interface ImportedLink {
  url: string
  label: string
  status?: LinkStatus
}

export interface ImportedTask {
  /** Id in the exported data, only used to re-link `#id` mentions on import */
  id?: string
  title: string
  description: string
  tags: ImportedTag[]
  completed: boolean
  archived: boolean
  // Missing in exports from before doc items
  isDoc?: boolean
  dueDate: string | null
  links: ImportedLink[]
  // Missing or unparseable timestamps fall back to the import time
  createdAt?: string
  updatedAt?: string
  completedAt?: string
  archivedAt?: string
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

// The shape alone lets `2025-13-45` through; a real date round-trips unchanged
function isDueDate(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) return false
  const d = new Date(`${value}T00:00:00Z`)
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value
}

// Normalized with toISOString: the Done/Archived tabs sort these as strings
function parseTimestamp(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString()
}

// Message is shown to the user as-is
export class ImportError extends Error {}

// Minimal RFC 4180 CSV parser
export function parseCSVRows(content: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  let i = 0

  while (i < content.length) {
    const ch = content[i]
    if (inQuotes) {
      if (ch === '"') {
        if (content[i + 1] === '"') {
          field += '"'
          i += 2
          continue
        }
        inQuotes = false
      } else {
        field += ch
      }
    } else {
      if (ch === '"') {
        inQuotes = true
      } else if (ch === ',') {
        row.push(field)
        field = ''
      } else if (ch === '\n') {
        row.push(field)
        rows.push(row)
        row = []
        field = ''
      } else if (ch !== '\r') {
        field += ch
      }
    }
    i++
  }

  if (field || row.length > 0) {
    row.push(field)
    if (row.some((c) => c.trim())) rows.push(row)
  }

  return rows
}

export function parseJSONContent(content: string): ImportedTask[] {
  const data = JSON.parse(content)
  if (!Array.isArray(data)) throw new ImportError('Expected a JSON array')

  return data
    .map((item: unknown, i: number): ImportedTask | null => {
      if (typeof item !== 'object' || item === null)
        throw new ImportError(`Item ${i} is not an object`)
      const t = item as Record<string, unknown>
      const title = typeof t.title === 'string' ? t.title.trim() : ''
      if (!title) return null

      return {
        ...(typeof t.id === 'string' && t.id ? { id: t.id } : {}),
        title,
        description: typeof t.description === 'string' ? t.description : '',
        tags: Array.isArray(t.tags)
          ? t.tags.map(parseTagEntry).filter((x): x is ImportedTag => x !== null)
          : [],
        completed: t.completed === true,
        archived: t.archived === true,
        isDoc: t.isDoc === true,
        dueDate: isDueDate(t.dueDate) ? t.dueDate : null,
        links: Array.isArray(t.links)
          ? t.links.map(parseLinkEntry).filter((x): x is ImportedLink => x !== null)
          : [],
        createdAt: parseTimestamp(t.createdAt),
        updatedAt: parseTimestamp(t.updatedAt),
        completedAt: parseTimestamp(t.completedAt),
        archivedAt: parseTimestamp(t.archivedAt),
      }
    })
    .filter((t): t is ImportedTask => t !== null)
}

// Accepts the legacy plain-string tag format and the current {label, color} object format
function parseTagEntry(entry: unknown): ImportedTag | null {
  if (typeof entry === 'string') {
    const label = entry.trim()
    return label ? { label, color: '' } : null
  }
  if (typeof entry === 'object' && entry !== null) {
    const e = entry as Record<string, unknown>
    const label = typeof e.label === 'string' ? e.label.trim() : ''
    if (!label) return null
    return { label, color: typeof e.color === 'string' ? e.color : '' }
  }
  return null
}

function parseLinkEntry(entry: unknown): ImportedLink | null {
  if (typeof entry !== 'object' || entry === null) return null
  const e = entry as Record<string, unknown>
  const url = typeof e.url === 'string' ? e.url.trim() : ''
  if (!url) return null
  const label = typeof e.label === 'string' ? e.label.trim() : ''
  return isLinkStatus(e.status) ? { url, label, status: e.status } : { url, label }
}

export function parseCSVContent(content: string): ImportedTask[] {
  const rows = parseCSVRows(content)
  if (rows.length < 2) return []

  const headers = rows[0].map((h) => h.toLowerCase().trim())
  const col = (name: string) => headers.indexOf(name)

  const titleIdx = col('title')
  if (titleIdx === -1) throw new ImportError('CSV is missing a "Title" column')

  const tagsIdx = col('tags')
  const statusIdx = col('status')
  const descIdx = col('description')
  const dueDateIdx = col('due date')
  const linksIdx = col('links')
  const cell = (row: string[], idx: number) => (idx !== -1 ? row[idx] : undefined)
  const createdIdx = col('created at')
  const updatedIdx = col('updated at')
  const completedAtIdx = col('completed at')
  const archivedAtIdx = col('archived at')
  // Older exports only have Status, which can't say "completed and archived"
  const completedIdx = col('completed')
  const archivedIdx = col('archived')
  const isDocIdx = col('is doc')

  return rows
    .slice(1)
    .map((row) => row.map((value) => value.replace(/^'(?=[=+\-@\t\r'])/, '')))
    .map((row): ImportedTask | null => {
      const title = row[titleIdx]?.trim() ?? ''
      if (!title) return null
      const status = statusIdx !== -1 ? (row[statusIdx] ?? '').toLowerCase() : 'active'
      const dueDate = dueDateIdx !== -1 ? (row[dueDateIdx] ?? '').trim() : ''

      return {
        title,
        description: descIdx !== -1 ? (row[descIdx] ?? '') : '',
        tags: tagsIdx !== -1 ? parseCSVList(row[tagsIdx]).map(parseCSVTagCell) : [],
        completed:
          completedIdx !== -1
            ? row[completedIdx]?.trim().toLowerCase() === 'true'
            : status === 'completed',
        archived:
          archivedIdx !== -1
            ? row[archivedIdx]?.trim().toLowerCase() === 'true'
            : status === 'archived',
        isDoc: cell(row, isDocIdx)?.trim().toLowerCase() === 'true',
        dueDate: isDueDate(dueDate) ? dueDate : null,
        links: linksIdx !== -1 ? parseCSVList(row[linksIdx]).map(parseCSVLinkCell) : [],
        createdAt: parseTimestamp(cell(row, createdIdx)),
        updatedAt: parseTimestamp(cell(row, updatedIdx)),
        completedAt: parseTimestamp(cell(row, completedAtIdx)),
        archivedAt: parseTimestamp(cell(row, archivedAtIdx)),
      }
    })
    .filter((t): t is ImportedTask => t !== null)
}

// Splits on `sep` wherever it isn't backslash-escaped (see exportToCSV);
// escapes are kept for unescapeCSV to remove afterwards
function splitUnescaped(s: string, sep: string): string[] {
  const parts: string[] = []
  let start = 0
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\') {
      i++
    } else if (s.startsWith(sep, i)) {
      parts.push(s.slice(start, i))
      start = i + sep.length
      i = start - 1
    }
  }
  parts.push(s.slice(start))
  return parts
}

const unescapeCSV = (s: string) => s.replace(/\\(.)/g, '$1')

function parseCSVList(cell: string | undefined): string[] {
  return cell
    ? splitUnescaped(cell, ';')
        .map((t) => t.trim())
        .filter(Boolean)
    : []
}

// Splits "label::value" on the first unescaped "::" (a URL may contain more)
function splitLabelValue(cell: string): [string, string] | null {
  const [label, ...rest] = splitUnescaped(cell, '::')
  return rest.length === 0 ? null : [unescapeCSV(label), unescapeCSV(rest.join('::'))]
}

// Cell format: "Label::color-classes" — legacy exports have no "::" and carry no color
function parseCSVTagCell(cell: string): ImportedTag {
  const parts = splitLabelValue(cell)
  return parts ? { label: parts[0], color: parts[1] } : { label: unescapeCSV(cell), color: '' }
}

// Cell format: "Label::url"
function parseCSVLinkCell(cell: string): ImportedLink {
  const parts = splitLabelValue(cell)
  return parts ? { url: parts[1], label: parts[0] } : { url: unescapeCSV(cell), label: '' }
}

export function parseTagsContent(content: string): ImportedTag[] {
  const data = JSON.parse(content)
  if (!Array.isArray(data)) throw new ImportError('Expected a JSON array')
  return data.map(parseTagEntry).filter((x): x is ImportedTag => x !== null)
}

// Well above a real backup, low enough to stop a crafted ZIP before it inflates
const MAX_ZIP_ATTACHMENTS = 5000
const MAX_ZIP_ATTACHMENT_BYTES = 5 * 1024 * 1024 * 1024
// /api/upload's cap: a bigger attachment would fail to upload anyway
const MAX_ZIP_ENTRY_BYTES = 100 * 1024 * 1024
// importTasks' 20 MB body limit (next.config.ts) bounds what's worth parsing
const MAX_ZIP_DATA_FILE_BYTES = 20 * 1024 * 1024

const ZIP_TOO_LARGE = 'ZIP has too many attachments, or they are too large'

// Vercel caps request bodies at 4.5 MB; elsewhere bodySizeLimit (next.config.ts) applies
function maxImportMB(): number {
  return process.env.ON_VERCEL ? 4.5 : 20
}

function dataTooLarge(): string {
  const message = `The task data in this backup is too large to import here: the limit is ${maxImportMB()} MB. Nothing was imported.`
  return process.env.ON_VERCEL
    ? `${message} Instead, run Tickr on your computer with this site's database and Blob settings, and import it there.`
    : message
}

function checkImportSize(tasks: ImportedTask[], tags: ImportedTag[]) {
  // Server Actions send undefined as "$undefined"
  const body = JSON.stringify([tasks, tags], (_, v) => (v === undefined ? '$undefined' : v))
  // Both limits count 1024-based MB, so 1000-based ones leave a 5% margin for the action's
  // encoding and the longer paths of re-uploaded attachments
  if (new TextEncoder().encode(body).length > maxImportMB() * 1000 * 1000) {
    throw new ImportError(dataTooLarge())
  }
}

// Counts real inflated bytes: a ZIP's declared size can lie. `budget` is shared
// across entries; a read can overshoot by one 16 KB input block's output.
interface ZipStream {
  on(event: 'data', cb: (chunk: Uint8Array) => void): ZipStream
  on(event: 'error', cb: (err: Error) => void): ZipStream
  on(event: 'end', cb: () => void): ZipStream
  pause(): ZipStream
  resume(): ZipStream
}

function readZipEntry(
  entry: JSZipObject,
  maxBytes: number,
  budget = { left: Infinity },
  tooLarge = ZIP_TOO_LARGE,
): Promise<Uint8Array<ArrayBuffer>> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = []
    let size = 0
    // shortcut: internalStream is JSZip's untyped stream API (async() is built on
    // it); upgrade if JSZip types it or adds a byte limit.
    const stream = (
      entry as unknown as { internalStream(type: 'uint8array'): ZipStream }
    ).internalStream('uint8array')
    stream
      .on('data', (chunk: Uint8Array) => {
        size += chunk.length
        budget.left -= chunk.length
        if (size > maxBytes || budget.left < 0) {
          stream.pause()
          reject(new ImportError(tooLarge))
          return
        }
        chunks.push(chunk)
      })
      .on('error', reject)
      .on('end', () => {
        const out = new Uint8Array(size)
        let offset = 0
        for (const c of chunks) {
          out.set(c, offset)
          offset += c.length
        }
        resolve(out)
      })
      .resume()
  })
}

async function readZipText(entry: JSZipObject): Promise<string> {
  const data = await readZipEntry(entry, MAX_ZIP_DATA_FILE_BYTES, undefined, dataTooLarge())
  return new TextDecoder().decode(data)
}

export async function processImportZip(
  file: File,
): Promise<{ tasks: ImportedTask[]; tags: ImportedTag[] }> {
  const JSZip = (await import('jszip')).default
  const zip = await JSZip.loadAsync(file)

  // Parsed before anything is uploaded, so a bad file leaves no orphans behind
  // Finder's Compress nests everything in one top-level folder
  const nested = zip.file(/^[^/]+\/tasks\.(json|csv)$/)[0]
  const root =
    zip.file('tasks.json') || zip.file('tasks.csv') || !nested
      ? zip
      : zip.folder(nested.name.split('/')[0])!
  const jsonFile = root.file('tasks.json')
  const csvFile = root.file('tasks.csv')
  if (!jsonFile && !csvFile) throw new ImportError('ZIP does not contain tasks.json or tasks.csv')

  let tasks: ImportedTask[]
  if (jsonFile) {
    tasks = parseJSONContent(await readZipText(jsonFile))
  } else {
    tasks = parseCSVContent(await readZipText(csvFile!))
  }

  // Absent from ZIPs made before tags.json existed
  const tagsFile = root.file('tags.json')
  const tags = tagsFile ? parseTagsContent(await readZipText(tagsFile)) : []
  checkImportSize(tasks, tags)

  // Upload attachments from uploads/ and build old-filename → new-url mapping
  const imageMapping = new Map<string, string>()
  const uploadsFolder = root.folder('uploads')
  if (uploadsFolder) {
    const entries: { name: string; type: string; entry: JSZipObject }[] = []
    uploadsFolder.forEach((relativePath, entry) => {
      const ext = relativePath.split('.').pop()?.toLowerCase() ?? ''
      const type = UPLOAD_EXT_TO_MIME[ext]
      if (!entry.dir && type) entries.push({ name: relativePath, type, entry })
    })
    // A quick reject before inflating; readZipEntry enforces the real sizes.
    // shortcut: _data is JSZip's private entry metadata, upgrade if it adds a public size.
    const declaredBytes = entries.reduce(
      (sum, { entry }) =>
        sum +
        ((entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ??
          0),
      0,
    )
    if (entries.length > MAX_ZIP_ATTACHMENTS || declaredBytes > MAX_ZIP_ATTACHMENT_BYTES) {
      throw new ImportError(ZIP_TOO_LARGE)
    }
    const budget = { left: MAX_ZIP_ATTACHMENT_BYTES }

    const failed: string[] = []
    // A few at a time: Vercel Blob limits requests per second
    const queue = [...entries]
    const worker = async () => {
      for (let next; (next = queue.shift());) {
        const { name, type, entry } = next
        const data = await readZipEntry(entry, MAX_ZIP_ENTRY_BYTES, budget)
        try {
          imageMapping.set(name, await uploadFile(new File([data], name, { type })))
        } catch {
          failed.push(name)
        }
      }
    }
    await Promise.all(Array.from({ length: 4 }, worker))
    // Checked before anything is imported: an override would otherwise replace
    // the data with tasks whose attachments are gone
    if (failed.length > 0) {
      throw new ImportError(
        `Couldn't upload ${failed.length} attachment${failed.length === 1 ? '' : 's'} (${failed.join(', ')}). Nothing was imported.`,
      )
    }
  }

  // Rewrite image paths: uploads/filename.ext → /uploads/new-uuid.ext
  if (imageMapping.size > 0) {
    tasks = tasks.map((task) => ({
      ...task,
      description: task.description.replace(/uploads\/([\w.-]+)/g, (_, filename) => {
        return imageMapping.get(filename) ?? `uploads/${filename}`
      }),
    }))
  }

  return { tasks, tags }
}
