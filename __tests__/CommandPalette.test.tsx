// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, fireEvent } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import CommandPalette from '../components/CommandPalette'
import type { Task } from '../lib/types'

function makeTask(overrides: Partial<Task>): Task {
  return {
    id: 't1',
    title: 'Task',
    description: '',
    tags: [],
    completed: false,
    archived: false,
    isDoc: false,
    dueDate: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    completedAt: null,
    archivedAt: null,
    urls: [],
    ...overrides,
  }
}

function renderPalette(overrides: Partial<Parameters<typeof CommandPalette>[0]> = {}) {
  const handlers = {
    onClose: vi.fn(),
    onNewTask: vi.fn(),
    onNewDoc: vi.fn(),
    onOpenSearch: vi.fn(),
    onOpenTags: vi.fn(),
    onExport: vi.fn(),
    onImport: vi.fn(),
    onOpenShortcuts: vi.fn(),
    onSelectTask: vi.fn(),
    onToggleSortByDue: vi.fn(),
    onCopyLast7Days: vi.fn(),
    onGoToTab: vi.fn(),
  }
  render(
    <CommandPalette
      tasks={[]}
      tagLabelById={new Map()}
      sortByDue={false}
      {...handlers}
      {...overrides}
    />,
  )
  return handlers
}

describe('CommandPalette', () => {
  afterEach(() => cleanup())

  it('runs the tab, sort and copy commands, then closes', () => {
    const h = renderPalette()
    fireEvent.click(screen.getByRole('button', { name: 'Go to Done' }))
    expect(h.onGoToTab).toHaveBeenCalledWith('done')
    fireEvent.click(screen.getByRole('button', { name: 'Sort Active by due date' }))
    expect(h.onToggleSortByDue).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Copy last 7 days' }))
    expect(h.onCopyLast7Days).toHaveBeenCalled()
    expect(h.onClose).toHaveBeenCalledTimes(3)
  })

  it('labels the sort command by the current sort, and filters by query', () => {
    renderPalette({ sortByDue: true })
    expect(screen.getByRole('button', { name: 'Sort Active manually' })).toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'archived' } })
    expect(screen.getByRole('button', { name: 'Go to Archived' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Go to Done' })).not.toBeInTheDocument()
  })

  it.each([
    ['link label', 'proj-123'],
    ['link URL', 'merge_requests/42'],
    ['description', 'rollback'],
    ['tag', 'backend'],
  ])('finds tasks and docs by %s', (_, query) => {
    const fields = {
      description: 'Has a Rollback plan',
      tags: ['tag-1'],
      urls: [
        { id: 'u1', label: 'PROJ-123', url: 'https://jira.example.com/browse/1' },
        { id: 'u2', label: 'MR', url: 'https://gitlab.example.com/a/b/-/merge_requests/42' },
      ],
    }
    const h = renderPalette({
      tagLabelById: new Map([['tag-1', 'backend']]),
      tasks: [
        makeTask({ id: 'hit', title: 'Fix login', ...fields }),
        makeTask({ id: 'doc', title: 'Runbook', isDoc: true, ...fields }),
        makeTask({ id: 'miss', title: 'Unrelated' }),
      ],
    })
    fireEvent.change(screen.getByRole('textbox'), { target: { value: query } })
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Fix login',
      'Runbook',
    ])
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
    expect(h.onSelectTask).toHaveBeenCalledWith('hit')
  })

  it('lists title matches before other matches, within the limit of 6', () => {
    renderPalette({
      tasks: [
        ...Array.from({ length: 6 }, (_, i) =>
          makeTask({ id: `d${i}`, title: `Other ${i}`, description: 'about login' }),
        ),
        makeTask({ id: 'title', title: 'Fix login' }),
      ],
    })
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'login' } })
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Fix login',
      'Other 0',
      'Other 1',
      'Other 2',
      'Other 3',
      'Other 4',
    ])
  })
})
