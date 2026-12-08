import { describe, expect, it } from 'vitest'
import { exportToCSV, exportToJSON, relativizeUploads } from '../lib/export'
import { parseCSVContent } from '../lib/import'
import type { Tag, Task } from '../lib/types'

const TAGS: Tag[] = [
  { id: 'wip', label: 'WIP', color: 'bg-blue-600 text-blue-100 border-blue-500' },
  { id: 'blocked', label: 'Blocked', color: 'bg-red-600 text-red-100 border-red-500' },
]

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: '1',
    title: 'Task one',
    description: '',
    tags: [],
    completed: false,
    archived: false,
    isDoc: false,
    dueDate: null,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    completedAt: null,
    archivedAt: null,
    urls: [],
    ...overrides,
  }
}

describe('exportToJSON', () => {
  it('resolves tag IDs to labels with their color', () => {
    const task = makeTask({ tags: ['wip', 'blocked'] })
    const result = JSON.parse(exportToJSON([task], TAGS))
    expect(result[0].tags).toEqual([
      { label: 'WIP', color: 'bg-blue-600 text-blue-100 border-blue-500' },
      { label: 'Blocked', color: 'bg-red-600 text-red-100 border-red-500' },
    ])
  })

  it('falls back to the raw ID with an empty color for unknown tags', () => {
    const task = makeTask({ tags: ['unknown-tag'] })
    const result = JSON.parse(exportToJSON([task], TAGS))
    expect(result[0].tags).toEqual([{ label: 'unknown-tag', color: '' }])
  })

  it('includes task links', () => {
    const task = makeTask({ urls: [{ id: 'u1', url: 'https://example.com', label: 'Example' }] })
    const result = JSON.parse(exportToJSON([task], TAGS))
    expect(result[0].links).toEqual([{ url: 'https://example.com', label: 'Example' }])
  })

  it('includes all expected fields', () => {
    const task = makeTask()
    const result = JSON.parse(exportToJSON([task], TAGS))
    const keys = Object.keys(result[0])
    expect(keys).toEqual(
      expect.arrayContaining([
        'id',
        'title',
        'description',
        'tags',
        'completed',
        'archived',
        'isDoc',
        'dueDate',
        'createdAt',
        'updatedAt',
        'links',
      ]),
    )
  })
})

describe('exportToCSV', () => {
  it('guards formula cells and restores them on import', () => {
    const title = '=HYPERLINK("https://evil.test")'
    const description = "- [ ] item\n'quoted"
    const csv = exportToCSV([makeTask({ title, description })], TAGS)

    expect(csv.split('\n')[1].startsWith(`"'=HYPERLINK`)).toBe(true)
    expect(parseCSVContent(csv)[0]).toMatchObject({ title, description })
  })

  it('round-trips a value that really starts with a quote and =', () => {
    const csv = exportToCSV([makeTask({ title: "'=not a formula" })], TAGS)
    expect(parseCSVContent(csv)[0].title).toBe("'=not a formula")
  })

  it('produces a header row followed by data rows', () => {
    const lines = exportToCSV([makeTask()], TAGS).split('\n')
    expect(lines[0]).toBe(
      'Title,Tags,Status,Completed,Archived,Is Doc,Due Date,Description,Created At,Updated At,Completed At,Archived At,Links',
    )
    expect(lines).toHaveLength(2)
  })

  it('includes the due date when set', () => {
    const task = makeTask({ dueDate: '2024-02-15' })
    const rows = exportToCSV([task], TAGS).split('\n')
    expect(rows[1]).toContain('2024-02-15')
  })

  it('resolves tag IDs to "label::color" pairs joined with "; "', () => {
    const task = makeTask({ tags: ['wip', 'blocked'] })
    const rows = exportToCSV([task], TAGS).split('\n')
    expect(rows[1]).toContain(
      'WIP::bg-blue-600 text-blue-100 border-blue-500; Blocked::bg-red-600 text-red-100 border-red-500',
    )
  })

  it('encodes links as "label::url" pairs joined with "; "', () => {
    const task = makeTask({ urls: [{ id: 'u1', url: 'https://example.com', label: 'Example' }] })
    const rows = exportToCSV([task], TAGS).split('\n')
    expect(rows[1]).toContain('Example::https://example.com')
  })

  it('round-trips a doc through CSV', () => {
    const csv = exportToCSV([makeTask({ isDoc: true }), makeTask({ title: 'Task' })], TAGS)
    expect(parseCSVContent(csv).map((t) => t.isDoc)).toEqual([true, false])
  })

  it('marks active task as "Active"', () => {
    const rows = exportToCSV([makeTask()], TAGS).split('\n')
    expect(rows[1]).toContain('Active')
  })

  it('marks completed task as "Completed"', () => {
    const rows = exportToCSV([makeTask({ completed: true })], TAGS).split('\n')
    expect(rows[1]).toContain('Completed')
  })

  it('marks archived task as "Archived"', () => {
    const rows = exportToCSV([makeTask({ archived: true })], TAGS).split('\n')
    expect(rows[1]).toContain('Archived')
  })

  it('round-trips completed+archived and labels or URLs containing ; or ::', () => {
    const tags: Tag[] = [{ id: 'odd', label: 'a;b::c\\d', color: 'bg-x' }]
    const task = makeTask({
      completed: true,
      archived: true,
      tags: ['odd'],
      urls: [{ id: 'u1', url: 'https://example.com/?q=a;b&r=c::d', label: 'Spec: v2; draft' }],
    })
    const [item] = parseCSVContent(exportToCSV([task], tags))
    expect(item.completed).toBe(true)
    expect(item.archived).toBe(true)
    expect(item.tags).toEqual([{ label: 'a;b::c\\d', color: 'bg-x' }])
    expect(item.links).toEqual([
      { url: 'https://example.com/?q=a;b&r=c::d', label: 'Spec: v2; draft' },
    ])
  })

  it('quotes a field containing a comma', () => {
    const task = makeTask({ title: 'Buy milk, eggs' })
    const rows = exportToCSV([task], TAGS).split('\n')
    expect(rows[1]).toMatch(/^"Buy milk, eggs"/)
  })

  it('escapes double-quotes inside a quoted field', () => {
    const task = makeTask({ title: 'Say "hello"' })
    const rows = exportToCSV([task], TAGS).split('\n')
    expect(rows[1]).toMatch(/^"Say ""hello"""/)
  })

  it('quotes a field containing a newline', () => {
    const task = makeTask({ description: 'line one\nline two' })
    const csv = exportToCSV([task], TAGS)
    expect(csv).toContain('"line one\nline two"')
  })

  it('does not quote plain fields', () => {
    const task = makeTask({ title: 'Simple title' })
    const rows = exportToCSV([task], TAGS).split('\n')
    expect(rows[1]).toMatch(/^Simple title,/)
  })
})

describe('relativizeUploads', () => {
  it('rewrites local /uploads/ paths in Markdown, HTML and at line starts', () => {
    expect(
      relativizeUploads(
        '![a](/uploads/a.png)\n/uploads/b.pdf\n<img src="/uploads/c.png"> [d] /uploads/d.txt',
      ),
    ).toBe('![a](uploads/a.png)\nuploads/b.pdf\n<img src="uploads/c.png"> [d] uploads/d.txt')
  })

  it('ignores /uploads/. and /uploads/.. in prose', () => {
    const prose = 'files are in /uploads/. or /uploads/..'
    expect(relativizeUploads(prose)).toBe(prose)
  })

  it('leaves /uploads/ inside URLs on other hosts alone', () => {
    const external = '![x](https://gitlab.example.com/group/proj/uploads/abc123/x.png)'
    expect(relativizeUploads(external)).toBe(external)
  })
})
