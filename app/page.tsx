'use client'

import { Fragment, useCallback, useState, useEffect, useRef } from 'react'
import type { Tag, Task, TaskTab } from '@/lib/types'
import {
  getTasks,
  getTags,
  createTask,
  reorderTasks,
  updateTask,
  deleteTask,
  updateTasks,
  deleteTasks,
  syncLinkStatuses,
} from '@/app/actions'
import TaskCard from '@/components/TaskCard'
import TaskDetail from '@/components/TaskDetail'
import TagSelector from '@/components/TagSelector'
import CreateTaskModal from '@/components/CreateTaskModal'
import TagManagementModal from '@/components/TagManagementModal'
import TaskContextMenu from '@/components/TaskContextMenu'
import ImportModal from '@/components/ImportModal'
import ShortcutsModal from '@/components/ShortcutsModal'
import SessionExpiredBanner from '@/components/SessionExpiredBanner'
import CommandPalette from '@/components/CommandPalette'
import Logo from '@/components/Logo'
import DocIcon from '@/components/DocIcon'
import CloseIcon from '@/components/CloseIcon'
import { downloadTask, exportToZip, printTask } from '@/lib/export'
import { isLoopbackHost } from '@/lib/hosts'
import {
  doneSummary,
  getDueStatus,
  localDateKey,
  parseQuickAdd,
  quickDueDate,
  weekLabel,
} from '@/lib/dates'
import { doneLastWeekSummary, doneListMarkdown, taskToMarkdown } from '@/lib/standup'

const TAB_STORAGE_KEY = 'tickr:tab'
const SELECTED_TASK_STORAGE_KEY = 'tickr:selectedTaskId'
const SIDEBAR_COLLAPSED_STORAGE_KEY = 'tickr:sidebarCollapsed'
const DUE_NOTIFY_STORAGE_KEY = 'tickr:last-due-notify'
const SORT_BY_DUE_STORAGE_KEY = 'tickr:sortActiveByDue'

function taskStatus(task: Task): TaskTab {
  if (task.isDoc) return 'docs'
  if (task.archived) return 'archived'
  if (task.completed) return 'done'
  return 'active'
}

const STATUS_ORDER = { active: 0, done: 1, archived: 2, docs: 3 } as const

const TAB_LABELS = { active: 'Active', done: 'Done', archived: 'Archived' } as const
const TAB_STYLE = {
  active: { icon: 'text-sky-400', current: 'bg-sky-400/15' },
  done: { icon: 'text-emerald-400', current: 'bg-emerald-400/15' },
  archived: { icon: 'text-amber-400', current: 'bg-amber-400/15' },
} as const

function TabIcon({ tab }: { tab: keyof typeof TAB_LABELS }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={TAB_STYLE[tab].icon}
    >
      {tab === 'active' ? (
        <circle cx="12" cy="12" r="9" />
      ) : tab === 'done' ? (
        <>
          <circle cx="12" cy="12" r="9" />
          <polyline points="8 12 11 15 16 9" />
        </>
      ) : (
        <>
          <polyline points="21 8 21 21 3 21 3 8" />
          <rect x="1" y="3" width="22" height="5" />
          <line x1="10" y1="12" x2="14" y2="12" />
        </>
      )}
    </svg>
  )
}

function historyGroup(at: string | null): string {
  return at ? weekLabel(at) : 'Earlier'
}

function gridColumns(el: Element): number {
  const grid = el.closest('[data-task-grid]')
  return grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 1
}

export default function Page() {
  const [tasks, setTasksState] = useState<Task[]>([])
  // Counts local changes, so a refetch can tell its result is out of date
  const tasksVersionRef = useRef(0)
  const setTasks = useCallback((update: React.SetStateAction<Task[]>) => {
    tasksVersionRef.current++
    setTasksState(update)
  }, [])
  const [tags, setTags] = useState<Tag[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false)
  // Switching tabs clears the open task but keeps the split layout, so the list doesn't jump
  const [keepPanelOpen, setKeepPanelOpen] = useState(false)
  const [tab, setTab] = useState<TaskTab>('active')
  // Where the Docs view's back button returns to
  const [lastTaskTab, setLastTaskTab] = useState<Exclude<TaskTab, 'docs'>>('active')
  const [searchQuery, setSearchQuery] = useState('')
  // Tasks must have every selected tag
  const [tagFilter, setTagFilter] = useState<string[]>([])
  // A view only: the stored manual order is kept for when it's turned off
  const [sortByDue, setSortByDue] = useState(false)
  const [dueFilter, setDueFilter] = useState(false)
  const [quickTitle, setQuickTitle] = useState('')
  const [isQuickAdding, setIsQuickAdding] = useState(false)
  const [quickTags, setQuickTags] = useState<string[]>([])
  const [isQuickFocused, setIsQuickFocused] = useState(false)
  const [today, setToday] = useState(() => localDateKey())
  const [isSearchOpen, setIsSearchOpen] = useState(false)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [isCreateOpen, setIsCreateOpen] = useState(false)
  const [isTagsOpen, setIsTagsOpen] = useState(false)
  const [isMenuOpen, setIsMenuOpen] = useState(false)
  const [isExporting, setIsExporting] = useState(false)
  const [pendingImportFile, setPendingImportFile] = useState<File | null>(null)
  const [menuFeedback, setMenuFeedback] = useState<string | null>(null)
  const [standupCopied, setStandupCopied] = useState(false)
  const importInputRef = useRef<HTMLInputElement>(null)
  const [contextMenu, setContextMenu] = useState<{ taskId: string; x: number; y: number } | null>(
    null,
  )
  const [isSelectMode, setIsSelectMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [bulkConfirmDelete, setBulkConfirmDelete] = useState(false)
  const [isBulkTagOpen, setIsBulkTagOpen] = useState(false)
  const bulkTagMenuRef = useRef<HTMLDivElement>(null)
  const [isShortcutsOpen, setIsShortcutsOpen] = useState(false)
  const [isPaletteOpen, setIsPaletteOpen] = useState(false)
  const [toast, setToast] = useState<{
    message: string
    kind: 'loading' | 'success' | 'error'
    undo?: () => void
  } | null>(null)
  const [toastClosing, setToastClosing] = useState(false)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Read by the detail panel's unmount flush, which runs after the task is gone
  const deletedIdsRef = useRef(new Set<string>())
  const askedNotifyRef = useRef(false)
  const [dragSrcIdx, setDragSrcIdx] = useState<number | null>(null)
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null)
  const dragSrcIdxRef = useRef<number | null>(null)
  const dragOverIdxRef = useRef<number | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [activeCardId, setActiveCardId] = useState<string | null>(null)
  const cardRefs = useRef(new Map<string, HTMLButtonElement>())

  useEffect(() => {
    Promise.all([getTasks({ autoArchive: true }), getTags()])
      .then(([t, g]) => {
        setTasks(t)
        setTags(g)
        setIsLoading(false)
      })
      // isLoading stays true, so nothing treats the list as empty
      .catch(() => setLoadError(true))
  }, [setTasks])

  // Tasks may have changed in another tab or device. Saving a description sends the whole
  // text, so working on an old copy would overwrite the newer one
  useEffect(() => {
    if (isLoading) return
    function refreshTasks() {
      if (document.visibilityState !== 'visible') return
      const version = tasksVersionRef.current
      getTasks()
        .then((t) => {
          if (version !== tasksVersionRef.current) return refreshTasks()
          // A drag in progress holds positions in the old list: its drop is ignored
          dragSrcIdxRef.current = null
          setTasksState(t)
        })
        .catch(() => {})
    }
    document.addEventListener('visibilitychange', refreshTasks)
    return () => document.removeEventListener('visibilitychange', refreshTasks)
  }, [isLoading])

  // A filter or quick-add tag deleted in another tab would make every quick add fail
  useEffect(() => {
    function refreshTags() {
      if (document.visibilityState !== 'visible') return
      getTags()
        .then((g) => {
          setTags(g)
          setTagFilter((f) => f.filter((id) => g.some((t) => t.id === id)))
          setQuickTags((q) => q.filter((id) => g.some((t) => t.id === id)))
        })
        .catch(() => {})
    }
    document.addEventListener('visibilitychange', refreshTags)
    return () => document.removeEventListener('visibilitychange', refreshTags)
  }, [])

  // Restored after mount, not in useState initializers, to avoid a hydration mismatch
  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect */
    const savedTab = localStorage.getItem(TAB_STORAGE_KEY)
    if (savedTab === 'docs') setTab(savedTab)
    if (savedTab === 'active' || savedTab === 'done' || savedTab === 'archived') setTab(savedTab)
    const savedTaskId = localStorage.getItem(SELECTED_TASK_STORAGE_KEY)
    if (savedTaskId) setSelectedTaskId(savedTaskId)
    if (localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === '1') setIsSidebarCollapsed(true)
    if (localStorage.getItem(SORT_BY_DUE_STORAGE_KEY) === '1') setSortByDue(true)
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [])

  // Opening or closing a task reflows the grid. Optional call: jsdom has no scrollIntoView.
  useEffect(() => {
    cardRefs.current
      .get(selectedTaskId ?? activeCardId ?? '')
      ?.scrollIntoView?.({ block: 'nearest' })
  }, [selectedTaskId, activeCardId, isLoading])

  useEffect(() => {
    localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, isSidebarCollapsed ? '1' : '0')
  }, [isSidebarCollapsed])

  useEffect(() => {
    localStorage.setItem(TAB_STORAGE_KEY, tab)
  }, [tab])

  useEffect(() => {
    localStorage.setItem(SORT_BY_DUE_STORAGE_KEY, sortByDue ? '1' : '0')
  }, [sortByDue])

  useEffect(() => {
    if (selectedTaskId) localStorage.setItem(SELECTED_TASK_STORAGE_KEY, selectedTaskId)
    else localStorage.removeItem(SELECTED_TASK_STORAGE_KEY)
  }, [selectedTaskId])

  // A tab left open past midnight re-renders the due badges and re-runs the reminder.
  // The +1s keeps an early timer from landing on the old day and never rescheduling.
  useEffect(() => {
    const midnight = new Date()
    midnight.setHours(24, 0, 1, 0)
    const timer = setTimeout(() => setToday(localDateKey()), midnight.getTime() - Date.now())
    // Background tabs throttle timers
    function onVisible() {
      if (document.visibilityState === 'visible') setToday(localDateKey())
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [today])

  // At most once per calendar day, so a same-day reload doesn't re-prompt
  useEffect(() => {
    if (isLoading || typeof Notification === 'undefined') return
    if (localStorage.getItem(DUE_NOTIFY_STORAGE_KEY) === today) return

    const due = tasks.filter(
      (t) =>
        !t.completed &&
        !t.archived &&
        (getDueStatus(t.dueDate, t.completed) === 'overdue' ||
          getDueStatus(t.dueDate, t.completed) === 'today'),
    )
    if (due.length === 0) return

    function notify() {
      try {
        const n = new Notification(`${due.length} task${due.length === 1 ? '' : 's'} due`, {
          body: due
            .slice(0, 5)
            .map((t) => t.title)
            .join('\n'),
          tag: 'tickr-due-reminder',
        })
        n.onclick = () => window.focus()
      } catch {
        // Android Chrome only allows notifications from a service worker
      }
      localStorage.setItem(DUE_NOTIFY_STORAGE_KEY, today)
    }

    if (Notification.permission === 'granted') notify()
    else if (Notification.permission === 'default' && !askedNotifyRef.current) {
      // This effect reruns on every task change; asking each time re-prompts
      // until the browser quietly blocks the site
      askedNotifyRef.current = true
      Notification.requestPermission().then((permission) => {
        if (permission === 'granted') notify()
      })
    }
  }, [isLoading, tasks, today])

  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setIsMenuOpen(false)
      }
    }
    if (isMenuOpen) document.addEventListener('mousedown', onClickOutside)
    return () => document.removeEventListener('mousedown', onClickOutside)
  }, [isMenuOpen])

  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      if (bulkTagMenuRef.current && !bulkTagMenuRef.current.contains(e.target as Node)) {
        setIsBulkTagOpen(false)
      }
    }
    if (isBulkTagOpen) document.addEventListener('mousedown', onClickOutside)
    return () => document.removeEventListener('mousedown', onClickOutside)
  }, [isBulkTagOpen])

  useEffect(() => {
    if (!isMenuOpen) return
    const items = menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    items?.[0]?.focus()

    function onMenuKeyDown(e: KeyboardEvent) {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      const menuItems = menuRef.current
        ? Array.from(menuRef.current.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
        : []
      if (menuItems.length === 0) return
      e.preventDefault()
      const current = menuItems.indexOf(document.activeElement as HTMLButtonElement)
      const next =
        e.key === 'ArrowDown'
          ? (current + 1) % menuItems.length
          : (current - 1 + menuItems.length) % menuItems.length
      menuItems[next]?.focus()
    }
    document.addEventListener('keydown', onMenuKeyDown)
    return () => document.removeEventListener('keydown', onMenuKeyDown)
  }, [isMenuOpen])

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      // e.target too: a field's own Escape handler may have already unmounted it,
      // leaving focus on body by the time this runs.
      const isTyping = [document.activeElement, e.target].some(
        (el) =>
          el instanceof HTMLInputElement ||
          el instanceof HTMLTextAreaElement ||
          (el instanceof HTMLElement && el.isContentEditable),
      )
      const isOtherModalOpen =
        isCreateOpen || isTagsOpen || pendingImportFile !== null || isShortcutsOpen
      const isModalOpen = isOtherModalOpen || isPaletteOpen

      if (e.key === 'Escape') {
        if (isMenuOpen) {
          setIsMenuOpen(false)
          return
        }
        if (!isTyping && !isModalOpen && (selectedTaskId || keepPanelOpen)) {
          setSelectedTaskId(null)
          setKeepPanelOpen(false)
        }
        return
      }

      // The only shortcut that also works while typing
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        if (isOtherModalOpen) return
        e.preventDefault()
        setIsPaletteOpen((o) => !o)
        return
      }

      if (isTyping || isModalOpen || e.metaKey || e.ctrlKey || e.altKey) return

      if (e.key.toLowerCase() === 'n') {
        e.preventDefault()
        setIsCreateOpen(true)
      } else if (e.key === '/') {
        e.preventDefault()
        setIsSearchOpen(true)
        // autoFocus only covers opening it; it may already be open
        searchInputRef.current?.focus()
      } else if (e.key === '?') {
        e.preventDefault()
        setIsShortcutsOpen(true)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [
    isCreateOpen,
    isTagsOpen,
    pendingImportFile,
    selectedTaskId,
    keepPanelOpen,
    isMenuOpen,
    isShortcutsOpen,
    isPaletteOpen,
  ])

  async function handleExport(format: 'json' | 'csv') {
    setIsMenuOpen(false)
    setIsExporting(true)
    setMenuFeedback('Exporting…')
    try {
      // Fresh, not state: another tab or device may have changed tasks since load
      const [freshTasks, freshTags] = await Promise.all([getTasks(), getTags()])
      const skipped = await exportToZip(freshTasks, freshTags, format)
      if (skipped.length > 0) {
        showToast(
          `Exported without ${skipped.length} attachment${skipped.length === 1 ? '' : 's'}: ${skipped.join(', ')}`,
          'error',
        )
      }
    } catch {
      showToast('Export failed', 'error')
    } finally {
      setIsExporting(false)
      setMenuFeedback(null)
    }
  }

  function handleImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ''
    setPendingImportFile(file)
  }

  function handleImported(result: { imported: number; tasks: Task[]; tags: Tag[] }) {
    setTasks(result.tasks)
    setTags(result.tags)
    setTagFilter([])
    setPendingImportFile(null)
    setMenuFeedback(`Imported ${result.imported}`)
    setTimeout(() => setMenuFeedback(null), 4000)
  }

  function showToast(message: string, kind: 'loading' | 'success' | 'error', undo?: () => void) {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    setToastClosing(false)
    setToast({ message, kind, undo })
    if (kind !== 'loading') {
      // Longer with Undo, so there's time to reach the button
      toastTimerRef.current = setTimeout(() => setToastClosing(true), undo ? 6000 : 3000)
    }
  }

  async function undoStatusChange(ids: string[], data: { completed: false } | { archived: false }) {
    try {
      if (ids.length === 1) {
        const updated = await updateTask(ids[0], data)
        // Not handleTaskUpdated: the toast holds this closure from the render that
        // completed the task, so that copy's `tasks` still shows it as open
        setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)))
        showToast('completed' in data ? 'Task reopened' : 'Task unarchived', 'success')
      } else {
        const result = await updateTasks(ids, data)
        setTasks((prev) => prev.map((t) => result.succeeded.find((u) => u.id === t.id) ?? t))
        if (result.failedIds.length > 0) throw new Error('partial undo')
        showToast(`Restored ${ids.length} tasks`, 'success')
      }
    } catch {
      showToast("Couldn't undo", 'error')
    }
  }

  function handleTagCreated(tag: Tag) {
    setTags((prev) => [...prev, tag])
  }

  function handleTagUpdated(tag: Tag) {
    setTags((prev) => prev.map((t) => (t.id === tag.id ? tag : t)))
  }

  function handleTagDeleted(id: string) {
    setTags((prev) => prev.filter((t) => t.id !== id))
    setTagFilter((f) => f.filter((t) => t !== id))
    setQuickTags((q) => q.filter((t) => t !== id))
    setTasks((prev) =>
      prev.map((t) =>
        t.tags.includes(id) ? { ...t, tags: t.tags.filter((tid) => tid !== id) } : t,
      ),
    )
  }

  const selectedTask = tasks.find((t) => t.id === selectedTaskId) ?? null

  // MR/PR statuses from GitLab/GitHub: on load, tab focus, opening a task and changing its links.
  // The server checks each link at most every 5 min, so extra triggers are cheap, and syncs in the
  // background, so this polls while a sync runs. After the first load, so the result isn't merged
  // into an empty list. Only the changed statuses are patched in, so a late result can't undo newer
  // edits
  const selectedLinks = selectedTask?.urls.map((u) => u.url).join('\n')
  useEffect(() => {
    if (isLoading) return
    let timer: ReturnType<typeof setTimeout> | undefined
    function sync() {
      if (document.visibilityState !== 'visible') return
      clearTimeout(timer)
      syncLinkStatuses()
        .then(({ changes, running }) => {
          if (running) timer = setTimeout(sync, 2000)
          if (changes.length === 0) return
          const statusById = new Map(changes.map((c) => [c.urlId, c.status ?? undefined]))
          setTasks((prev) =>
            prev.map((t) =>
              t.urls.some((u) => statusById.has(u.id))
                ? {
                    ...t,
                    urls: t.urls.map((u) =>
                      statusById.has(u.id) ? { ...u, status: statusById.get(u.id) } : u,
                    ),
                  }
                : t,
            ),
          )
        })
        .catch(() => {})
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [isLoading, selectedTaskId, selectedLinks, setTasks])

  const query = searchQuery.trim().toLowerCase()
  const tagLabelById = new Map(tags.map((t) => [t.id, t.label.toLowerCase()]))
  // A query searches every tab, so archived tasks still turn up from Active
  const isSearching = query.length > 0
  const standupSummary = tab === 'done' && !isSearching ? doneLastWeekSummary(tasks) : null

  async function handleCopyStandup() {
    if (!standupSummary) return
    try {
      await navigator.clipboard.writeText(standupSummary)
      setStandupCopied(true)
      setTimeout(() => setStandupCopied(false), 2000)
    } catch {
      showToast('Failed to copy', 'error')
    }
  }

  // groupTasks follows the tag filter on purpose: a filtered Copy is a per-tag timesheet
  async function handleCopyWeek(group: string, groupTasks: Task[]) {
    try {
      await navigator.clipboard.writeText(doneListMarkdown(`Done (${group}):`, groupTasks))
      showToast(`Copied ${group.toLowerCase()}`, 'success')
    } catch {
      showToast('Failed to copy', 'error')
    }
  }

  const tabCounts = { active: 0, done: 0, archived: 0, docs: 0 }
  for (const t of tasks) tabCounts[taskStatus(t)]++

  const tabTasks = tasks.filter((task) => {
    if (isSearching) {
      return (
        // Each section searches its own items
        task.isDoc === (tab === 'docs') &&
        // URLs too: Jira keys and MR numbers often only appear there
        (task.title.toLowerCase().includes(query) ||
          task.description.toLowerCase().includes(query) ||
          task.tags.some((id) => tagLabelById.get(id)?.includes(query)) ||
          task.urls.some(
            (url) =>
              url.label.toLowerCase().includes(query) || url.url.toLowerCase().includes(query),
          ))
      )
    }
    return taskStatus(task) === tab
  })

  // Active filters stay listed even if their last task just left this tab,
  // otherwise the list would be empty with no way to clear them.
  const filterTags = tags.filter(
    (tag) => tagFilter.includes(tag.id) || tabTasks.some((t) => t.tags.includes(tag.id)),
  )

  const tagUsage: Record<string, number> = {}
  for (const task of tasks) for (const id of task.tags) tagUsage[id] = (tagUsage[id] ?? 0) + 1

  const isDueToday = (t: Task) => {
    const s = getDueStatus(t.dueDate, t.completed)
    return s === 'overdue' || s === 'today'
  }
  const dueCount = tab === 'active' && !isSearching ? tabTasks.filter(isDueToday).length : 0
  // Kept across tab switches but only applied on Active, where due dates matter
  const dueOnly = dueFilter && tab === 'active' && !isSearching

  const filteredTasks = tabTasks
    .filter((task) => tagFilter.every((id) => task.tags.includes(id)))
    .filter((task) => !dueOnly || isDueToday(task))
    .sort((a, b) => {
      if (isSearching) return STATUS_ORDER[taskStatus(a)] - STATUS_ORDER[taskStatus(b)]
      if (tab === 'done') return (b.completedAt ?? '').localeCompare(a.completedAt ?? '')
      if (tab === 'archived') return (b.archivedAt ?? '').localeCompare(a.archivedAt ?? '')
      if (tab === 'docs') return b.updatedAt.localeCompare(a.updatedAt)
      // Undated tasks last, in manual order (the sort is stable)
      if (sortByDue) return (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999')
      return 0
    })

  // Week groups in one pass: filtering per header was O(tasks × weeks) each render
  const taskGroup = new Map<string, string>()
  const groupMembers = new Map<string, Task[]>()
  if ((tab === 'done' || tab === 'archived') && !isSearching) {
    for (const t of filteredTasks) {
      const group = historyGroup(tab === 'done' ? t.completedAt : t.archivedAt)
      taskGroup.set(t.id, group)
      const members = groupMembers.get(group)
      if (members) members.push(t)
      else groupMembers.set(group, [t])
    }
  }

  // Search spans all tabs, so actions follow the tasks themselves, not the tab
  const contextTask = tasks.find((t) => t.id === contextMenu?.taskId)
  // Only visible selected tasks count: a search, tab or tag-filter change can
  // hide tasks that are still in selectedIds
  const selectedTasks = filteredTasks.filter((t) => selectedIds.has(t.id))
  const bulkStatuses = new Set(isSearching ? selectedTasks.map(taskStatus) : [tab])

  // Roving tabindex: the list is one Tab stop, arrows move within it
  const rovingCardId = filteredTasks.some((t) => t.id === activeCardId)
    ? activeCardId
    : (filteredTasks[0]?.id ?? null)

  function handleTaskUpdated(updated: Task) {
    setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)))
    // Search, the palette and mentions open tasks from any tab, so only a change
    // of status (not any save) means the task has left the list being viewed.
    const previous = tasks.find((t) => t.id === updated.id)
    const statusChanged = !!previous && taskStatus(previous) !== taskStatus(updated)
    if (previous && previous.isDoc !== updated.isDoc) {
      showToast(updated.isDoc ? 'Converted to doc' : 'Converted to task', 'success')
    } else if (previous && previous.completed !== updated.completed) {
      if (updated.completed) {
        showToast('Task marked as done', 'success', () =>
          undoStatusChange([updated.id], { completed: false }),
        )
      } else showToast('Task reopened', 'success')
    } else if (previous && previous.archived !== updated.archived) {
      if (updated.archived) {
        showToast('Task archived', 'success', () =>
          undoStatusChange([updated.id], { archived: false }),
        )
      } else showToast('Task unarchived', 'success')
    }
    if (updated.id === selectedTaskId && statusChanged && !isSearching) {
      if (taskStatus(updated) !== tab) setSelectedTaskId(null)
    }
  }

  function handleTaskDeleted(id: string) {
    deletedIdsRef.current.add(id)
    setTasks((prev) => prev.filter((t) => t.id !== id))
    if (selectedTaskId === id) setSelectedTaskId(null)
  }

  function handleTaskCreated(task: Task) {
    setTasks((prev) => [task, ...prev])
    setTab(task.isDoc ? 'docs' : 'active')
    setTagFilter([])
    // Otherwise a non-matching search hides the task that just opened
    setSearchQuery('')
    setIsSearchOpen(false)
    cancelSelectMode()
    setSelectedTaskId(task.id)
    setIsCreateOpen(false)
  }

  function handleDragStart(i: number) {
    dragSrcIdxRef.current = i
    dragOverIdxRef.current = null
    setDragSrcIdx(i)
    setDragOverIdx(null)
  }

  function handleDragOver(e: React.DragEvent, i: number) {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    if (dragOverIdxRef.current !== i) {
      dragOverIdxRef.current = i
      setDragOverIdx(i)
    }
  }

  async function handleDrop(e: React.DragEvent) {
    e.preventDefault()
    const src = dragSrcIdxRef.current
    const over = dragOverIdxRef.current
    dragSrcIdxRef.current = null
    dragOverIdxRef.current = null
    setDragSrcIdx(null)
    setDragOverIdx(null)

    if (src === null || over === null || src === over || over === src + 1) return

    // src/over index filteredTasks, which is unfiltered here (drag is off while searching or filtering)
    const active = tasks.filter((t) => !t.completed && !t.archived && !t.isDoc)
    const reordered = [...active]
    const [item] = reordered.splice(src, 1)
    reordered.splice(over > src ? over - 1 : over, 0, item)

    setTasks((prev) => [...reordered, ...prev.filter((t) => t.completed || t.archived || t.isDoc)])
    showToast('Saving order…', 'loading')
    try {
      await reorderTasks(reordered.map((t) => t.id))
      showToast('Order saved', 'success')
    } catch {
      showToast('Failed to save order', 'error')
    }
  }

  function handleDragEnd() {
    dragSrcIdxRef.current = null
    dragOverIdxRef.current = null
    setDragSrcIdx(null)
    setDragOverIdx(null)
  }

  function handleContextMenu(e: React.MouseEvent, taskId: string) {
    e.preventDefault()
    setContextMenu({ taskId, x: e.clientX, y: e.clientY })
  }

  function focusCardAt(index: number) {
    const clamped = Math.max(0, Math.min(filteredTasks.length - 1, index))
    const task = filteredTasks[clamped]
    if (!task) return
    setActiveCardId(task.id)
    cardRefs.current.get(task.id)?.focus()
  }

  function handleCardKeyDown(e: React.KeyboardEvent, index: number, task: Task) {
    // shortcut: Up/Down assume unbroken rows, so they land off-column across the
    // Done tab's week headers; use geometry if that gets annoying.
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      focusCardAt(index + gridColumns(e.currentTarget))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      focusCardAt(index - gridColumns(e.currentTarget))
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      focusCardAt(index + 1)
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      focusCardAt(index - 1)
    } else if (e.key === 'Home') {
      e.preventDefault()
      focusCardAt(0)
    } else if (e.key === 'End') {
      e.preventDefault()
      focusCardAt(filteredTasks.length - 1)
    } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault()
      const rect = e.currentTarget.getBoundingClientRect()
      setContextMenu({ taskId: task.id, x: rect.left, y: rect.bottom })
    }
  }

  async function handleContextMenuAction(
    action: 'complete' | 'reopen' | 'archive' | 'unarchive' | 'delete',
  ) {
    if (!contextMenu) return
    const { taskId } = contextMenu
    setContextMenu(null)
    await applyTaskAction(taskId, action)
  }

  async function handleContextMenuDuplicate() {
    const source = tasks.find((t) => t.id === contextMenu?.taskId)
    setContextMenu(null)
    if (!source) return
    try {
      const copy = await createTask({
        title: `${source.title} (copy)`,
        description: source.description,
        tags: source.tags,
        dueDate: source.dueDate,
        isDoc: source.isDoc,
        urls: source.urls.map(({ url, label }) => ({ url, label })),
      })
      handleTaskCreated(copy)
      showToast('Task duplicated', 'success')
    } catch {
      showToast('Failed to duplicate task', 'error')
    }
  }

  async function handleContextMenuCopyMarkdown() {
    const task = tasks.find((t) => t.id === contextMenu?.taskId)
    setContextMenu(null)
    if (!task) return
    try {
      await navigator.clipboard.writeText(taskToMarkdown(task, tags))
      showToast('Copied as Markdown', 'success')
    } catch {
      showToast('Failed to copy', 'error')
    }
  }

  async function handleContextMenuDownload(format: 'md' | 'html') {
    const task = tasks.find((t) => t.id === contextMenu?.taskId)
    setContextMenu(null)
    if (!task) return
    try {
      await downloadTask(task, tags, format)
    } catch {
      showToast('Failed to download', 'error')
    }
  }

  async function handleContextMenuPrint() {
    const task = tasks.find((t) => t.id === contextMenu?.taskId)
    setContextMenu(null)
    if (!task) return
    try {
      await printTask(task, tags)
    } catch {
      showToast('Failed to print', 'error')
    }
  }

  function goToTab(t: TaskTab) {
    if (t === 'docs' && tab !== 'docs') setLastTaskTab(tab)
    setTab(t)
    setTagFilter([])
    if (selectedTaskId) setKeepPanelOpen(true)
    setSelectedTaskId(null)
    cancelSelectMode()
  }

  async function handleContextMenuToggleDoc() {
    const task = tasks.find((t) => t.id === contextMenu?.taskId)
    setContextMenu(null)
    if (!task) return
    try {
      handleTaskUpdated(await updateTask(task.id, { isDoc: !task.isDoc }))
    } catch {
      showToast('Failed to update task', 'error')
    }
  }

  async function handleContextMenuDueDate(dueDate: string | null) {
    if (!contextMenu) return
    const { taskId } = contextMenu
    setContextMenu(null)
    try {
      handleTaskUpdated(await updateTask(taskId, { dueDate }))
    } catch {
      showToast('Failed to update task', 'error')
    }
  }

  async function applyTaskAction(
    taskId: string,
    action: 'complete' | 'reopen' | 'archive' | 'unarchive' | 'delete',
  ) {
    try {
      if (action === 'delete') {
        await deleteTask(taskId)
        handleTaskDeleted(taskId)
      } else {
        const data =
          action === 'complete'
            ? { completed: true }
            : action === 'reopen'
              ? { completed: false }
              : action === 'archive'
                ? { archived: true }
                : { archived: false }
        const updated = await updateTask(taskId, data)
        handleTaskUpdated(updated)
      }
    } catch {
      showToast(action === 'delete' ? 'Failed to delete task' : 'Failed to update task', 'error')
    }
  }

  async function handleQuickAdd(e: React.FormEvent) {
    e.preventDefault()
    const { title, dueDate, tagIds, urls } = parseQuickAdd(quickTitle, undefined, tags)
    if (!title || isQuickAdding) return
    setIsQuickAdding(true)
    try {
      // Carries the active filter's tags, otherwise the new task would be hidden by it
      const task = await createTask({
        title,
        description: '',
        tags: [...new Set([...tagFilter, ...quickTags, ...tagIds])],
        dueDate,
        isDoc: tab === 'docs',
        urls,
      })
      setTasks((prev) => [task, ...prev])
      setSelectedTaskId(task.id)
      setQuickTitle('')
      setQuickTags([])
    } catch {
      showToast('Failed to create task', 'error')
    } finally {
      setIsQuickAdding(false)
    }
  }

  function handleTaskCardClick(taskId: string) {
    setActiveCardId(taskId)
    if (isSelectMode) {
      setSelectedIds((prev) => {
        const next = new Set(prev)
        if (next.has(taskId)) next.delete(taskId)
        else next.add(taskId)
        return next
      })
    } else {
      setSelectedTaskId(taskId === selectedTaskId ? null : taskId)
    }
  }

  function cancelSelectMode() {
    setIsSelectMode(false)
    setSelectedIds(new Set())
    setBulkConfirmDelete(false)
  }

  const allFilteredSelected =
    filteredTasks.length > 0 && filteredTasks.every((t) => selectedIds.has(t.id))

  function toggleSelectAll() {
    setSelectedIds(allFilteredSelected ? new Set() : new Set(filteredTasks.map((t) => t.id)))
  }

  async function handleBulkAction(
    action: 'complete' | 'reopen' | 'archive' | 'unarchive' | 'delete' | 'due',
    dueDate: string | null = null,
  ) {
    // A search can mix statuses: each action only takes the tasks it fits,
    // matching what the context menu offers per task
    const fits = {
      complete: ['active'],
      reopen: ['done'],
      archive: ['active', 'done'],
      unarchive: ['archived'],
      delete: ['active', 'done', 'archived', 'docs'],
      // Completed tasks show no due status, so only active ones are rescheduled
      due: ['active'],
    }[action]
    const ids = selectedTasks.filter((t) => fits.includes(taskStatus(t))).map((t) => t.id)
    const count = ids.length
    if (count === 0) return
    const noun = count === 1 ? 'task' : 'tasks'
    const verb = action === 'delete' ? 'Deleting' : 'Updating'
    const infinitive = action === 'delete' ? 'delete' : 'update'
    showToast(`${verb} ${count} ${noun}…`, 'loading')
    try {
      let failedIds: string[]
      if (action === 'delete') {
        const result = await deleteTasks(ids)
        failedIds = result.failedIds
        const succeededIds = new Set(result.succeededIds)
        for (const id of succeededIds) deletedIdsRef.current.add(id)
        setTasks((prev) => prev.filter((t) => !succeededIds.has(t.id)))
        if (selectedTaskId && succeededIds.has(selectedTaskId)) setSelectedTaskId(null)
      } else {
        const data =
          action === 'due'
            ? { dueDate }
            : action === 'complete'
              ? { completed: true }
              : action === 'reopen'
                ? { completed: false }
                : action === 'archive'
                  ? { archived: true }
                  : { archived: false }
        const result = await updateTasks(ids, data)
        failedIds = result.failedIds
        setTasks((prev) => prev.map((t) => result.succeeded.find((u) => u.id === t.id) ?? t))
      }

      const pastVerb = action === 'delete' ? 'Deleted' : 'Updated'
      if (failedIds.length === 0) {
        const inverse =
          action === 'complete'
            ? { completed: false as const }
            : action === 'archive'
              ? { archived: false as const }
              : null
        showToast(
          `${pastVerb} ${count} ${noun}`,
          'success',
          inverse ? () => undoStatusChange(ids, inverse) : undefined,
        )
        cancelSelectMode()
      } else if (failedIds.length === count) {
        showToast(`Failed to ${infinitive} ${count} ${noun}`, 'error')
      } else {
        const succeededCount = count - failedIds.length
        showToast(
          `${pastVerb} ${succeededCount} of ${count} ${noun} — ${failedIds.length} failed`,
          'error',
        )
        // Narrow the selection to just the failures so retrying the same action tries only them.
        setSelectedIds(new Set(failedIds))
      }
    } catch {
      showToast(`Failed to ${verb.toLowerCase()} ${count} ${noun}`, 'error')
    }
  }

  async function handleBulkAddTag(tagId: string) {
    setIsBulkTagOpen(false)
    const targets = selectedTasks.filter((t) => !t.tags.includes(tagId))
    if (targets.length === 0) return
    showToast(`Tagging ${targets.length} task${targets.length === 1 ? '' : 's'}…`, 'loading')
    try {
      const results = await Promise.allSettled(
        targets.map((t) => updateTask(t.id, { tags: [...t.tags, tagId] })),
      )
      const succeeded = results
        .filter((r): r is PromiseFulfilledResult<Task> => r.status === 'fulfilled')
        .map((r) => r.value)
      setTasks((prev) => prev.map((t) => succeeded.find((u) => u.id === t.id) ?? t))
      const failedCount = targets.length - succeeded.length
      if (failedCount === 0) {
        showToast(`Tagged ${targets.length} task${targets.length === 1 ? '' : 's'}`, 'success')
      } else {
        showToast(
          `Tagged ${succeeded.length} of ${targets.length} — ${failedCount} failed`,
          'error',
        )
      }
    } catch {
      showToast('Failed to tag tasks', 'error')
    }
  }

  async function handleBulkCopyMarkdown() {
    try {
      await navigator.clipboard.writeText(
        selectedTasks.map((t) => taskToMarkdown(t, tags)).join('\n\n'),
      )
      const n = selectedTasks.length
      showToast(`Copied ${n} task${n === 1 ? '' : 's'} as Markdown`, 'success')
    } catch {
      showToast('Failed to copy', 'error')
    }
  }

  const hasNoTasks = !isLoading && tasks.length === 0
  const isPanelOpen = selectedTask !== null || keepPanelOpen
  const compactCards = isPanelOpen
  const listClass = 'grid grid-cols-1 gap-1.5'

  return (
    <div className="bg-surface-900 flex h-screen flex-col overflow-hidden">
      <SessionExpiredBanner failure={toast?.kind === 'error' ? toast : null} />

      {/* Top bar */}
      <header className="border-surface-700 bg-surface-900 flex shrink-0 items-center gap-2 border-b px-[max(0.75rem,calc((100%-100rem)/2+0.75rem))] py-2.5 sm:gap-3">
        <div className="mr-1 flex items-center gap-2">
          <Logo size={22} />
          <h1 className="text-surface-100 text-base font-bold tracking-tight">Tickr</h1>
        </div>

        <div className="ml-auto flex items-center gap-2 sm:gap-3">
          {menuFeedback && (
            <span className="text-surface-500 hidden text-xs sm:inline">{menuFeedback}</span>
          )}

          <input
            ref={importInputRef}
            type="file"
            accept=".zip"
            className="hidden"
            onChange={handleImportFile}
          />

          <div
            role="group"
            aria-label="View"
            className="border-surface-600 flex h-8 items-center rounded-lg border p-0.5"
          >
            {(['tasks', 'docs'] as const).map((view) => {
              const isCurrent = (tab === 'docs') === (view === 'docs')
              return (
                <button
                  key={view}
                  onClick={() => {
                    if (!isCurrent) goToTab(view === 'docs' ? 'docs' : lastTaskTab)
                  }}
                  aria-pressed={isCurrent}
                  aria-label={view === 'docs' ? 'Docs' : 'Tasks'}
                  title={view === 'docs' ? 'Docs' : 'Tasks'}
                  className={`flex h-full items-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors ${
                    isCurrent
                      ? `text-surface-100 ${view === 'docs' ? 'bg-violet-400/15' : 'bg-sky-400/15'}`
                      : 'text-surface-400 hover:text-surface-100'
                  }`}
                >
                  {view === 'docs' ? (
                    <DocIcon className="text-violet-400" />
                  ) : (
                    <svg
                      className="text-sky-400"
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <rect x="3" y="3" width="18" height="18" rx="3" />
                      <polyline points="8 12 11 15 16 9" />
                    </svg>
                  )}
                  <span className="hidden sm:inline">{view === 'docs' ? 'Docs' : 'Tasks'}</span>
                </button>
              )
            })}
          </div>

          {/* Search */}
          {isSearchOpen ? (
            <div className="relative">
              <input
                ref={searchInputRef}
                type="text"
                autoFocus
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onBlur={() => {
                  if (!searchQuery) setIsSearchOpen(false)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setSearchQuery('')
                    setIsSearchOpen(false)
                  }
                }}
                placeholder={tab === 'docs' ? 'Search docs…' : 'Search tasks…'}
                className="border-surface-600 bg-surface-800 text-surface-100 placeholder-surface-500 focus:border-surface-400 h-8 w-28 rounded-lg border px-2.5 pr-7 text-sm focus:outline-none sm:w-44"
              />
              {searchQuery && (
                <button
                  onClick={() => {
                    setSearchQuery('')
                    searchInputRef.current?.focus()
                  }}
                  className="text-surface-500 hover:text-surface-200 absolute top-1/2 right-1.5 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded transition-colors"
                  title="Clear search"
                >
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              )}
            </div>
          ) : (
            <button
              onClick={() => setIsSearchOpen(true)}
              className="border-surface-600 text-surface-400 hover:border-surface-400 hover:text-surface-100 flex h-8 w-8 items-center justify-center rounded-lg border transition-colors"
              title="Search tasks"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
            </button>
          )}

          <button
            onClick={() => setIsShortcutsOpen(true)}
            className="border-surface-600 text-surface-400 hover:border-surface-400 hover:text-surface-100 hidden h-8 w-8 items-center justify-center rounded-lg border text-sm font-semibold transition-colors sm:flex"
            title="Keyboard shortcuts (?)"
          >
            ?
          </button>

          {/* ··· menu */}
          <div ref={menuRef} className="relative">
            <button
              onClick={() => setIsMenuOpen((o) => !o)}
              disabled={isExporting || pendingImportFile !== null}
              aria-haspopup="menu"
              aria-expanded={isMenuOpen}
              className="border-surface-600 text-surface-400 hover:border-surface-400 hover:text-surface-100 flex h-8 w-8 items-center justify-center rounded-lg border text-base font-bold tracking-widest transition-colors disabled:cursor-not-allowed disabled:opacity-50"
              title="More options"
            >
              ···
            </button>

            {isMenuOpen && (
              <div
                role="menu"
                className="border-surface-700 bg-surface-800 absolute top-full right-0 z-20 mt-1 w-48 rounded-lg border py-1 shadow-xl"
              >
                <button
                  role="menuitem"
                  onClick={() => {
                    setIsMenuOpen(false)
                    setIsTagsOpen(true)
                  }}
                  className="text-surface-300 hover:bg-surface-700 hover:text-surface-100 flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-sm transition-colors"
                >
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
                    <line x1="7" y1="7" x2="7.01" y2="7" />
                  </svg>
                  Tags
                </button>

                <div className="border-surface-700 my-1 border-t" />

                <button
                  role="menuitem"
                  onClick={() => handleExport('json')}
                  className="text-surface-300 hover:bg-surface-700 hover:text-surface-100 flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-sm transition-colors"
                >
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                    <polyline points="7 10 12 15 17 10" />
                    <line x1="12" y1="15" x2="12" y2="3" />
                  </svg>
                  Export as JSON
                </button>
                <button
                  role="menuitem"
                  onClick={() => handleExport('csv')}
                  className="text-surface-300 hover:bg-surface-700 hover:text-surface-100 flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-sm transition-colors"
                >
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                    <polyline points="7 10 12 15 17 10" />
                    <line x1="12" y1="15" x2="12" y2="3" />
                  </svg>
                  Export as CSV
                </button>

                <div className="border-surface-700 my-1 border-t" />

                <button
                  role="menuitem"
                  onClick={() => {
                    setIsMenuOpen(false)
                    importInputRef.current?.click()
                  }}
                  className="text-surface-300 hover:bg-surface-700 hover:text-surface-100 flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-sm transition-colors"
                >
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                    <polyline points="17 8 12 3 7 8" />
                    <line x1="12" y1="3" x2="12" y2="15" />
                  </svg>
                  Import
                </button>

                {/* proxy.ts handles the POST */}
                {!isLoopbackHost(window.location.host) && (
                  <form role="none" method="post" action="/logout">
                    <div className="border-surface-700 my-1 border-t" />
                    <button
                      type="submit"
                      role="menuitem"
                      className="text-surface-300 hover:bg-surface-700 hover:text-surface-100 flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-sm transition-colors"
                    >
                      <svg
                        width="13"
                        height="13"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                        <polyline points="16 17 21 12 16 7" />
                        <line x1="21" y1="12" x2="9" y2="12" />
                      </svg>
                      Log out
                    </button>
                  </form>
                )}
              </div>
            )}
          </div>

          <button
            onClick={() => setIsCreateOpen(true)}
            aria-label={tab === 'docs' ? 'New Doc' : 'New Task'}
            className="bg-primary-600 text-surface-900 hover:bg-primary-500 flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors"
          >
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M12 5v14M5 12h14" />
            </svg>
            <span className="hidden sm:inline">{tab === 'docs' ? 'New Doc' : 'New Task'}</span>
          </button>
        </div>
      </header>

      {/* Body */}
      <div className="mx-auto flex min-h-0 w-full max-w-400 flex-1">
        {/* Task list */}
        <div
          className={`border-surface-700 flex shrink-0 flex-col ${
            selectedTask
              ? isSidebarCollapsed
                ? 'hidden'
                : 'hidden border-r md:flex md:w-100'
              : isPanelOpen
                ? 'flex w-full md:w-100 md:border-r'
                : 'flex w-full'
          }`}
        >
          {isSelectMode ? (
            <div className="flex min-h-12 flex-col justify-center gap-1.5 px-3 py-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <span className="text-surface-300 text-xs font-medium">
                    {selectedTasks.length} selected
                  </span>
                  <button
                    onClick={toggleSelectAll}
                    className="text-accent-500 hover:text-accent-400 text-xs transition-colors"
                  >
                    {allFilteredSelected ? 'Deselect all' : 'Select all'}
                  </button>
                  {tagFilter.length > 0 && (
                    <span className="text-surface-500 truncate text-xs">
                      Filtered by{' '}
                      {tagFilter.map((id) => tags.find((t) => t.id === id)?.label).join(' + ')}
                    </span>
                  )}
                </div>
                <button
                  onClick={cancelSelectMode}
                  className="text-surface-400 hover:text-surface-100 text-xs transition-colors"
                >
                  Cancel
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <div ref={bulkTagMenuRef} className="relative flex">
                  <button
                    onClick={() => setIsBulkTagOpen((o) => !o)}
                    disabled={selectedTasks.length === 0}
                    aria-haspopup="menu"
                    aria-expanded={isBulkTagOpen}
                    className="text-surface-300 hover:text-surface-100 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Tag
                  </button>
                  {isBulkTagOpen && (
                    <div
                      role="menu"
                      className="border-surface-700 bg-surface-800 absolute top-full left-0 z-20 mt-1 w-44 rounded-lg border p-1.5 shadow-xl"
                    >
                      {tags.length === 0 ? (
                        <p className="text-surface-500 px-1.5 py-1 text-xs">No tags yet</p>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {tags.map((tag) => (
                            <button
                              key={tag.id}
                              role="menuitem"
                              onClick={() => handleBulkAddTag(tag.id)}
                              className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium transition-transform hover:scale-105 ${tag.color}`}
                            >
                              {tag.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
                <button
                  onClick={handleBulkCopyMarkdown}
                  disabled={selectedTasks.length === 0}
                  title="Copy the selected tasks as Markdown"
                  className="text-surface-300 hover:text-surface-100 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Copy
                </button>
                {bulkStatuses.has('active') && (
                  <select
                    aria-label="Set due date"
                    value=""
                    disabled={selectedTasks.length === 0}
                    onChange={(e) => {
                      const v = e.target.value as 'tomorrow' | 'next-monday' | 'clear'
                      handleBulkAction('due', v === 'clear' ? null : quickDueDate(v))
                    }}
                    className="text-surface-300 hover:text-surface-100 [&>option]:bg-surface-800 field-sizing-content cursor-pointer appearance-none bg-transparent text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <option value="" disabled>
                      Due…
                    </option>
                    <option value="tomorrow">Tomorrow</option>
                    <option value="next-monday">Next Monday</option>
                    <option value="clear">Clear due date</option>
                  </select>
                )}
                {bulkStatuses.has('active') && (
                  <button
                    onClick={() => handleBulkAction('complete')}
                    disabled={selectedTasks.length === 0}
                    className="text-surface-300 hover:text-surface-100 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Complete
                  </button>
                )}
                {bulkStatuses.has('done') && (
                  <button
                    onClick={() => handleBulkAction('reopen')}
                    disabled={selectedTasks.length === 0}
                    className="text-surface-300 hover:text-surface-100 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Reopen
                  </button>
                )}
                {(bulkStatuses.has('active') || bulkStatuses.has('done')) && (
                  <button
                    onClick={() => handleBulkAction('archive')}
                    disabled={selectedTasks.length === 0}
                    className="text-surface-300 hover:text-surface-100 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Archive
                  </button>
                )}
                {bulkStatuses.has('archived') && (
                  <button
                    onClick={() => handleBulkAction('unarchive')}
                    disabled={selectedTasks.length === 0}
                    className="text-surface-300 hover:text-surface-100 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Unarchive
                  </button>
                )}
                {bulkConfirmDelete ? (
                  <button
                    onClick={() => handleBulkAction('delete')}
                    disabled={selectedTasks.length === 0}
                    className="text-xs text-red-400 transition-colors hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Confirm Delete?
                  </button>
                ) : (
                  <button
                    onClick={() => setBulkConfirmDelete(true)}
                    disabled={selectedTasks.length === 0}
                    className="text-xs text-red-400 transition-colors hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Delete
                  </button>
                )}
              </div>
            </div>
          ) : (
            <>
              <div className="flex h-12 items-center px-3">
                {tab === 'docs' ? (
                  <div className="flex h-7 items-center gap-1.5 rounded-full bg-violet-400/15 px-3 text-xs font-medium">
                    <DocIcon className="text-violet-400" />
                    <span className="text-surface-100">Docs</span>
                    {!isLoading && (
                      <span className="text-surface-500 font-normal">{tabCounts.docs}</span>
                    )}
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5">
                    {(['active', 'done', 'archived'] as const).map((t) => (
                      <button
                        key={t}
                        onClick={() => goToTab(t)}
                        aria-current={tab === t ? 'page' : undefined}
                        title={TAB_LABELS[t]}
                        className={`flex h-7 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors ${
                          tab === t
                            ? `text-surface-100 ${TAB_STYLE[t].current}`
                            : 'bg-surface-800 text-surface-400 hover:bg-surface-700 hover:text-surface-200'
                        }`}
                      >
                        <TabIcon tab={t} />
                        {/* Icon-only beside an open task: the narrow list can't fit the labels */}
                        <span className={compactCards ? 'sr-only' : ''}>{TAB_LABELS[t]}</span>
                        {!isLoading && (
                          <span className={compactCards ? '' : 'text-surface-500 font-normal'}>
                            {tabCounts[t]}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
                <div className="ml-auto flex items-center gap-3 pl-3">
                  {tab === 'active' && !isSearching && (
                    <button
                      onClick={() => setSortByDue((v) => !v)}
                      aria-pressed={sortByDue}
                      title={sortByDue ? 'Sorted by due date' : 'Sorted manually (drag to reorder)'}
                      aria-label={`Sort: ${sortByDue ? 'Due date' : 'Manual'}`}
                      className="text-surface-400 hover:text-surface-100 flex items-center gap-1 text-xs whitespace-nowrap transition-colors"
                    >
                      <svg
                        width="12"
                        height="12"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M7 4v16M3 8l4-4 4 4M17 20V4M21 16l-4 4-4-4" />
                      </svg>
                      {sortByDue ? 'Due' : 'Manual'}
                    </button>
                  )}
                  {!isLoading && filteredTasks.length > 0 && (
                    <button
                      onClick={() => {
                        setIsSelectMode(true)
                        setSelectedTaskId(null)
                        setKeepPanelOpen(false)
                      }}
                      className="text-surface-400 hover:text-surface-100 text-xs transition-colors"
                    >
                      Select
                    </button>
                  )}
                </div>
              </div>
            </>
          )}

          {/* key: each tab starts at the top instead of inheriting the last tab's scroll */}
          <div key={tab} className="flex-1 overflow-y-auto p-3">
            {(tab === 'active' || tab === 'docs') &&
              !isSearching &&
              !isSelectMode &&
              !isLoading &&
              !hasNoTasks && (
                <form
                  onSubmit={handleQuickAdd}
                  onFocus={() => setIsQuickFocused(true)}
                  onBlur={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget)) setIsQuickFocused(false)
                  }}
                  className="mb-3"
                >
                  <textarea
                    rows={1}
                    value={quickTitle}
                    onChange={(e) => setQuickTitle(e.target.value.replace(/\s*\n\s*/g, ' '))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        e.currentTarget.form?.requestSubmit()
                      }
                      if (e.key === 'Escape') {
                        setQuickTitle('')
                        setQuickTags([])
                        e.currentTarget.blur()
                      }
                    }}
                    readOnly={isQuickAdding}
                    aria-label="Quick add task"
                    placeholder={
                      tab === 'docs'
                        ? 'Add a doc and press Enter… (end with #tag to tag it, a URL to link it)'
                        : 'Add a task and press Enter… (end with !fri to set a due date, #tag to tag it, a URL to link it)'
                    }
                    className={`border-surface-700 bg-surface-800 text-surface-100 placeholder-surface-500 focus:border-surface-400 block w-full resize-none rounded-lg border px-3 text-sm focus:outline-none ${
                      isQuickFocused
                        ? 'field-sizing-content min-h-16 py-2.5'
                        : 'h-[38px] truncate py-2 whitespace-nowrap'
                    }`}
                  />
                  {(isQuickFocused || quickTags.length > 0) && (
                    // Keeps focus in the textarea when a chip is clicked, so typing can go on
                    <div
                      className="mt-2"
                      onMouseDown={(e) => {
                        if (!(e.target instanceof HTMLInputElement)) e.preventDefault()
                      }}
                    >
                      <TagSelector
                        tags={tags}
                        selected={quickTags}
                        onChange={setQuickTags}
                        onTagCreated={handleTagCreated}
                        collapsible
                      />
                    </div>
                  )}
                </form>
              )}
            {(filterTags.length > 0 ||
              standupSummary ||
              isSearching ||
              dueCount > 0 ||
              dueOnly) && (
              <div className="mb-3 flex items-center gap-3">
                <div
                  className={`flex min-w-0 flex-1 items-center gap-1.5 ${
                    compactCards ? '[scrollbar-width:none] overflow-x-auto' : 'flex-wrap'
                  }`}
                >
                  {(dueCount > 0 || dueOnly) && (
                    <button
                      onClick={() => setDueFilter((v) => !v)}
                      aria-pressed={dueOnly}
                      title="Show only overdue tasks and tasks due today"
                      className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                        dueOnly
                          ? 'border-red-500 bg-red-950 text-red-300'
                          : 'border-surface-600 text-surface-400 hover:border-surface-400 hover:text-surface-200'
                      }`}
                    >
                      Due today / overdue
                      <span className="ml-1 opacity-60">{dueCount}</span>
                    </button>
                  )}
                  {filterTags.map((tag) => (
                    <button
                      key={tag.id}
                      onClick={() =>
                        setTagFilter((f) =>
                          f.includes(tag.id) ? f.filter((id) => id !== tag.id) : [...f, tag.id],
                        )
                      }
                      aria-pressed={tagFilter.includes(tag.id)}
                      className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                        tagFilter.includes(tag.id)
                          ? tag.color
                          : 'border-surface-600 text-surface-400 hover:border-surface-400 hover:text-surface-200'
                      }`}
                    >
                      {tag.label}
                      <span className="ml-1 opacity-60">
                        {tabTasks.filter((t) => t.tags.includes(tag.id)).length}
                      </span>
                    </button>
                  ))}
                </div>
                {isSearching && (
                  <span className="text-surface-500 shrink-0 text-xs">
                    {filteredTasks.length} {filteredTasks.length === 1 ? 'result' : 'results'}
                  </span>
                )}
                {standupSummary && (
                  <button
                    onClick={handleCopyStandup}
                    title="Copy tasks completed in the last 7 days, with their MR/PR links, as Markdown"
                    className="text-surface-400 hover:text-surface-100 shrink-0 text-xs transition-colors"
                  >
                    {standupCopied ? 'Copied!' : 'Copy last 7 days'}
                  </button>
                )}
              </div>
            )}
            {loadError ? (
              <div
                role="alert"
                className="text-surface-500 flex h-full flex-col items-center justify-center gap-3"
              >
                <p className="text-sm">Couldn&apos;t load tasks. Check the database connection.</p>
                <button
                  onClick={() => window.location.reload()}
                  className="text-accent-500 hover:text-accent-400 text-sm transition-colors"
                >
                  Retry
                </button>
              </div>
            ) : isLoading ? (
              <div className={listClass}>
                {Array.from({ length: 6 }).map((_, i) => (
                  <div
                    key={i}
                    className="border-surface-700 bg-surface-800 animate-pulse rounded-lg border p-3"
                  >
                    <div className="bg-surface-700 h-3.5 w-3/4 rounded" />
                    <div className="bg-surface-700 mt-2.5 h-2.5 w-1/2 rounded" />
                  </div>
                ))}
              </div>
            ) : hasNoTasks ? (
              <div className="text-surface-500 flex h-full flex-col items-center justify-center gap-3">
                <p className="text-sm">No tasks yet</p>
                <button
                  onClick={() => setIsCreateOpen(true)}
                  className="text-accent-500 hover:text-accent-400 text-sm transition-colors"
                >
                  Create your first task →
                </button>
              </div>
            ) : filteredTasks.length === 0 ? (
              <div className="text-surface-500 flex h-32 items-center justify-center">
                <p className="text-sm">
                  {query
                    ? 'No tasks match your search'
                    : dueOnly
                      ? 'No overdue or due-today tasks'
                      : tagFilter.length > 0
                        ? `No tasks with ${tagFilter.length > 1 ? 'all these tags' : 'this tag'}`
                        : tab === 'done'
                          ? 'No completed tasks yet'
                          : tab === 'archived'
                            ? 'No archived tasks'
                            : tab === 'docs'
                              ? 'No docs yet'
                              : 'No active tasks'}
                </p>
              </div>
            ) : tab === 'active' &&
              !isSearching &&
              tagFilter.length === 0 &&
              !dueOnly &&
              !sortByDue ? (
              <div data-task-grid className={listClass}>
                {filteredTasks.map((task, i) => (
                  <div
                    key={task.id}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = 'move'
                      handleDragStart(i)
                    }}
                    onDragOver={(e) => handleDragOver(e, i)}
                    onDrop={handleDrop}
                    onDragEnd={handleDragEnd}
                    className={`relative ${dragSrcIdx === i ? 'opacity-40' : ''}`}
                  >
                    {dragSrcIdx !== null &&
                      dragOverIdx === i &&
                      dragSrcIdx !== i &&
                      dragOverIdx !== dragSrcIdx + 1 && (
                        <div className="bg-accent-500 absolute inset-x-0 -top-1 h-0.5 rounded-full" />
                      )}
                    <TaskCard
                      ref={(el) => {
                        if (el) cardRefs.current.set(task.id, el)
                        else cardRefs.current.delete(task.id)
                      }}
                      task={task}
                      tags={tags}
                      isSelected={task.id === selectedTaskId}
                      onClick={() => handleTaskCardClick(task.id)}
                      onContextMenu={(e) => handleContextMenu(e, task.id)}
                      onKeyDown={(e) => handleCardKeyDown(e, i, task)}
                      selectMode={isSelectMode}
                      checked={selectedIds.has(task.id)}
                      tabIndex={task.id === rovingCardId ? 0 : -1}
                      compact={compactCards}
                      onToggleComplete={
                        isSelectMode ? undefined : () => applyTaskAction(task.id, 'complete')
                      }
                    />
                  </div>
                ))}
                <div
                  className="col-span-full h-4"
                  onDragOver={(e) => handleDragOver(e, filteredTasks.length)}
                  onDrop={handleDrop}
                >
                  {dragSrcIdx !== null &&
                    dragOverIdx === filteredTasks.length &&
                    dragOverIdx !== dragSrcIdx + 1 && (
                      <div className="bg-accent-500 h-0.5 rounded-full" />
                    )}
                </div>
              </div>
            ) : (
              <div data-task-grid className={listClass}>
                {filteredTasks.map((task, i) => {
                  const group = taskGroup.get(task.id) ?? null
                  const startsGroup =
                    group !== null && (i === 0 || taskGroup.get(filteredTasks[i - 1].id) !== group)
                  const groupTasks = startsGroup ? (groupMembers.get(group) ?? []) : []
                  const groupSelected = groupTasks.every((t) => selectedIds.has(t.id))
                  return (
                    <Fragment key={task.id}>
                      {startsGroup && (
                        <h3 className="text-surface-500 col-span-full pt-2 text-xs font-medium first:pt-0">
                          <label
                            className={`inline-flex items-center gap-2 ${isSelectMode ? 'cursor-pointer' : ''}`}
                          >
                            {isSelectMode && (
                              <input
                                type="checkbox"
                                checked={groupSelected}
                                aria-label={`Select all in ${group}`}
                                onChange={() =>
                                  setSelectedIds((prev) => {
                                    const next = new Set(prev)
                                    for (const t of groupTasks) {
                                      if (groupSelected) next.delete(t.id)
                                      else next.add(t.id)
                                    }
                                    return next
                                  })
                                }
                                className="accent-accent-500 h-3.5 w-3.5 cursor-pointer"
                              />
                            )}
                            <span>
                              {group}
                              {tab === 'done' && (
                                <span className="font-normal">
                                  {' · '}
                                  {doneSummary(groupTasks)}
                                </span>
                              )}
                            </span>
                          </label>
                          {tab === 'done' && !isSelectMode && (
                            <button
                              onClick={() => handleCopyWeek(group, groupTasks)}
                              aria-label={`Copy ${group.toLowerCase()} as a list`}
                              title="Copy as a list with MR/PR links"
                              className="text-surface-500 hover:text-surface-200 ml-2 font-normal transition-colors"
                            >
                              Copy
                            </button>
                          )}
                        </h3>
                      )}
                      <TaskCard
                        ref={(el) => {
                          if (el) cardRefs.current.set(task.id, el)
                          else cardRefs.current.delete(task.id)
                        }}
                        task={task}
                        tags={tags}
                        isSelected={task.id === selectedTaskId}
                        onClick={() => handleTaskCardClick(task.id)}
                        onContextMenu={(e) => handleContextMenu(e, task.id)}
                        onKeyDown={(e) => handleCardKeyDown(e, i, task)}
                        selectMode={isSelectMode}
                        checked={selectedIds.has(task.id)}
                        tabIndex={task.id === rovingCardId ? 0 : -1}
                        showStatus={isSearching}
                        compact={compactCards}
                        onToggleComplete={
                          isSelectMode || task.archived || task.isDoc
                            ? undefined
                            : () => applyTaskAction(task.id, task.completed ? 'reopen' : 'complete')
                        }
                      />
                    </Fragment>
                  )
                })}
              </div>
            )}
          </div>
        </div>

        {/* Task detail panel */}
        {selectedTask && (
          <div className="min-w-0 flex-1 overflow-hidden">
            <TaskDetail
              key={selectedTask.id}
              task={selectedTask}
              tags={tags}
              allTasks={tasks}
              onUpdate={handleTaskUpdated}
              onDelete={handleTaskDeleted}
              onClose={() => {
                setSelectedTaskId(null)
                setKeepPanelOpen(false)
              }}
              onTagCreated={handleTagCreated}
              onSelectTask={setSelectedTaskId}
              onError={(message) => showToast(message, 'error')}
              wasDeleted={(id) => deletedIdsRef.current.has(id)}
              isSidebarCollapsed={isSidebarCollapsed}
              onToggleSidebar={() => setIsSidebarCollapsed((c) => !c)}
            />
          </div>
        )}
        {!selectedTask && keepPanelOpen && (
          <div className="hidden min-w-0 flex-1 flex-col md:flex">
            <div className="flex h-12 shrink-0 items-center justify-end px-3">
              <button
                onClick={() => setKeepPanelOpen(false)}
                className="text-surface-400 hover:bg-surface-800 hover:text-surface-100 flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors"
              >
                <CloseIcon />
                Close
              </button>
            </div>
            <p className="text-surface-500 flex flex-1 items-center justify-center pb-12 text-sm">
              Select {tab === 'docs' ? 'a doc' : 'a task'} to see its details
            </p>
          </div>
        )}
      </div>

      {isCreateOpen && (
        <CreateTaskModal
          tags={tags}
          onCreated={handleTaskCreated}
          onClose={() => setIsCreateOpen(false)}
          onTagCreated={handleTagCreated}
          isDoc={tab === 'docs'}
        />
      )}

      {isTagsOpen && (
        <TagManagementModal
          tags={tags}
          usage={tagUsage}
          onClose={() => setIsTagsOpen(false)}
          onTagUpdated={handleTagUpdated}
          onTagDeleted={handleTagDeleted}
        />
      )}

      {pendingImportFile && (
        <ImportModal
          file={pendingImportFile}
          onClose={() => setPendingImportFile(null)}
          onImported={handleImported}
        />
      )}

      {isShortcutsOpen && <ShortcutsModal onClose={() => setIsShortcutsOpen(false)} />}

      {isPaletteOpen && (
        <CommandPalette
          tasks={tasks}
          onClose={() => setIsPaletteOpen(false)}
          onNewTask={() => {
            if (tab === 'docs') goToTab(lastTaskTab)
            setIsCreateOpen(true)
          }}
          onNewDoc={() => {
            goToTab('docs')
            setIsCreateOpen(true)
          }}
          onOpenSearch={() => setIsSearchOpen(true)}
          onOpenTags={() => setIsTagsOpen(true)}
          onExport={handleExport}
          onImport={() => importInputRef.current?.click()}
          onOpenShortcuts={() => setIsShortcutsOpen(true)}
          onSelectTask={setSelectedTaskId}
          sortByDue={sortByDue}
          onToggleSortByDue={() => setSortByDue((v) => !v)}
          onCopyLast7Days={() => {
            const summary = doneLastWeekSummary(tasks)
            if (!summary) return showToast('Nothing completed in the last 7 days', 'error')
            navigator.clipboard.writeText(summary).then(
              () => showToast('Copied last 7 days', 'success'),
              () => showToast('Failed to copy', 'error'),
            )
          }}
          onGoToTab={goToTab}
        />
      )}

      {toast && (
        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          onTransitionEnd={() => {
            if (toastClosing) setToast(null)
          }}
          className={`fixed right-4 bottom-4 z-50 flex items-center gap-2 rounded-lg px-3.5 py-2.5 text-sm shadow-xl transition-all duration-200 ease-out starting:translate-y-2 starting:opacity-0 ${
            toastClosing ? 'translate-y-2 opacity-0' : 'translate-y-0 opacity-100'
          } ${
            toast.kind === 'error'
              ? 'bg-red-600 text-white'
              : 'border-surface-700 bg-surface-800 text-surface-100 border'
          }`}
        >
          {toast.kind === 'loading' && (
            <span className="border-surface-500 border-t-accent-500 h-3.5 w-3.5 animate-spin rounded-full border-2" />
          )}
          {toast.kind === 'success' && <span className="text-emerald-400">✓</span>}
          {toast.kind === 'error' && <span>⚠</span>}
          <span>{toast.message}</span>
          {toast.undo && (
            <button
              onClick={() => {
                const undo = toast.undo!
                setToastClosing(true)
                undo()
              }}
              className="text-accent-500 hover:text-accent-400 ml-1 font-medium transition-colors"
            >
              Undo
            </button>
          )}
        </div>
      )}

      {contextMenu && (
        <TaskContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          tab={contextTask ? taskStatus(contextTask) : tab}
          onComplete={() => handleContextMenuAction('complete')}
          onReopen={() => handleContextMenuAction('reopen')}
          onArchive={() => handleContextMenuAction('archive')}
          onUnarchive={() => handleContextMenuAction('unarchive')}
          onDelete={() => handleContextMenuAction('delete')}
          onDuplicate={handleContextMenuDuplicate}
          onCopyMarkdown={handleContextMenuCopyMarkdown}
          onDownload={handleContextMenuDownload}
          onPrint={handleContextMenuPrint}
          onToggleDoc={handleContextMenuToggleDoc}
          onClose={() => setContextMenu(null)}
          onSetDueDate={handleContextMenuDueDate}
          hasDueDate={!!contextTask?.dueDate}
        />
      )}
    </div>
  )
}
