// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import TaskMention from '../components/TaskMention'
import { formatDueDate } from '../lib/dates'
import type { Tag, Task } from '../lib/types'

const ID = '0b6f2c1e-3a4d-4e5f-8a9b-0c1d2e3f4a5b'

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: ID,
    title: 'Ship the release',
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

const tag: Tag = { id: 'bug', label: 'bug', color: 'bg-red-600 text-red-100 border-red-500' }

function renderMention(href: string, tasks: Task[]) {
  return render(
    <p>
      <TaskMention href={href} tasks={tasks} tags={[tag]}>
        Old title
      </TaskMention>
    </p>,
  )
}

describe('TaskMention', () => {
  afterEach(cleanup)

  it('renders a card with the title, state, tags and due date, linking to the task', () => {
    renderMention(`#${ID}`, [makeTask({ tags: ['bug'], dueDate: '2026-03-04' })])
    const card = screen.getByRole('link')
    expect(card).toHaveAttribute('href', `#${ID}`)
    expect(card).toHaveTextContent('Ship the release')
    expect(card).toHaveTextContent('active')
    expect(card).toHaveTextContent('bug')
    expect(card).toHaveTextContent(formatDueDate('2026-03-04'))
    expect(card).not.toHaveTextContent('Old title')
  })

  it.each([
    [{ completed: true }, 'done'],
    [{ completed: true, archived: true }, 'archived'],
    [{ archived: true, isDoc: true }, 'doc'],
  ])('labels %o as %s', (overrides, label) => {
    renderMention(`#${ID}`, [makeTask(overrides)])
    expect(screen.getByRole('link')).toHaveTextContent(label)
  })

  it('marks a mention of a missing task without a link', () => {
    renderMention(`#${ID}`, [])
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getByTitle('Missing task')).toHaveTextContent('Old title')
  })

  it('leaves heading anchors and external links as plain links', () => {
    renderMention('#some-heading', [makeTask()])
    expect(screen.getByRole('link')).toHaveTextContent('Old title')
    cleanup()
    renderMention('https://example.com', [makeTask()])
    expect(screen.getByRole('link')).toHaveAttribute('target', '_blank')
  })
})
