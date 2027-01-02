// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, fireEvent, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import TaskDetail from '../components/TaskDetail'
import type { Tag, Task } from '../lib/types'
import { formatTimestamp } from '../lib/dates'
import { EMOJI_LIST } from '../lib/emojis'

const { updateTask, deleteTask, addTaskUrl, deleteTaskUrl, updateTaskUrl, setTaskUrlStatus } =
  vi.hoisted(() => ({
    updateTask: vi.fn(),
    deleteTask: vi.fn(),
    addTaskUrl: vi.fn(),
    deleteTaskUrl: vi.fn(),
    updateTaskUrl: vi.fn(),
    setTaskUrlStatus: vi.fn(),
  }))
vi.mock('@/app/actions', () => ({
  updateTask,
  deleteTask,
  addTaskUrl,
  deleteTaskUrl,
  updateTaskUrl,
  setTaskUrlStatus,
}))

// MDPreview renders checklist lines through TaskDetail's real `input` renderer,
// so checkbox clicks exercise the app's toggle wiring
const CHECKLIST_LINE_RE = /^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\](.*)$/gm

vi.mock('@/components/MdEditor', () => ({
  // textareaProps is forwarded so the autocomplete tests exercise the real handlers
  MDEditor: ({
    value,
    onChange,
    textareaProps,
  }: {
    value: string
    onChange: (v: string) => void
    textareaProps?: React.TextareaHTMLAttributes<HTMLTextAreaElement>
  }) => (
    <textarea
      data-testid="md-editor"
      {...textareaProps}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
  MDPreview: ({
    source,
    components,
    remarkPlugins,
  }: {
    source: string
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    components?: { input?: (props: any) => React.ReactNode }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    remarkPlugins?: any[]
  }) => {
    const items: { mark: string; text: string; line: number }[] = []
    let match: RegExpExecArray | null
    CHECKLIST_LINE_RE.lastIndex = 0
    while ((match = CHECKLIST_LINE_RE.exec(source))) {
      const line = source.slice(0, match.index).split('\n').length
      items.push({ mark: match[2], text: match[3], line })
    }
    // Stands in for the parsed tree, so remark plugins see the same items
    const tree = {
      type: 'root',
      children: items.map((item) => ({
        type: 'listItem',
        checked: item.mark !== ' ',
        position: { start: { line: item.line } },
      })),
    }
    remarkPlugins?.forEach((plugin) => plugin()?.(tree))
    const InputComponent = components?.input
    return (
      <div data-testid="md-preview">
        {items.map((item, i) => (
          <label key={i}>
            {InputComponent ? (
              InputComponent({ type: 'checkbox', checked: item.mark !== ' ', node: {} })
            ) : (
              <input type="checkbox" checked={item.mark !== ' '} readOnly />
            )}
            {item.text}
          </label>
        ))}
      </div>
    )
  },
  MarkdownLink: (props: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props} />,
  makeImageHandlers: () => ({ onDrop: vi.fn(), onPaste: vi.fn() }),
  replaceImageWidth: (markdown: string) => markdown,
  remarkOutlineList: () => (tree: unknown) => tree,
}))

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 'task-1',
    title: 'Fix the flaky test',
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

function makeTag(overrides: Partial<Tag> = {}): Tag {
  return {
    id: 'tag-1',
    label: 'bug',
    color: 'bg-red-600 text-red-100 border-red-500',
    ...overrides,
  }
}

function renderTaskDetail(
  task: Task,
  tags: Tag[] = [],
  overrides: Partial<Parameters<typeof TaskDetail>[0]> = {},
) {
  const props = {
    task,
    tags,
    allTasks: [],
    onUpdate: vi.fn(),
    onDelete: vi.fn(),
    onClose: vi.fn(),
    onTagCreated: vi.fn(),
    onSelectTask: vi.fn(),
    onError: vi.fn(),
    wasDeleted: vi.fn(() => false),
    isSidebarCollapsed: false,
    onToggleSidebar: vi.fn(),
    ...overrides,
  }
  const result = render(<TaskDetail {...props} />)
  return { ...result, props }
}

describe('TaskDetail', () => {
  afterEach(() => {
    cleanup()
    updateTask.mockReset()
    deleteTask.mockReset()
    addTaskUrl.mockReset()
    deleteTaskUrl.mockReset()
    updateTaskUrl.mockReset()
    setTaskUrlStatus.mockReset()
  })

  it('shows when a completed task was created and completed', () => {
    const task = makeTask({
      createdAt: '2026-01-01T12:00:00.000Z',
      completed: true,
      completedAt: '2026-01-04T12:00:00.000Z',
    })
    renderTaskDetail(task)
    const events = screen.getAllByRole('listitem').map((li) => li.textContent)
    expect(events).toContain(`Created${formatTimestamp(task.createdAt)}`)
    expect(events).toContain(`Completed${formatTimestamp(task.completedAt!)}`)
    expect(screen.queryByText(/^Archived/)).not.toBeInTheDocument()
  })

  it('has an accessible name for the icon-only panel close button', () => {
    renderTaskDetail(makeTask())
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument()
  })

  it('edits and saves the title', async () => {
    const task = makeTask()
    const updated = makeTask({ title: 'Fix it for real' })
    updateTask.mockResolvedValueOnce(updated)
    const { props } = renderTaskDetail(task)

    fireEvent.click(screen.getByText('Fix the flaky test'))
    const input = screen.getByDisplayValue('Fix the flaky test')
    fireEvent.change(input, { target: { value: 'Fix it for real' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await vi.waitFor(() => expect(props.onUpdate).toHaveBeenCalledWith(updated))
    expect(updateTask).toHaveBeenCalledWith('task-1', { title: 'Fix it for real' })
  })

  it('toggles a tag via the embedded TagSelector', async () => {
    const tag = makeTag()
    const task = makeTask()
    const updated = makeTask({ tags: [tag.id] })
    updateTask.mockResolvedValueOnce(updated)
    const { props } = renderTaskDetail(task, [tag])

    fireEvent.click(screen.getByRole('button', { name: '+ Add tag' }))
    fireEvent.click(screen.getByRole('button', { name: 'bug' }))

    await vi.waitFor(() => expect(props.onUpdate).toHaveBeenCalledWith(updated))
    expect(updateTask).toHaveBeenCalledWith('task-1', { tags: ['tag-1'] })
  })

  it('changes the due date', async () => {
    const task = makeTask()
    const updated = makeTask({ dueDate: '2026-02-01' })
    updateTask.mockResolvedValueOnce(updated)
    const { props, container } = renderTaskDetail(task)

    const dateInput = container.querySelector('input[type="date"]')!
    fireEvent.change(dateInput, { target: { value: '2026-02-01' } })
    fireEvent.blur(dateInput)

    await vi.waitFor(() => expect(props.onUpdate).toHaveBeenCalledWith(updated))
    expect(updateTask).toHaveBeenCalledWith('task-1', { dueDate: '2026-02-01' })
  })

  it('saves only the final date while typing, and never a half-cleared one', async () => {
    vi.useFakeTimers()
    try {
      updateTask.mockResolvedValue(makeTask({ dueDate: '2026-03-04' }))
      const { container } = renderTaskDetail(makeTask({ dueDate: '2026-02-01' }))
      const dateInput = container.querySelector('input[type="date"]')!

      fireEvent.change(dateInput, { target: { value: '' } })
      for (const year of ['0002', '0020', '0202', '2026']) {
        fireEvent.change(dateInput, { target: { value: `${year}-03-04` } })
      }
      await vi.advanceTimersByTimeAsync(1000)

      expect(updateTask).toHaveBeenCalledTimes(1)
      expect(updateTask).toHaveBeenCalledWith('task-1', { dueDate: '2026-03-04' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('restores the saved date when a cleared field loses focus', () => {
    const { container } = renderTaskDetail(makeTask({ dueDate: '2026-02-01' }))
    const dateInput = container.querySelector<HTMLInputElement>('input[type="date"]')!

    fireEvent.change(dateInput, { target: { value: '' } })
    fireEvent.blur(dateInput)

    expect(dateInput.value).toBe('2026-02-01')
    expect(updateTask).not.toHaveBeenCalled()
  })

  it('clears the due date', async () => {
    const task = makeTask({ dueDate: '2026-02-01' })
    const updated = makeTask({ dueDate: null })
    updateTask.mockResolvedValueOnce(updated)
    const { props } = renderTaskDetail(task)

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))

    await vi.waitFor(() => expect(props.onUpdate).toHaveBeenCalledWith(updated))
    expect(updateTask).toHaveBeenCalledWith('task-1', { dueDate: null })
  })

  it('marks the task complete', async () => {
    const task = makeTask()
    const updated = makeTask({ completed: true })
    updateTask.mockResolvedValueOnce(updated)
    const { props } = renderTaskDetail(task)

    fireEvent.click(screen.getByRole('button', { name: 'Done' }))

    await vi.waitFor(() => expect(props.onUpdate).toHaveBeenCalledWith(updated))
    expect(updateTask).toHaveBeenCalledWith('task-1', { completed: true })
  })

  it('archives the task', async () => {
    const task = makeTask()
    const updated = makeTask({ archived: true })
    updateTask.mockResolvedValueOnce(updated)
    const { props } = renderTaskDetail(task)

    fireEvent.click(screen.getByRole('button', { name: 'Archive' }))

    await vi.waitFor(() => expect(props.onUpdate).toHaveBeenCalledWith(updated))
    expect(updateTask).toHaveBeenCalledWith('task-1', { archived: true })
  })

  it('asks for confirmation in a modal before deleting', async () => {
    const task = makeTask()
    deleteTask.mockResolvedValueOnce(undefined)
    const { props } = renderTaskDetail(task)

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    const dialog = screen.getByRole('dialog', { name: 'Delete task?' })
    expect(deleteTask).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))

    await vi.waitFor(() => expect(props.onDelete).toHaveBeenCalledWith('task-1'))
    expect(deleteTask).toHaveBeenCalledWith('task-1')
  })

  it("doesn't save an unsaved description after the task is deleted", async () => {
    deleteTask.mockResolvedValueOnce(undefined)
    // A failed Save still leaves the editor, with the edit unsaved
    updateTask.mockRejectedValueOnce(new Error('offline'))
    const { props, unmount } = renderTaskDetail(makeTask({ description: 'Notes' }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit description' }))
    fireEvent.change(screen.getByTestId('md-editor'), { target: { value: 'Notes, edited' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await vi.waitFor(() => expect(screen.queryByTestId('md-editor')).not.toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }))
    await vi.waitFor(() => expect(props.onDelete).toHaveBeenCalledWith('task-1'))
    unmount()

    expect(updateTask).toHaveBeenCalledTimes(1)
  })

  it('hides the task actions and Close while editing the description', () => {
    renderTaskDetail(makeTask())
    fireEvent.click(screen.getByRole('button', { name: 'Edit description' }))

    for (const name of ['Done', 'Archive', 'Delete', 'Close']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
    }
  })

  it.each(['Copy link', 'Copy Slack review message'])(
    'reports a failed copy from "%s" when the clipboard is unavailable',
    async (title) => {
      // As on plain HTTP, where navigator.clipboard is undefined
      vi.stubGlobal('navigator', { ...navigator, clipboard: undefined })
      const url = { id: 'u1', url: 'https://github.com/o/r/pull/1', label: 'PR' }
      const { props } = renderTaskDetail(makeTask({ urls: [url] }))

      fireEvent.click(screen.getByTitle(title))

      await vi.waitFor(() => expect(props.onError).toHaveBeenCalledWith('Failed to copy'))
      expect(screen.getByTitle(title)).toBeInTheDocument()
      vi.unstubAllGlobals()
    },
  )

  it.each([
    ['https://example.com/a', 'https://example.com/a'],
    ['mailto:a@example.com', 'mailto:a@example.com'],
    ['vscode://file/etc/passwd', null],
    ['javascript:alert(1)', null],
    ['not a url', null],
  ])('renders link %s with href %s', (url, href) => {
    renderTaskDetail(makeTask({ urls: [{ id: 'u1', url, label: 'The link' }] }))
    const link = screen.getByText('The link')
    expect(link.getAttribute('href')).toBe(href)
  })

  it('cancels the delete confirmation without calling deleteTask', () => {
    const task = makeTask()
    renderTaskDetail(task)

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(deleteTask).not.toHaveBeenCalled()
  })

  it('closes the delete confirmation on Escape without closing the panel', () => {
    const onWindowKeyDown = vi.fn()
    window.addEventListener('keydown', onWindowKeyDown)
    renderTaskDetail(makeTask())

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(onWindowKeyDown).not.toHaveBeenCalled()
    expect(deleteTask).not.toHaveBeenCalled()
    window.removeEventListener('keydown', onWindowKeyDown)
  })

  it('auto-saves the description after the debounce elapses', async () => {
    vi.useFakeTimers()
    const task = makeTask()
    const updated = makeTask({ description: 'New notes' })
    updateTask.mockResolvedValueOnce(updated)
    const { props } = renderTaskDetail(task)

    fireEvent.click(screen.getByRole('button', { name: 'Edit description' }))
    const editor = screen.getByTestId('md-editor')
    fireEvent.change(editor, { target: { value: 'New notes' } })

    await vi.advanceTimersByTimeAsync(1500)

    expect(updateTask).toHaveBeenCalledWith('task-1', { description: 'New notes' })
    expect(props.onUpdate).toHaveBeenCalledWith(updated)
    vi.useRealTimers()
  })

  it('does not auto-save while an upload placeholder is in the description', async () => {
    vi.useFakeTimers()
    updateTask.mockResolvedValue(makeTask())
    renderTaskDetail(makeTask({ description: 'Notes' }))

    fireEvent.click(screen.getByRole('button', { name: 'Edit description' }))
    fireEvent.change(screen.getByTestId('md-editor'), {
      target: { value: 'Notes `Uploading a.png…`' },
    })
    await vi.advanceTimersByTimeAsync(1500)

    expect(updateTask).not.toHaveBeenCalled()
    vi.useRealTimers()
  })

  it('reports a failed description auto-save', async () => {
    vi.useFakeTimers()
    // The draft stays unsaved, so unmounting in cleanup flushes it once more
    updateTask
      .mockRejectedValueOnce(new Error('Body exceeded 1mb limit'))
      .mockResolvedValue(makeTask())
    const { props } = renderTaskDetail(makeTask())

    fireEvent.click(screen.getByRole('button', { name: 'Edit description' }))
    fireEvent.change(screen.getByTestId('md-editor'), { target: { value: 'Huge notes' } })

    await vi.advanceTimersByTimeAsync(1500)

    expect(props.onError).toHaveBeenCalledWith('Failed to save description')
    vi.useRealTimers()
  })

  it('warns before unload only while the description has unsaved changes', async () => {
    vi.useFakeTimers()
    updateTask.mockResolvedValue(makeTask({ description: 'Unsaved' }))
    renderTaskDetail(makeTask())
    const unload = () => {
      const event = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }

    fireEvent.click(screen.getByRole('button', { name: 'Edit description' }))
    expect(unload()).toBe(false)

    fireEvent.change(screen.getByTestId('md-editor'), { target: { value: 'Unsaved' } })
    expect(unload()).toBe(true)

    await vi.advanceTimersByTimeAsync(1500)
    expect(unload()).toBe(false)
    vi.useRealTimers()
  })

  it('flushes a pending debounced save when unmounted before the debounce elapses', async () => {
    const task = makeTask()
    const updated = makeTask({ description: 'Switched away mid-edit' })
    updateTask.mockResolvedValueOnce(updated)
    const { props, unmount } = renderTaskDetail(task)

    fireEvent.click(screen.getByRole('button', { name: 'Edit description' }))
    const editor = screen.getByTestId('md-editor')
    fireEvent.change(editor, { target: { value: 'Switched away mid-edit' } })

    // Switching tasks within the debounce window remounts TaskDetail
    unmount()

    await vi.waitFor(() =>
      expect(updateTask).toHaveBeenCalledWith('task-1', { description: 'Switched away mid-edit' }),
    )
    expect(props.onUpdate).toHaveBeenCalledWith(updated)
  })

  it('skips the unmount flush when the task was deleted from outside the panel', async () => {
    const { unmount } = renderTaskDetail(makeTask(), [], { wasDeleted: () => true })

    fireEvent.click(screen.getByRole('button', { name: 'Edit description' }))
    fireEvent.change(screen.getByTestId('md-editor'), { target: { value: 'Unsaved' } })
    unmount()

    await new Promise((r) => setTimeout(r, 0))
    expect(updateTask).not.toHaveBeenCalled()
  })

  it('flushes through the latest onUpdate, not the one from mount', async () => {
    const task = makeTask()
    updateTask.mockResolvedValueOnce(makeTask({ description: 'Later' }))
    const { props, rerender, unmount } = renderTaskDetail(task)
    const latest = vi.fn()
    rerender(<TaskDetail {...props} onUpdate={latest} />)

    fireEvent.click(screen.getByRole('button', { name: 'Edit description' }))
    fireEvent.change(screen.getByTestId('md-editor'), { target: { value: 'Later' } })
    unmount()

    await vi.waitFor(() => expect(latest).toHaveBeenCalled())
    expect(props.onUpdate).not.toHaveBeenCalled()
  })

  it('ticks a checkbox on the refreshed description, not the one from mount', async () => {
    const { props, rerender } = renderTaskDetail(makeTask({ description: '- [ ] One' }))
    const fresh = makeTask({ description: 'From phone\n- [ ] One' })
    rerender(<TaskDetail {...props} task={fresh} />)

    updateTask.mockResolvedValueOnce(fresh)
    fireEvent.click(screen.getByRole('checkbox'))
    expect(updateTask).toHaveBeenCalledWith('task-1', {
      description: 'From phone\n- [x] One',
    })
  })

  it('keeps an unsaved draft on refresh, and takes the refresh in once the draft is undone', () => {
    const { props, rerender } = renderTaskDetail(makeTask({ description: 'Old' }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit description' }))
    const editor = screen.getByTestId('md-editor')
    fireEvent.change(editor, { target: { value: 'Old, edited' } })

    rerender(<TaskDetail {...props} task={makeTask({ description: 'From phone' })} />)
    expect(editor).toHaveValue('Old, edited')

    fireEvent.change(editor, { target: { value: 'Old' } })
    expect(editor).toHaveValue('From phone')
  })

  it('edits the refreshed title, not the one from mount', () => {
    const { props, rerender } = renderTaskDetail(makeTask({ title: 'Old title' }))
    rerender(<TaskDetail {...props} task={makeTask({ title: 'New title' })} />)

    fireEvent.click(screen.getByRole('heading', { name: 'New title' }))
    fireEvent.blur(screen.getByDisplayValue('New title'))
    expect(updateTask).not.toHaveBeenCalled()
  })

  it('saves the description immediately when Save is clicked', async () => {
    const task = makeTask()
    const updated = makeTask({ description: 'Finished notes' })
    updateTask.mockResolvedValueOnce(updated)
    const { props } = renderTaskDetail(task)

    fireEvent.click(screen.getByRole('button', { name: 'Edit description' }))
    const editor = screen.getByTestId('md-editor')
    fireEvent.change(editor, { target: { value: 'Finished notes' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await vi.waitFor(() => expect(props.onUpdate).toHaveBeenCalledWith(updated))
    expect(updateTask).toHaveBeenCalledWith('task-1', { description: 'Finished notes' })
    expect(screen.queryByTestId('md-editor')).not.toBeInTheDocument()
  })

  it('adds a link', async () => {
    const task = makeTask()
    const updated = makeTask({ urls: [{ id: 'url-1', url: 'not-a-real-url', label: 'notes' }] })
    addTaskUrl.mockResolvedValueOnce(updated)
    const { props } = renderTaskDetail(task)

    fireEvent.click(screen.getByRole('button', { name: '+ Add' }))
    fireEvent.change(screen.getByPlaceholderText('URL'), { target: { value: 'not-a-real-url' } })
    fireEvent.change(screen.getByPlaceholderText('Label (optional)'), {
      target: { value: 'notes' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    await vi.waitFor(() => expect(props.onUpdate).toHaveBeenCalledWith(updated))
    expect(addTaskUrl).toHaveBeenCalledWith('task-1', { url: 'not-a-real-url', label: 'notes' })
  })

  it('edits an existing link', async () => {
    const task = makeTask({
      urls: [{ id: 'url-1', url: 'https://example.com', label: 'Example' }],
    })
    const updated = makeTask({
      urls: [{ id: 'url-1', url: 'https://example.com/updated', label: 'Example' }],
    })
    updateTaskUrl.mockResolvedValueOnce(updated)
    const { props } = renderTaskDetail(task)

    fireEvent.click(screen.getByRole('button', { name: 'Edit link' }))
    const urlInput = screen.getByDisplayValue('https://example.com')
    fireEvent.change(urlInput, { target: { value: 'https://example.com/updated' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await vi.waitFor(() => expect(props.onUpdate).toHaveBeenCalledWith(updated))
    expect(updateTaskUrl).toHaveBeenCalledWith('task-1', 'url-1', {
      url: 'https://example.com/updated',
      label: 'Example',
    })
  })

  it('cycles an MR link status: in review → merged → closed → in review', async () => {
    const mr = { id: 'url-1', url: 'https://gitlab.com/g/p/-/merge_requests/7', label: 'MR' }
    const steps = [
      [undefined, 'merged'],
      ['merged', 'closed'],
      ['closed', null],
    ] as const
    for (const [from, to] of steps) {
      const updated = makeTask({ urls: [{ ...mr, ...(to && { status: to }) }] })
      setTaskUrlStatus.mockResolvedValueOnce(updated)
      const { props } = renderTaskDetail(
        makeTask({ urls: [{ ...mr, ...(from && { status: from }) }] }),
      )
      fireEvent.click(screen.getByRole('button', { name: /^Status: .*Change status$/ }))
      await vi.waitFor(() => expect(props.onUpdate).toHaveBeenCalledWith(updated))
      expect(setTaskUrlStatus).toHaveBeenLastCalledWith('task-1', 'url-1', to)
      cleanup()
    }
  })

  it('shows no status button on links that are not MRs or PRs', () => {
    renderTaskDetail(
      makeTask({ urls: [{ id: 'url-1', url: 'https://example.com', label: 'Example' }] }),
    )
    expect(screen.queryByRole('button', { name: /^Status:/ })).not.toBeInTheDocument()
  })

  it('deletes a link after confirmation', async () => {
    const task = makeTask({
      urls: [{ id: 'url-1', url: 'https://example.com', label: 'Example' }],
    })
    const updated = makeTask({ urls: [] })
    deleteTaskUrl.mockResolvedValueOnce(updated)
    const { props } = renderTaskDetail(task)

    const removeLinkButton = screen.getByRole('button', { name: 'Remove link' })
    fireEvent.click(removeLinkButton)
    expect(deleteTaskUrl).not.toHaveBeenCalled()
    const linkRow = screen.getByText('Delete?').closest('div')!.parentElement!
    fireEvent.click(within(linkRow).getByRole('button', { name: 'Delete' }))

    await vi.waitFor(() => expect(props.onUpdate).toHaveBeenCalledWith(updated))
    expect(deleteTaskUrl).toHaveBeenCalledWith('task-1', 'url-1')
  })

  it('cancels a link delete confirmation without calling deleteTaskUrl', () => {
    const task = makeTask({
      urls: [{ id: 'url-1', url: 'https://example.com', label: 'Example' }],
    })
    renderTaskDetail(task)

    fireEvent.click(screen.getByTitle('Remove link'))
    const linkRow = screen.getByText('Delete?').closest('div')!.parentElement!
    fireEvent.click(within(linkRow).getByRole('button', { name: 'Cancel' }))

    expect(deleteTaskUrl).not.toHaveBeenCalled()
    expect(screen.getByTitle('Remove link')).toBeInTheDocument()
  })

  it('does not delete a link when the user cancels the confirmation', () => {
    const task = makeTask({
      urls: [{ id: 'url-1', url: 'https://example.com', label: 'Example' }],
    })
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    renderTaskDetail(task)

    fireEvent.click(screen.getByTitle('Remove link'))

    expect(deleteTaskUrl).not.toHaveBeenCalled()
    confirmSpy.mockRestore()
  })

  it('checks an unchecked checklist item', async () => {
    const task = makeTask({ description: '- [ ] First item\n- [x] Second item' })
    const updated = makeTask({ description: '- [x] First item\n- [x] Second item' })
    updateTask.mockResolvedValueOnce(updated)
    const { props } = renderTaskDetail(task)

    const checkboxes = screen.getAllByRole('checkbox')
    fireEvent.click(checkboxes[0])

    await vi.waitFor(() => expect(props.onUpdate).toHaveBeenCalledWith(updated))
    expect(updateTask).toHaveBeenCalledWith('task-1', {
      description: '- [x] First item\n- [x] Second item',
    })
  })

  it('unchecks a checked checklist item', async () => {
    const task = makeTask({ description: '- [ ] First item\n- [x] Second item' })
    const updated = makeTask({ description: '- [ ] First item\n- [ ] Second item' })
    updateTask.mockResolvedValueOnce(updated)
    const { props } = renderTaskDetail(task)

    const checkboxes = screen.getAllByRole('checkbox')
    fireEvent.click(checkboxes[1])

    await vi.waitFor(() => expect(props.onUpdate).toHaveBeenCalledWith(updated))
    expect(updateTask).toHaveBeenCalledWith('task-1', {
      description: '- [ ] First item\n- [ ] Second item',
    })
  })

  it('keeps both ticks when two checklist items are clicked before the first save returns', async () => {
    const task = makeTask({ description: '- [ ] First item\n- [x] Second item' })
    let finishFirst!: (t: Task) => void
    updateTask
      .mockReturnValueOnce(new Promise((r) => (finishFirst = r)))
      .mockResolvedValueOnce(makeTask({ description: '- [x] First item\n- [ ] Second item' }))
    const { props } = renderTaskDetail(task)

    const checkboxes = screen.getAllByRole('checkbox')
    fireEvent.click(checkboxes[0])
    fireEvent.click(checkboxes[1])

    await vi.waitFor(() => expect(updateTask).toHaveBeenCalledTimes(2))
    expect(updateTask).toHaveBeenLastCalledWith('task-1', {
      description: '- [x] First item\n- [ ] Second item',
    })
    // The older response arriving last must not roll the draft back
    finishFirst(makeTask({ description: '- [x] First item\n- [x] Second item' }))
    await new Promise((r) => setTimeout(r, 0))
    expect(props.onUpdate).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Edit description' }))
    expect(screen.getByTestId('md-editor')).toHaveValue('- [x] First item\n- [ ] Second item')
  })

  it('opens the editor with a ticked checklist item already applied', async () => {
    const task = makeTask({ description: '- [ ] First item' })
    const updated = makeTask({ description: '- [x] First item' })
    updateTask.mockResolvedValueOnce(updated)
    const { props } = renderTaskDetail(task)

    fireEvent.click(screen.getByRole('checkbox'))
    await vi.waitFor(() => expect(props.onUpdate).toHaveBeenCalledWith(updated))
    fireEvent.click(screen.getByRole('button', { name: 'Edit description' }))

    expect(screen.getByTestId('md-editor')).toHaveValue('- [x] First item')
  })

  it('leaves a pending upload placeholder out of the save on close', async () => {
    updateTask.mockResolvedValue(makeTask({ description: 'Notes ' }))
    const { unmount } = renderTaskDetail(makeTask({ description: 'Notes' }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit description' }))
    fireEvent.change(screen.getByTestId('md-editor'), {
      target: { value: 'Notes `Uploading a.png…`' },
    })

    unmount()

    expect(updateTask).toHaveBeenCalledWith('task-1', { description: 'Notes ' })
  })

  it('only follows # links that point at a task', () => {
    const other = makeTask({ id: 'other', title: 'Other' })
    const { props } = renderTaskDetail(makeTask({ description: 'Notes' }), [], {
      allTasks: [other],
    })
    const clickHash = (hash: string) => {
      const link = document.createElement('a')
      link.setAttribute('href', hash)
      screen.getByTestId('md-preview').append(link)
      fireEvent.click(link)
    }

    clickHash('#some-heading')
    expect(props.onSelectTask).not.toHaveBeenCalled()

    clickHash('#other')
    expect(props.onSelectTask).toHaveBeenCalledWith('other')
  })

  describe('description autocomplete', () => {
    beforeEach(() => {
      // The unmount flush saves the dirty draft after the test ends
      updateTask.mockResolvedValue(makeTask())
    })

    it('shows an emoji suggestion while typing and inserts it on selection', async () => {
      const task = makeTask()
      renderTaskDetail(task)
      fireEvent.click(screen.getByRole('button', { name: 'Edit description' }))
      const editor = screen.getByTestId('md-editor')

      fireEvent.change(editor, { target: { value: 'Great :smile' } })
      fireEvent.keyUp(editor, { key: 'e' })

      const option = await screen.findByText(':smile')
      fireEvent.mouseDown(option)

      expect(editor).toHaveValue('Great 😊')
    })

    it.each(['Steps:', 'Steps :', 'at 12:30'])(
      'does not suggest an emoji for %j, so Enter still adds a line',
      async (value) => {
        const task = makeTask()
        renderTaskDetail(task)
        fireEvent.click(screen.getByRole('button', { name: 'Edit description' }))
        const editor = screen.getByTestId('md-editor')

        fireEvent.change(editor, { target: { value } })
        fireEvent.keyUp(editor, { key: value.at(-1) })
        await new Promise((r) => setTimeout(r, 0))

        expect(screen.queryByText(/^:[a-z]/, { selector: 'button *' })).not.toBeInTheDocument()
        expect(fireEvent.keyDown(editor, { key: 'Enter' })).toBe(true)
      },
    )

    it('shows a snippet suggestion and inserts its template', async () => {
      const task = makeTask()
      renderTaskDetail(task)
      fireEvent.click(screen.getByRole('button', { name: 'Edit description' }))
      const editor = screen.getByTestId('md-editor')

      fireEvent.change(editor, { target: { value: '/note' } })
      fireEvent.keyUp(editor, { key: 'e' })

      const option = await screen.findByText('Note callout')
      fireEvent.mouseDown(option)

      expect(editor).toHaveValue('> [!NOTE]\n> ')
    })

    it('shows a mention suggestion and inserts a link to the mentioned task', async () => {
      const task = makeTask()
      const other = makeTask({ id: 'task-2', title: 'Write more tests' })
      renderTaskDetail(task, [], { allTasks: [task, other] })
      fireEvent.click(screen.getByRole('button', { name: 'Edit description' }))
      const editor = screen.getByTestId('md-editor')

      fireEvent.change(editor, { target: { value: 'See @Write' } })
      fireEvent.keyUp(editor, { key: 'e' })

      const option = await screen.findByText('Write more tests')
      fireEvent.mouseDown(option)

      expect(editor).toHaveValue('See [Write more tests](#task-2)')
    })

    it('does not suggest mentioning the task being edited itself', async () => {
      const task = makeTask({ title: 'Write more tests' })
      renderTaskDetail(task, [], { allTasks: [task] })
      fireEvent.click(screen.getByRole('button', { name: 'Edit description' }))
      const editor = screen.getByTestId('md-editor')

      fireEvent.change(editor, { target: { value: 'See @Write' } })
      fireEvent.keyUp(editor, { key: 'e' })

      // Give any (incorrect) suggestion a chance to render before asserting absence.
      await new Promise((r) => setTimeout(r, 0))
      expect(
        screen.queryByText('Write more tests', { selector: 'button *' }),
      ).not.toBeInTheDocument()
    })

    it('closes the suggestion dropdown on Escape without inserting anything', async () => {
      const task = makeTask()
      renderTaskDetail(task)
      fireEvent.click(screen.getByRole('button', { name: 'Edit description' }))
      const editor = screen.getByTestId('md-editor')

      fireEvent.change(editor, { target: { value: 'Great :smile' } })
      fireEvent.keyUp(editor, { key: 'e' })
      expect(await screen.findByText(':smile')).toBeInTheDocument()

      fireEvent.keyDown(editor, { key: 'Escape' })

      expect(screen.queryByText(':smile')).not.toBeInTheDocument()
      expect(editor).toHaveValue('Great :smile')
    })

    it('ArrowDown moves the highlighted suggestion so Enter inserts the second match, not the first', async () => {
      const matches = EMOJI_LIST.filter(([name]) => name.includes('face')).slice(0, 8)
      expect(matches.length).toBeGreaterThan(1)

      const task = makeTask()
      renderTaskDetail(task)
      fireEvent.click(screen.getByRole('button', { name: 'Edit description' }))
      const editor = screen.getByTestId('md-editor')

      fireEvent.change(editor, { target: { value: ':face' } })
      fireEvent.keyUp(editor, { key: 'e' })
      await screen.findByText(`:${matches[0][0]}`)

      fireEvent.keyDown(editor, { key: 'ArrowDown' })
      fireEvent.keyDown(editor, { key: 'Enter' })

      expect(editor).toHaveValue(matches[1][1])
    })
  })
})
