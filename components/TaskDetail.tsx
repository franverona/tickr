'use client'

import { useState, useRef, useEffect, useMemo } from 'react'
import type { Tag, Task } from '@/lib/types'
import {
  updateTask,
  deleteTask,
  addTaskUrl,
  deleteTaskUrl,
  updateTaskUrl,
  setTaskUrlStatus,
} from '@/app/actions'
import { LinkStatusIcon, linkStatusLabel, nextLinkStatus } from './LinkStatusIcon'
import TagSelector from './TagSelector'
import ConfirmModal from './ConfirmModal'
import {
  MDEditor,
  MDPreview,
  MarkdownLink,
  makeImageHandlers,
  replaceImageWidth,
  remarkOutlineList,
} from './MdEditor'
import { remarkChecklistLines, toggleChecklistLine } from '@/lib/checklist'
import { sanitizeMarkdown } from '@/lib/markdown-sanitize'
import { searchEmojis } from '@/lib/emojis'
import { stripUploadPlaceholders } from '@/lib/paste-utils'
import { searchSnippets, type Snippet } from '@/lib/snippets'
import { daysBetween, formatTimestamp, getDueStatus } from '@/lib/dates'
import { isReviewLink } from '@/lib/standup'
import { suggestLabel } from '@/lib/suggestLabel'
import DocIcon from './DocIcon'

interface TaskDetailProps {
  task: Task
  tags: Tag[]
  allTasks: Task[]
  onUpdate: (task: Task) => void
  onDelete: (id: string) => void
  onClose: () => void
  onTagCreated: (tag: Tag) => void
  onSelectTask: (id: string) => void
  onError: (message: string) => void
  // Deleted from outside the panel (context menu, bulk bar), so the unmount flush skips it
  wasDeleted: (id: string) => boolean
  isSidebarCollapsed: boolean
  onToggleSidebar: () => void
}

// Uses a detached anchor because the preview's click handler opens every in-tree <a> in a new tab
function DownloadImageButton({ src }: { src: unknown }) {
  if (typeof src !== 'string') return null
  return (
    <button
      type="button"
      title="Download image"
      aria-label="Download image"
      onClick={(e) => {
        e.stopPropagation()
        const a = document.createElement('a')
        a.href = src
        const name = new URL(src, location.href).pathname.split('/').pop() ?? ''
        try {
          a.download = decodeURIComponent(name)
        } catch {
          a.download = name // malformed escape like "100%.png"
        }
        // Browsers ignore `download` cross-origin and navigate instead, so not in this tab
        a.target = '_blank'
        a.rel = 'noopener'
        a.click()
      }}
      className="bg-surface-900/80 absolute top-1 right-1 flex h-6 w-6 items-center justify-center rounded-md opacity-0 ring-1 ring-white/20 transition-opacity group-hover/img:opacity-100 focus-visible:opacity-100"
    >
      <svg
        width="12"
        height="12"
        viewBox="0 0 12 12"
        fill="none"
        stroke="white"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M6 1v7M3 5l3 3 3-3M1.5 11h9" />
      </svg>
    </button>
  )
}

function DownloadableImg({ src, alt, width, title }: React.ComponentPropsWithoutRef<'img'>) {
  return (
    <span className="group/img relative inline-block max-w-full">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt={alt ?? ''} width={width} title={title} />
      <DownloadImageButton src={src} />
    </span>
  )
}

function createResizableMedia(tag: 'img' | 'video', onResize: (src: string, w: number) => void) {
  return function ResizableMedia({
    src: rawSrc,
    alt,
    width,
  }: {
    src?: unknown
    alt?: string
    width?: number | string
  }) {
    // Markdown only produces string srcs
    const src = typeof rawSrc === 'string' ? rawSrc : undefined
    const [displayWidth, setDisplayWidth] = useState<number | undefined>(
      typeof width === 'number'
        ? width
        : typeof width === 'string'
          ? parseInt(width) || undefined
          : undefined,
    )
    const imgRef = useRef<HTMLImageElement & HTMLVideoElement>(null)
    const dragState = useRef<{ startX: number; startWidth: number } | null>(null)

    function onHandleMouseDown(e: React.MouseEvent) {
      e.preventDefault()
      e.stopPropagation()
      dragState.current = {
        startX: e.clientX,
        startWidth: imgRef.current?.offsetWidth ?? displayWidth ?? 300,
      }

      function onMouseMove(ev: MouseEvent) {
        if (!dragState.current) return
        const w = Math.max(50, dragState.current.startWidth + ev.clientX - dragState.current.startX)
        setDisplayWidth(w)
      }

      function onMouseUp(ev: MouseEvent) {
        if (!dragState.current) return
        const w = Math.max(50, dragState.current.startWidth + ev.clientX - dragState.current.startX)
        dragState.current = null
        setDisplayWidth(w)
        if (typeof src === 'string') onResize(src, w)
        document.removeEventListener('mousemove', onMouseMove)
        document.removeEventListener('mouseup', onMouseUp)
      }

      document.addEventListener('mousemove', onMouseMove)
      document.addEventListener('mouseup', onMouseUp)
    }

    const style = { width: displayWidth ? `${displayWidth}px` : undefined, maxWidth: '100%' }

    return (
      <span className="group/img relative inline-block max-w-full">
        {tag === 'video' ? (
          <video ref={imgRef} src={src} controls style={style} />
        ) : (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img ref={imgRef} src={src} alt={alt ?? ''} style={style} />
            <DownloadImageButton src={src} />
          </>
        )}
        <span
          data-resize-handle="true"
          // Top-right on videos so it doesn't cover the native controls bar
          className={`bg-surface-900/80 absolute right-0 flex h-6 w-6 cursor-se-resize items-center justify-center opacity-0 ring-1 ring-white/20 transition-opacity group-hover/img:opacity-100 ${tag === 'video' ? 'top-0 rounded-bl-md' : 'bottom-0 rounded-tl-md'}`}
          onMouseDown={onHandleMouseDown}
          title="Drag to resize"
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 12 12"
            fill="none"
            stroke="white"
            strokeWidth="1.5"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M11 1L1 11M11 5L5 11M11 9L9 11" />
          </svg>
        </span>
      </span>
    )
  }
}

// Links skip the sanitizer, so other schemes (javascript:, vscode:) render as plain text
const SAFE_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])
function safeLinkHref(url: string): string | undefined {
  try {
    return SAFE_LINK_PROTOCOLS.has(new URL(url).protocol) ? url : undefined
  } catch {
    return undefined
  }
}

function ProviderIcon({ url }: { url: string }) {
  let hostname = ''
  try {
    hostname = new URL(url).hostname.toLowerCase()
  } catch {}

  if (hostname.includes('gitlab'))
    return (
      <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0" fill="#FC6D26" aria-label="GitLab">
        <path d="M23.955 13.587l-1.342-4.135-2.664-8.189c-.135-.403-.701-.403-.837 0l-2.664 8.189H7.552L4.888 1.263c-.135-.403-.701-.403-.836 0L1.387 9.452.044 13.587c-.121.371.014.782.331 1.023L12 23.053l11.625-8.443c.318-.241.452-.652.33-1.023" />
      </svg>
    )
  if (hostname.includes('atlassian') || hostname.includes('jira'))
    return (
      <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0" fill="#0052CC" aria-label="Jira">
        <path d="M11.571 11.513H0a5.218 5.218 0 005.232 5.215h2.13v2.057A5.215 5.215 0 0012.575 24V12.518a1.005 1.005 0 00-1.004-1.005zm5.723-5.756H5.736a5.215 5.215 0 005.215 5.214h2.129v2.058a5.215 5.215 0 005.215 5.214V6.758a1.004 1.004 0 00-1.001-1.001zM23.016 0H11.445a5.215 5.215 0 005.215 5.215h2.129v2.057A5.215 5.215 0 0024 12.486V1.005A1.005 1.005 0 0023.016 0z" />
      </svg>
    )
  if (hostname.includes('github'))
    return (
      <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0" fill="#e6edf3" aria-label="GitHub">
        <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
      </svg>
    )
  if (hostname.includes('figma'))
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 200 300"
        className="h-4 w-auto shrink-0"
        aria-label="Figma"
      >
        <path
          fill="#0acf83"
          d="M50 300c27.6 0 50-22.4 50-50v-50H50c-27.6 0-50 22.4-50 50s22.4 50 50 50z"
        />
        <path fill="#a259ff" d="M0 150c0-27.6 22.4-50 50-50h50v100H50c-27.6 0-50-22.4-50-50z" />
        <path fill="#f24e1e" d="M0 50C0 22.4 22.4 0 50 0h50v100H50C22.4 100 0 77.6 0 50z" />
        <path fill="#ff7262" d="M100 0h50c27.6 0 50 22.4 50 50s-22.4 50-50 50h-50V0z" />
        <path
          fill="#1abcfe"
          d="M200 150c0 27.6-22.4 50-50 50s-50-22.4-50-50 22.4-50 50-50 50 22.4 50 50z"
        />
      </svg>
    )
  return (
    <svg
      viewBox="0 0 20 20"
      fill="currentColor"
      className="text-surface-500 h-3.5 w-3.5 shrink-0"
      aria-hidden="true"
    >
      <path d="M11 3a1 1 0 100 2h2.586l-6.293 6.293a1 1 0 101.414 1.414L15 6.414V9a1 1 0 102 0V4a1 1 0 00-1-1h-5z" />
      <path d="M5 5a2 2 0 00-2 2v8a2 2 0 002 2h8a2 2 0 002-2v-3a1 1 0 10-2 0v3H5V7h3a1 1 0 000-2H5z" />
    </svg>
  )
}

function ScrollableTable({ children, ...props }: React.ComponentPropsWithoutRef<'table'>) {
  return (
    <div className="overflow-x-auto">
      <table {...props}>{children}</table>
    </div>
  )
}

function SavingSpinner() {
  return (
    <span className="border-surface-500 border-t-accent-500 inline-block h-3 w-3 animate-spin rounded-full border-2" />
  )
}

function suggestionItemClass(active: boolean): string {
  return `flex w-full items-center justify-between gap-2.5 px-3 py-1.5 text-left text-sm transition-colors ${
    active
      ? 'bg-surface-700 text-surface-100'
      : 'text-surface-300 hover:bg-surface-700 hover:text-surface-100'
  }`
}

type Suggestion =
  | { kind: 'emoji'; items: ReadonlyArray<readonly [string, string]> }
  | { kind: 'mention'; items: Task[] }
  | { kind: 'snippet'; items: ReadonlyArray<Snippet> }

function ButtonIcon({ children }: { children: React.ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
    >
      {children}
    </svg>
  )
}

function LinkAction({
  label,
  onClick,
  children,
}: {
  label: string
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      onClick={onClick}
      title={label}
      aria-label={label}
      className="text-surface-500 hover:bg-surface-700 hover:text-surface-200 flex h-5 w-5 items-center justify-center rounded transition-colors"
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
        {children}
      </svg>
    </button>
  )
}

export default function TaskDetail({
  task,
  tags,
  allTasks,
  onUpdate,
  onDelete,
  onClose,
  onTagCreated,
  onSelectTask,
  onError,
  wasDeleted,
  isSidebarCollapsed,
  onToggleSidebar,
}: TaskDetailProps) {
  const [isEditingTitle, setIsEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState(task.title)
  const [isEditingDescription, setIsEditingDescription] = useState(false)
  const [descriptionDraft, setDescriptionDraft] = useState(task.description)
  const [checklistLines] = useState<number[]>([])
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [autoSaveStatus, setAutoSaveStatus] = useState<'idle' | 'pending' | 'saving' | 'saved'>(
    'idle',
  )
  const [savingSection, setSavingSection] = useState<'tags' | 'due' | 'links' | null>(null)
  const [showUrlLinks, setShowUrlLinks] = useState(true)
  const [showAddUrl, setShowAddUrl] = useState(false)
  const [urlDraft, setUrlDraft] = useState('')
  const [urlLabelDraft, setUrlLabelDraft] = useState('')
  const [editingUrlId, setEditingUrlId] = useState<string | null>(null)
  const [confirmDeleteUrlId, setConfirmDeleteUrlId] = useState<string | null>(null)
  const [copiedUrlId, setCopiedUrlId] = useState<string | null>(null)
  const [copiedLinkId, setCopiedLinkId] = useState<string | null>(null)
  const [editUrlDraft, setEditUrlDraft] = useState('')
  const [editLabelDraft, setEditLabelDraft] = useState('')
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null)
  const [suggestionIndex, setSuggestionIndex] = useState(0)
  const [caretPos, setCaretPos] = useState<{ top: number; left: number } | null>(null)
  const titleInputRef = useRef<HTMLInputElement>(null)
  const urlInputRef = useRef<HTMLInputElement>(null)
  const urlLabelInputRef = useRef<HTMLInputElement>(null)
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastSavedDescRef = useRef(task.description)
  const descriptionDraftRef = useRef(task.description)
  // Set once the task is deleted, so no pending save runs on it afterwards
  const deletedRef = useRef(false)
  // The unmount flush runs after the last render, so it needs that render's callbacks,
  // not the ones from mount (which compare against stale task state)
  const callbacksRef = useRef({ onUpdate, onError, wasDeleted })
  useEffect(() => {
    callbacksRef.current = { onUpdate, onError, wasDeleted }
  })
  const [dueDraft, setDueDraft] = useState<string | null>(null)
  const dueTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const dueSeqRef = useRef(0)
  const editorWrapperRef = useRef<HTMLDivElement>(null)
  const dueStatus = getDueStatus(task.dueDate, task.completed)
  const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`
  const historyEvents = (
    [
      ['Created', task.createdAt],
      ['Completed', task.completedAt],
      ['Archived', task.archivedAt],
    ] satisfies [string, string | null][]
  ).filter((e): e is [string, string] => e[1] !== null)
  const historySummary = task.isDoc
    ? null
    : task.completedAt
      ? `done in ${days(daysBetween(task.createdAt, task.completedAt))}`
      : `open for ${days(daysBetween(task.createdAt, new Date().toISOString()))}`
  const imageHandlers = makeImageHandlers(setDescriptionDraft, onError)

  const [EditModeImg, EditModeVideo] = useMemo(() => {
    const onResize = (src: string, w: number) =>
      setDescriptionDraft((prev) => replaceImageWidth(prev, src, w))
    return [createResizableMedia('img', onResize), createResizableMedia('video', onResize)]
  }, [])

  // Lookbehind, not a group: insertion replaces match[0], which must be just `:query`
  const EMOJI_RE = /(?<=^|\s):([a-z0-9_+\-]+)$/
  const MENTION_RE = /(?:^|\s)@([^\n]{0,60})$/
  const SNIPPET_RE = /(?:^|\s)\/([a-z-]{0,20})$/

  function computeCaretPos(textarea: HTMLTextAreaElement): { top: number; left: number } {
    const wrapper = editorWrapperRef.current!
    const mirror = document.createElement('div')
    const cs = window.getComputedStyle(textarea)
    for (const prop of [
      'fontFamily',
      'fontSize',
      'fontWeight',
      'letterSpacing',
      'lineHeight',
      'paddingTop',
      'paddingRight',
      'paddingBottom',
      'paddingLeft',
      'borderTopWidth',
      'borderRightWidth',
      'borderBottomWidth',
      'borderLeftWidth',
      'boxSizing',
      'whiteSpace',
      'wordBreak',
      'overflowWrap',
      'tabSize',
    ])
      (mirror.style as unknown as Record<string, string>)[prop] = (
        cs as unknown as Record<string, string>
      )[prop]
    const taRect = textarea.getBoundingClientRect()
    mirror.style.cssText += `;position:fixed;top:${taRect.top}px;left:${taRect.left}px;width:${taRect.width}px;height:${taRect.height}px;overflow:hidden;visibility:hidden;pointer-events:none`
    mirror.textContent = textarea.value.slice(0, textarea.selectionStart)
    const span = document.createElement('span')
    span.textContent = '​'
    mirror.appendChild(span)
    document.body.appendChild(mirror)
    mirror.scrollTop = textarea.scrollTop
    const spanRect = span.getBoundingClientRect()
    document.body.removeChild(mirror)
    const wrapperRect = wrapper.getBoundingClientRect()
    const lh = parseInt(cs.lineHeight) || 20
    return { top: spanRect.top - wrapperRect.top + lh, left: spanRect.left - wrapperRect.left }
  }

  function detectSuggestion(textarea: HTMLTextAreaElement) {
    const cursor = textarea.selectionStart
    const before = textarea.value.slice(0, cursor)

    const emojiMatch = before.match(EMOJI_RE)
    if (emojiMatch) {
      setSuggestion({ kind: 'emoji', items: searchEmojis(emojiMatch[1]) })
      setSuggestionIndex(0)
      setCaretPos(computeCaretPos(textarea))
      return
    }

    const mentionMatch = before.match(MENTION_RE)
    if (mentionMatch) {
      const query = mentionMatch[1].toLowerCase()
      const items = allTasks
        .filter((t) => t.id !== task.id && t.title.toLowerCase().includes(query))
        .slice(0, 8)
      setSuggestion(items.length > 0 ? { kind: 'mention', items } : null)
      setSuggestionIndex(0)
      if (items.length > 0) setCaretPos(computeCaretPos(textarea))
      return
    }

    const snippetMatch = before.match(SNIPPET_RE)
    if (snippetMatch) {
      const items = searchSnippets(snippetMatch[1])
      setSuggestion(items.length > 0 ? { kind: 'snippet', items } : null)
      setSuggestionIndex(0)
      if (items.length > 0) setCaretPos(computeCaretPos(textarea))
      return
    }

    setSuggestion(null)
  }

  function applySuggestionInsertion(
    textarea: HTMLTextAreaElement,
    start: number,
    end: number,
    text: string,
  ) {
    const newValue = textarea.value.slice(0, start) + text + textarea.value.slice(end)
    setDescriptionDraft(newValue)
    setSuggestion(null)
    setTimeout(() => {
      textarea.focus()
      const pos = start + [...text].length
      textarea.setSelectionRange(pos, pos)
    }, 0)
  }

  function selectSuggestion(index: number) {
    if (!suggestion) return
    const textarea = editorWrapperRef.current?.querySelector('textarea')
    if (!textarea) return
    const cursor = textarea.selectionStart
    const before = textarea.value.slice(0, cursor)

    if (suggestion.kind === 'emoji') {
      const match = before.match(EMOJI_RE)
      if (!match) return
      applySuggestionInsertion(
        textarea,
        cursor - match[0].length,
        cursor,
        suggestion.items[index][1],
      )
      return
    }

    if (suggestion.kind === 'mention') {
      const match = before.match(MENTION_RE)
      if (!match) return
      const start = cursor - match[1].length - 1
      const target = suggestion.items[index]
      applySuggestionInsertion(textarea, start, cursor, `[${target.title}](#${target.id})`)
      return
    }

    const match = before.match(SNIPPET_RE)
    if (!match) return
    const start = cursor - match[1].length - 1
    applySuggestionInsertion(textarea, start, cursor, suggestion.items[index].insert)
  }

  const suggestionTextareaProps = {
    ...imageHandlers,
    autoFocus: true,
    // Capture phase: React runs it at the root, before the wrapper's list-continuation
    // listeners and the editor's native keydown, which would otherwise eat Enter/Tab.
    onKeyDownCapture: (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (suggestion && suggestion.items.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault()
          setSuggestionIndex((i) => Math.min(i + 1, suggestion.items.length - 1))
          return
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault()
          setSuggestionIndex((i) => Math.max(i - 1, 0))
          return
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault()
          e.stopPropagation()
          selectSuggestion(suggestionIndex)
          return
        }
        if (e.key === 'Escape') {
          setSuggestion(null)
          return
        }
      }
    },
    onKeyUp: (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (!['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key)) {
        detectSuggestion(e.currentTarget)
      }
    },
    onClick: (e: React.MouseEvent<HTMLTextAreaElement>) => {
      detectSuggestion(e.currentTarget)
    },
  }

  // The parent remounts this per task (key={task.id}), so no state reset on task change

  useEffect(() => {
    if (isEditingTitle) {
      titleInputRef.current?.focus()
      titleInputRef.current?.select()
    }
  }, [isEditingTitle])

  async function saveTitle() {
    const trimmed = titleDraft.trim()
    if (!trimmed) {
      setTitleDraft(task.title)
      setIsEditingTitle(false)
      return
    }
    if (trimmed === task.title) {
      setIsEditingTitle(false)
      return
    }
    try {
      const updated = await updateTask(task.id, { title: trimmed })
      onUpdate(updated)
      setIsEditingTitle(false)
    } catch {
      onError('Failed to save title')
    }
  }

  async function saveTags(tags: string[]) {
    setSavingSection('tags')
    try {
      const updated = await updateTask(task.id, { tags })
      onUpdate(updated)
    } catch {
      onError('Failed to save tags')
    } finally {
      setSavingSection(null)
    }
  }

  async function saveDueDate(dueDate: string) {
    if (dueTimerRef.current) clearTimeout(dueTimerRef.current)
    dueTimerRef.current = null
    const seq = ++dueSeqRef.current
    setSavingSection('due')
    try {
      const updated = await updateTask(task.id, { dueDate: dueDate || null })
      // An older save finishing late mustn't overwrite a newer one
      if (seq !== dueSeqRef.current) return
      onUpdate(updated)
      setDueDraft(null)
    } catch {
      onError('Failed to save due date')
    } finally {
      if (seq === dueSeqRef.current) setSavingSection(null)
    }
  }

  // Typing a date fires a change per keystroke (year 0002, 0020…) and "" while a
  // segment is cleared, so only complete dates save, after a pause or on blur
  function handleDueChange(value: string) {
    setDueDraft(value)
    if (dueTimerRef.current) clearTimeout(dueTimerRef.current)
    dueTimerRef.current = value ? setTimeout(() => saveDueDate(value), 600) : null
  }

  function handleDueBlur() {
    if (dueTimerRef.current && dueDraft) saveDueDate(dueDraft)
    else if (!dueDraft) setDueDraft(null)
  }

  useEffect(() => {
    if (!isEditingDescription) return
    const wrapper = editorWrapperRef.current
    if (!wrapper) return

    const LIST_RE = /^\s*([-*+]|\d+\.)\s/

    function isInsideCodeFence(value: string, lineStart: number): boolean {
      const lines = value.slice(0, lineStart).split('\n')
      let inFence = false
      let fenceChar = ''
      for (const line of lines) {
        const m = line.match(/^(`{3,}|~{3,})/)
        if (!m) continue
        const ch = m[1][0]
        if (!inFence) {
          inFence = true
          fenceChar = ch
        } else if (ch === fenceChar) {
          inFence = false
          fenceChar = ''
        }
      }
      return inFence
    }

    function handleTab(e: KeyboardEvent) {
      if (e.key !== 'Tab' || e.shiftKey) return
      const ta = wrapper!.querySelector<HTMLTextAreaElement>('textarea')
      if (!ta || document.activeElement !== ta) return

      const { value, selectionStart, selectionEnd } = ta
      if (selectionStart === null || selectionEnd === null) return

      const lineStart = value.lastIndexOf('\n', selectionStart - 1) + 1
      const lineEndRaw = value.indexOf('\n', selectionEnd)
      const lineEnd = lineEndRaw === -1 ? value.length : lineEndRaw
      const lines = value.slice(lineStart, lineEnd).split('\n')

      // Inside a code fence: let the library insert spaces at the cursor.
      if (isInsideCodeFence(value, lineStart)) return

      // Only intercept on list item lines; let the library handle Tab elsewhere.
      if (!lines.some((l) => LIST_RE.test(l))) return

      e.preventDefault()
      e.stopPropagation()

      // Top-level ordered item → X.X. subitem, numbered from the previous line
      if (lines.length === 1 && /^\d+\.[ \t]/.test(lines[0])) {
        const content = lines[0].replace(/^\d+\.[ \t]*/, '')
        const prevLine =
          lineStart > 0
            ? value.slice(value.lastIndexOf('\n', lineStart - 2) + 1, lineStart - 1)
            : ''

        // Previous line is already an X.X. subitem → increment last segment.
        const subM = prevLine.match(/^\s*(\d+(?:\.\d+)+)\.[ \t]/)
        if (subM) {
          const parts = subM[1].split('.')
          parts[parts.length - 1] = String(parseInt(parts[parts.length - 1]) + 1)
          const marker = `  ${parts.join('.')}. `
          const newValue = value.slice(0, lineStart) + marker + content + value.slice(lineEnd)
          setDescriptionDraft(newValue)
          setTimeout(
            () => ta.setSelectionRange(lineStart + marker.length, lineStart + marker.length),
            0,
          )
          return
        }

        // Previous line is a top-level ordered item → first subitem.
        const topM = prevLine.match(/^(\d+)\.[ \t]/)
        if (topM) {
          const marker = `  ${topM[1]}.1. `
          const newValue = value.slice(0, lineStart) + marker + content + value.slice(lineEnd)
          setDescriptionDraft(newValue)
          setTimeout(
            () => ta.setSelectionRange(lineStart + marker.length, lineStart + marker.length),
            0,
          )
          return
        }
      }

      // Default: add indentation spaces (CommonMark: ordered needs 3, bullet 2).
      const indentFor = (l: string) => (/^\s*\d+\.\s/.test(l) ? '   ' : '  ')
      const indented = lines.map((l) => indentFor(l) + l)
      const firstAdded = indentFor(lines[0]).length
      const totalAdded = indented.reduce((s, l, i) => s + l.length - lines[i].length, 0)
      const newValue = value.slice(0, lineStart) + indented.join('\n') + value.slice(lineEnd)
      setDescriptionDraft(newValue)
      setTimeout(
        () => ta.setSelectionRange(selectionStart + firstAdded, selectionEnd + totalAdded),
        0,
      )
    }

    function handleShiftTab(e: KeyboardEvent) {
      if (e.key !== 'Tab' || !e.shiftKey) return
      const ta = wrapper!.querySelector<HTMLTextAreaElement>('textarea')
      if (!ta || document.activeElement !== ta) return

      e.preventDefault()
      // Keep the library's listener from firing: it inserts spaces on Shift+Tab
      // without a multi-line selection
      e.stopPropagation()

      const { value, selectionStart, selectionEnd } = ta
      if (selectionStart === null || selectionEnd === null) return

      const lineStart = value.lastIndexOf('\n', selectionStart - 1) + 1
      const lineEndRaw = value.indexOf('\n', selectionEnd)
      const lineEnd = lineEndRaw === -1 ? value.length : lineEndRaw

      const lines = value.slice(lineStart, lineEnd).split('\n')
      let removedOnFirstLine = 0
      let totalRemoved = 0

      const dedentedLines = lines.map((line, i) => {
        let removed = 0
        let result = line
        if (line.startsWith('\t')) {
          result = line.slice(1)
          removed = 1
        } else if (line.startsWith('    ')) {
          result = line.slice(4)
          removed = 4
        } else if (line.startsWith('   ')) {
          result = line.slice(3)
          removed = 3
        } else if (line.startsWith('  ')) {
          result = line.slice(2)
          removed = 2
        } else if (line.startsWith(' ')) {
          result = line.slice(1)
          removed = 1
        }
        if (i === 0) removedOnFirstLine = removed
        totalRemoved += removed
        return result
      })

      if (totalRemoved === 0) return

      const newValue = value.slice(0, lineStart) + dedentedLines.join('\n') + value.slice(lineEnd)
      const newStart = Math.max(selectionStart - removedOnFirstLine, lineStart)
      const newEnd = Math.max(selectionEnd - totalRemoved, lineStart)

      setDescriptionDraft(newValue)
      setTimeout(() => ta.setSelectionRange(newStart, newEnd), 0)
    }

    function handleEnter(e: KeyboardEvent) {
      if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.metaKey) return
      const ta = wrapper!.querySelector<HTMLTextAreaElement>('textarea')
      if (!ta || document.activeElement !== ta) return

      const { value, selectionStart, selectionEnd } = ta
      if (selectionStart === null || selectionEnd === null || selectionStart !== selectionEnd)
        return

      const lineStart = value.lastIndexOf('\n', selectionStart - 1) + 1
      const lineEndRaw = value.indexOf('\n', selectionStart)
      const lineEnd = lineEndRaw === -1 ? value.length : lineEndRaw
      // Everything on the current line up to the cursor — what the marker detection sees.
      const linePrefix = value.slice(lineStart, selectionStart)

      // Inside a code fence → preserve the current line's leading whitespace.
      if (isInsideCodeFence(value, lineStart)) {
        const indent = linePrefix.match(/^(\s*)/)?.[1] ?? ''
        if (!indent) return // no indent → plain newline, let library handle
        e.preventDefault()
        e.stopPropagation()
        const remainder = value.slice(selectionStart, lineEnd)
        const insertion = '\n' + indent + remainder
        const newValue = value.slice(0, selectionStart) + insertion + value.slice(lineEnd)
        const newCursor = selectionStart + 1 + indent.length
        setDescriptionDraft(newValue)
        setTimeout(() => ta.setSelectionRange(newCursor, newCursor), 0)
        return
      }

      let newMarker: string | null = null

      // X.X. outline format ("1.1. " or "  2.3.1. ") — at least two digit groups.
      const outlineM = linePrefix.match(/^(\s*)(\d+(?:\.\d+)+)\.[ \t]/)
      if (outlineM) {
        const parts = outlineM[2].split('.')
        parts[parts.length - 1] = String(parseInt(parts[parts.length - 1]) + 1)
        newMarker = outlineM[1] + parts.join('.') + '. '
      }

      // Indented ordered list ("   3. ") — must have leading whitespace so
      // top-level ordered items fall through to the library's own continuation.
      if (!newMarker) {
        const m = linePrefix.match(/^(\s+)(\d+)\.[ \t]/)
        if (m) newMarker = m[1] + (parseInt(m[2]) + 1) + '. '
      }

      // Indented bullet ("  - " or "  * ").
      if (!newMarker) {
        const m = linePrefix.match(/^(\s+)([-*+])[ \t]/)
        if (m) newMarker = m[1] + m[2] + ' '
      }

      if (!newMarker) return

      e.preventDefault()
      e.stopPropagation()

      // Text from cursor to end of line moves onto the new item (split behaviour).
      const remainder = value.slice(selectionStart, lineEnd)
      const insertion = '\n' + newMarker + remainder
      const newValue = value.slice(0, selectionStart) + insertion + value.slice(lineEnd)
      const newCursor = selectionStart + 1 + newMarker.length
      setDescriptionDraft(newValue)
      setTimeout(() => ta.setSelectionRange(newCursor, newCursor), 0)
    }

    wrapper.addEventListener('keydown', handleEnter, { capture: true })
    wrapper.addEventListener('keydown', handleTab, { capture: true })
    wrapper.addEventListener('keydown', handleShiftTab, { capture: true })
    return () => {
      wrapper.removeEventListener('keydown', handleEnter, { capture: true })
      wrapper.removeEventListener('keydown', handleTab, { capture: true })
      wrapper.removeEventListener('keydown', handleShiftTab, { capture: true })
    }
  }, [isEditingDescription])

  useEffect(() => {
    if (!isEditingDescription) return
    if (descriptionDraft === lastSavedDescRef.current) return

    setAutoSaveStatus('pending')
    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current)

    autoSaveTimerRef.current = setTimeout(async () => {
      // Stay pending until uploads finish: a saved placeholder would match the
      // draft, so beforeunload wouldn't warn and a reload would leave it stored.
      // The upload's swap changes the draft, which schedules the real save.
      if (stripUploadPlaceholders(descriptionDraft) !== descriptionDraft) return
      setAutoSaveStatus('saving')
      try {
        const updated = await updateTask(task.id, { description: descriptionDraft })
        lastSavedDescRef.current = descriptionDraft
        onUpdate(updated)
        setAutoSaveStatus('saved')
        setTimeout(() => setAutoSaveStatus((s) => (s === 'saved' ? 'idle' : s)), 2000)
      } catch {
        setAutoSaveStatus('idle')
        onError('Failed to save description')
      }
    }, 1500)

    return () => {
      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [descriptionDraft, isEditingDescription])

  useEffect(() => {
    descriptionDraftRef.current = descriptionDraft
  }, [descriptionDraft])

  useEffect(() => {
    // A reload or tab close doesn't unmount, so the flush below never runs and
    // a save started now would be cancelled with the page: warn instead.
    function handleBeforeUnload(e: BeforeUnloadEvent) {
      if (descriptionDraftRef.current !== lastSavedDescRef.current) e.preventDefault()
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [])

  useEffect(() => {
    // Flush a pending debounced save on unmount (switching or closing tasks),
    // which the cleanup above would otherwise drop
    return () => {
      const draft = stripUploadPlaceholders(descriptionDraftRef.current)
      const { onUpdate, onError, wasDeleted } = callbacksRef.current
      if (!deletedRef.current && !wasDeleted(task.id) && draft !== lastSavedDescRef.current) {
        updateTask(task.id, { description: draft })
          .then(onUpdate)
          .catch(() => onError('Failed to save description'))
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function handleDone() {
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current)
      autoSaveTimerRef.current = null
    }
    const draft = stripUploadPlaceholders(descriptionDraft)
    if (draft !== lastSavedDescRef.current) {
      try {
        const updated = await updateTask(task.id, { description: draft })
        lastSavedDescRef.current = draft
        onUpdate(updated)
      } catch {
        onError('Failed to save description')
      }
    }
    setIsEditingDescription(false)
    setAutoSaveStatus('idle')
  }

  async function handleToggleChecklist(index: number) {
    // Build on the latest toggle, not the task prop: that only updates once
    // the previous save returns, so a quick second click would drop the first
    const description = toggleChecklistLine(descriptionDraftRef.current, checklistLines[index])
    descriptionDraftRef.current = description
    try {
      const updated = await updateTask(task.id, { description })
      // A newer toggle went out meanwhile: its response carries both changes
      if (descriptionDraftRef.current !== description) return
      // The draft only initializes at mount, so without this the next edit
      // starts from the old text and autosaves over this change.
      lastSavedDescRef.current = updated.description
      descriptionDraftRef.current = updated.description
      setDescriptionDraft(updated.description)
      onUpdate(updated)
    } catch {
      if (descriptionDraftRef.current === description) {
        descriptionDraftRef.current = lastSavedDescRef.current
      }
      onError('Failed to update checklist item')
    }
  }

  async function handleAddUrl() {
    const url = urlDraft.trim()
    if (!url) return
    const label = urlLabelDraft.trim() || suggestLabel(url) || url
    setSavingSection('links')
    try {
      const updated = await addTaskUrl(task.id, { url, label })
      onUpdate(updated)
      setUrlDraft('')
      setUrlLabelDraft('')
      setShowAddUrl(false)
    } catch {
      onError('Failed to add link')
    } finally {
      setSavingSection(null)
    }
  }

  async function handleDeleteUrl(urlId: string) {
    setConfirmDeleteUrlId(null)
    setSavingSection('links')
    try {
      const updated = await deleteTaskUrl(task.id, urlId)
      onUpdate(updated)
    } catch {
      onError('Failed to delete link')
    } finally {
      setSavingSection(null)
    }
  }

  async function handleCycleStatus(u: Task['urls'][number]) {
    setSavingSection('links')
    try {
      onUpdate(await setTaskUrlStatus(task.id, u.id, nextLinkStatus(u.status)))
    } catch {
      onError('Failed to update link status')
    } finally {
      setSavingSection(null)
    }
  }

  async function handleCopyForSlack(u: Task['urls'][number]) {
    const message = `For review:\n${task.title} → ${u.url}`
    // navigator.clipboard is undefined outside a secure context (plain HTTP)
    try {
      await navigator.clipboard.writeText(message)
    } catch {
      onError('Failed to copy')
      return
    }
    setCopiedUrlId(u.id)
    setTimeout(() => setCopiedUrlId((id) => (id === u.id ? null : id)), 2000)
  }

  async function handleCopyLink(u: Task['urls'][number]) {
    try {
      await navigator.clipboard.writeText(u.url)
    } catch {
      onError('Failed to copy')
      return
    }
    setCopiedLinkId(u.id)
    setTimeout(() => setCopiedLinkId((id) => (id === u.id ? null : id)), 2000)
  }

  async function handleSaveEditUrl() {
    const url = editUrlDraft.trim()
    if (!url || !editingUrlId) return
    const label = editLabelDraft.trim() || suggestLabel(url) || url
    setSavingSection('links')
    try {
      const updated = await updateTaskUrl(task.id, editingUrlId, { url, label })
      onUpdate(updated)
      setEditingUrlId(null)
      setEditUrlDraft('')
      setEditLabelDraft('')
    } catch {
      onError('Failed to save link')
    } finally {
      setSavingSection(null)
    }
  }

  function startEditUrl(urlId: string, currentUrl: string, currentLabel: string) {
    setEditingUrlId(urlId)
    setEditUrlDraft(currentUrl)
    setEditLabelDraft(currentLabel)
    setShowAddUrl(false)
  }

  function cancelEditUrl() {
    setEditingUrlId(null)
    setEditUrlDraft('')
    setEditLabelDraft('')
  }

  async function toggleComplete() {
    try {
      const updated = await updateTask(task.id, { completed: !task.completed })
      onUpdate(updated)
    } catch {
      onError('Failed to update task')
    }
  }

  async function toggleDoc() {
    try {
      onUpdate(await updateTask(task.id, { isDoc: !task.isDoc }))
    } catch {
      onError('Failed to update task')
    }
  }

  async function toggleArchived() {
    try {
      const updated = await updateTask(task.id, { archived: !task.archived })
      onUpdate(updated)
    } catch {
      onError('Failed to update task')
    }
  }

  async function handleDelete() {
    try {
      await deleteTask(task.id)
      deletedRef.current = true
      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current)
      onDelete(task.id)
    } catch {
      onError('Failed to delete task')
    }
  }

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="border-surface-700 flex h-12 shrink-0 items-center gap-3 border-b px-4">
        <button
          onClick={onToggleSidebar}
          title={isSidebarCollapsed ? 'Show list' : 'Hide list'}
          className="text-surface-400 hover:text-surface-100 hidden h-6 w-6 shrink-0 items-center justify-center rounded transition-colors md:flex"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-4 w-4"
          >
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <line x1="9" y1="4" x2="9" y2="20" />
          </svg>
        </button>
        {isEditingTitle ? (
          <input
            ref={titleInputRef}
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={saveTitle}
            onKeyDown={(e) => {
              if (e.key === 'Enter') saveTitle()
              if (e.key === 'Escape') {
                setTitleDraft(task.title)
                setIsEditingTitle(false)
              }
            }}
            className="border-surface-500 bg-surface-700 text-surface-100 focus:border-surface-300 min-w-0 flex-1 rounded border px-2 py-0.5 text-sm font-medium focus:outline-none"
          />
        ) : (
          <h2
            onClick={() => setIsEditingTitle(true)}
            title={task.title}
            className={`group hover:text-surface-300 flex min-w-0 flex-1 cursor-text items-center gap-1.5 transition-colors ${
              task.completed ? 'text-surface-300' : 'text-surface-100'
            }`}
          >
            <span className="min-w-0 truncate text-sm font-medium">{task.title}</span>
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 20 20"
              fill="currentColor"
              className="h-3.5 w-3.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-50"
            >
              <path d="M13.586 3.586a2 2 0 112.828 2.828l-.793.793-2.828-2.828.793-.793zM11.379 5.793L3 14.172V17h2.828l8.38-8.379-2.83-2.828z" />
            </svg>
          </h2>
        )}
        {/* Task actions and Close are hidden while editing: Save is the way out of the editor */}
        {!isEditingDescription && (
          <div className="flex shrink-0 items-center gap-1.5">
            {task.isDoc ? (
              <button
                onClick={toggleDoc}
                className="bg-surface-700 text-surface-300 hover:bg-surface-600 hover:text-surface-100 flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors"
              >
                Convert to task
              </button>
            ) : task.archived ? (
              <button
                onClick={toggleArchived}
                className="bg-surface-600 text-surface-200 hover:bg-surface-500 flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors"
              >
                <ButtonIcon>
                  <polyline points="21 8 21 21 3 21 3 8" />
                  <rect x="1" y="3" width="22" height="5" />
                  <line x1="10" y1="12" x2="14" y2="12" />
                </ButtonIcon>
                Unarchive
              </button>
            ) : (
              <>
                <button
                  onClick={toggleComplete}
                  title={task.completed ? 'Reopen task' : 'Mark task as done'}
                  className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    task.completed
                      ? 'bg-surface-600 text-surface-200 hover:bg-surface-500'
                      : 'bg-emerald-800 text-emerald-100 hover:bg-emerald-700'
                  }`}
                >
                  <ButtonIcon>
                    {task.completed ? (
                      <>
                        <polyline points="1 4 1 10 7 10" />
                        <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
                      </>
                    ) : (
                      <polyline points="20 6 9 17 4 12" />
                    )}
                  </ButtonIcon>
                  {task.completed ? 'Reopen' : 'Done'}
                </button>
                <button
                  onClick={toggleArchived}
                  className="bg-surface-700 text-surface-300 hover:bg-surface-600 hover:text-surface-100 flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors"
                  title="Archive task"
                >
                  <ButtonIcon>
                    <polyline points="21 8 21 21 3 21 3 8" />
                    <rect x="1" y="3" width="22" height="5" />
                    <line x1="10" y1="12" x2="14" y2="12" />
                  </ButtonIcon>
                  Archive
                </button>
                <button
                  onClick={toggleDoc}
                  aria-label="Convert to doc"
                  title="Convert to doc"
                  className="bg-surface-700 text-surface-300 hover:bg-surface-600 hover:text-surface-100 flex items-center rounded-md px-2 py-1.5 transition-colors"
                >
                  <DocIcon />
                </button>
              </>
            )}
            <button
              onClick={() => setShowDeleteConfirm(true)}
              className="bg-surface-700 text-surface-300 hover:bg-surface-600 flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors hover:text-red-400"
            >
              <ButtonIcon>
                <polyline points="3 6 5 6 21 6" />
                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                <path d="M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
              </ButtonIcon>
              Delete
            </button>
          </div>
        )}
        {showDeleteConfirm && (
          <ConfirmModal
            title="Delete task?"
            message={`"${task.title}" will be permanently deleted.`}
            confirmLabel="Delete"
            onConfirm={handleDelete}
            onCancel={() => setShowDeleteConfirm(false)}
          />
        )}
        {!isEditingDescription && (
          <button
            onClick={onClose}
            aria-label="Close"
            className="text-surface-400 hover:text-surface-100 shrink-0 text-xl leading-none transition-colors"
          >
            ×
          </button>
        )}
      </div>

      {/* flex-row-reverse: metadata stays first when stacked, but sits in a right rail on xl */}
      <div
        className={`flex flex-1 flex-col gap-4 overflow-y-auto px-5 pb-5 xl:flex-row-reverse xl:items-start xl:gap-8 ${
          isEditingDescription ? '' : 'xl:justify-center'
        }`}
      >
        {/* Compact metadata rows: Tags, Links */}
        {/* Hidden, not unmounted, so open link forms survive; editing gets the full width */}
        <div
          className={`space-y-2.5 pt-5 xl:sticky xl:top-0 xl:w-80 xl:shrink-0 xl:pt-3 ${
            isEditingDescription ? 'hidden' : ''
          }`}
        >
          {/* Tags */}
          <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
            <span className="text-surface-500 flex items-center gap-1.5 text-xs tracking-wide uppercase sm:w-16 sm:shrink-0">
              Tags
              {savingSection === 'tags' && <SavingSpinner />}
            </span>
            <div className="min-w-0 flex-1">
              <TagSelector
                tags={tags}
                selected={task.tags}
                onChange={saveTags}
                onTagCreated={onTagCreated}
                collapsible
              />
            </div>
          </div>

          {/* Due date */}
          {!task.isDoc && (
            <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
              <span className="text-surface-500 flex items-center gap-1.5 text-xs tracking-wide uppercase sm:w-16 sm:shrink-0">
                Due
                {savingSection === 'due' && <SavingSpinner />}
              </span>
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <input
                  type="date"
                  value={dueDraft ?? task.dueDate ?? ''}
                  onChange={(e) => handleDueChange(e.target.value)}
                  onBlur={handleDueBlur}
                  className={`border-surface-600 bg-surface-700 text-surface-100 focus:border-surface-400 rounded-md border px-2 py-1 text-sm focus:outline-none ${
                    dueStatus === 'overdue'
                      ? 'text-red-400'
                      : dueStatus === 'today'
                        ? 'text-amber-400'
                        : dueStatus === 'soon'
                          ? 'text-sky-400'
                          : ''
                  }`}
                />
                {task.dueDate && (
                  <button
                    onClick={() => saveDueDate('')}
                    className="text-surface-500 hover:text-surface-300 text-xs transition-colors"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
          )}

          {/* History */}
          <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
            <span className="text-surface-500 text-xs tracking-wide uppercase sm:w-16 sm:shrink-0">
              History
            </span>
            <p className="text-surface-400 min-w-0 flex-1 text-xs">
              {historyEvents.map(([label, at]) => (
                <span key={label} title={new Date(at).toLocaleString()}>
                  {label} {formatTimestamp(at)} ·{' '}
                </span>
              ))}
              {historySummary}
            </p>
          </div>

          {/* Links */}
          <div>
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => setShowUrlLinks((v) => !v)}
                className="text-surface-500 hover:text-surface-300 flex items-center gap-1.5 text-xs tracking-wide uppercase transition-colors"
              >
                <span
                  className={`text-[10px] transition-transform ${showUrlLinks ? 'rotate-90' : ''}`}
                >
                  ▸
                </span>
                <span>Links{task.urls.length > 0 ? ` (${task.urls.length})` : ''}</span>
              </button>
              {savingSection === 'links' && <SavingSpinner />}
              {showUrlLinks && !showAddUrl && (
                <button
                  onClick={() => setShowAddUrl(true)}
                  className="text-surface-500 hover:bg-surface-700 hover:text-surface-300 ml-1 rounded px-1.5 py-0.5 text-xs transition-colors"
                  title="Add link"
                >
                  + Add
                </button>
              )}
            </div>

            {showUrlLinks && (
              <div className="mt-2 space-y-1.5 pl-5.5">
                {task.urls.map((u) =>
                  editingUrlId === u.id ? (
                    <div key={u.id} className="flex flex-col gap-1.5">
                      <input
                        autoFocus
                        value={editUrlDraft}
                        onChange={(e) => setEditUrlDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleSaveEditUrl()
                          if (e.key === 'Escape') cancelEditUrl()
                        }}
                        placeholder="URL"
                        className="border-surface-600 bg-surface-700 text-surface-100 placeholder:text-surface-500 focus:border-surface-400 w-full rounded-md border px-2.5 py-1 text-sm focus:outline-none"
                      />
                      <input
                        value={editLabelDraft}
                        onChange={(e) => setEditLabelDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleSaveEditUrl()
                          if (e.key === 'Escape') cancelEditUrl()
                        }}
                        placeholder={suggestLabel(editUrlDraft) || 'Label (optional)'}
                        className="border-surface-600 bg-surface-700 text-surface-100 placeholder:text-surface-500 focus:border-surface-400 w-full rounded-md border px-2.5 py-1 text-sm focus:outline-none"
                      />
                      <div className="flex gap-1.5">
                        <button
                          onClick={handleSaveEditUrl}
                          disabled={!editUrlDraft.trim()}
                          className="bg-surface-700 text-surface-200 hover:bg-surface-600 rounded-md px-3 py-1 text-xs font-medium transition-colors disabled:opacity-40"
                        >
                          Save
                        </button>
                        <button
                          onClick={cancelEditUrl}
                          className="text-surface-400 hover:text-surface-200 rounded-md px-3 py-1 text-xs transition-colors"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div key={u.id} className="group flex items-center gap-2">
                      <ProviderIcon url={u.url} />
                      {isReviewLink(u.url) && (
                        <button
                          onClick={() => handleCycleStatus(u)}
                          disabled={savingSection === 'links'}
                          title={`${linkStatusLabel(u.status)}: click to change`}
                          aria-label={`Status: ${linkStatusLabel(u.status)}. Change status`}
                          className="hover:bg-surface-700 flex h-5 w-5 shrink-0 items-center justify-center rounded transition-colors disabled:opacity-50"
                        >
                          <LinkStatusIcon status={u.status} size={13} />
                        </button>
                      )}
                      <a
                        href={safeLinkHref(u.url)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-surface-300 hover:text-surface-100 min-w-0 truncate text-sm transition-colors hover:underline"
                        title={u.url}
                      >
                        {u.label}
                      </a>
                      {confirmDeleteUrlId === u.id ? (
                        <div className="ml-auto flex shrink-0 items-center gap-1.5">
                          <span className="text-surface-400 text-xs">Delete?</span>
                          <button
                            onClick={() => handleDeleteUrl(u.id)}
                            className="rounded bg-red-700 px-1.5 py-0.5 text-xs font-medium text-red-100 transition-colors hover:bg-red-600"
                          >
                            Delete
                          </button>
                          <button
                            onClick={() => setConfirmDeleteUrlId(null)}
                            className="text-surface-400 hover:text-surface-200 text-xs transition-colors"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="ml-auto hidden shrink-0 items-center gap-0.5 group-focus-within:flex group-hover:flex">
                          <LinkAction
                            label={copiedLinkId === u.id ? 'Copied!' : 'Copy link'}
                            onClick={() => handleCopyLink(u)}
                          >
                            {copiedLinkId === u.id ? (
                              <polyline points="20 6 9 17 4 12" />
                            ) : (
                              <>
                                <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                                <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
                              </>
                            )}
                          </LinkAction>
                          {isReviewLink(u.url) && (
                            <LinkAction
                              label={copiedUrlId === u.id ? 'Copied!' : 'Copy Slack review message'}
                              onClick={() => handleCopyForSlack(u)}
                            >
                              {copiedUrlId === u.id ? (
                                <polyline points="20 6 9 17 4 12" />
                              ) : (
                                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                              )}
                            </LinkAction>
                          )}
                          <LinkAction
                            label="Edit link"
                            onClick={() => startEditUrl(u.id, u.url, u.label)}
                          >
                            <path d="M12 20h9" />
                            <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z" />
                          </LinkAction>
                          <LinkAction
                            label="Remove link"
                            onClick={() => setConfirmDeleteUrlId(u.id)}
                          >
                            <line x1="18" y1="6" x2="6" y2="18" />
                            <line x1="6" y1="6" x2="18" y2="18" />
                          </LinkAction>
                        </div>
                      )}
                    </div>
                  ),
                )}

                {showAddUrl && (
                  <div className="flex flex-col gap-1.5 pt-0.5">
                    <input
                      ref={urlInputRef}
                      autoFocus
                      value={urlDraft}
                      onChange={(e) => setUrlDraft(e.target.value)}
                      onPaste={() => {
                        setTimeout(() => {
                          const url = urlInputRef.current?.value.trim() ?? ''
                          if (url) setUrlLabelDraft((prev) => prev || suggestLabel(url) || url)
                          urlLabelInputRef.current?.focus()
                          urlLabelInputRef.current?.select()
                        }, 0)
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleAddUrl()
                        if (e.key === 'Escape') {
                          setShowAddUrl(false)
                          setUrlDraft('')
                          setUrlLabelDraft('')
                        }
                      }}
                      placeholder="URL"
                      className="border-surface-600 bg-surface-700 text-surface-100 placeholder:text-surface-500 focus:border-surface-400 w-full rounded-md border px-2.5 py-1 text-sm focus:outline-none"
                    />
                    <input
                      ref={urlLabelInputRef}
                      value={urlLabelDraft}
                      onChange={(e) => setUrlLabelDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleAddUrl()
                        if (e.key === 'Escape') {
                          setShowAddUrl(false)
                          setUrlDraft('')
                          setUrlLabelDraft('')
                        }
                      }}
                      placeholder={suggestLabel(urlDraft) || 'Label (optional)'}
                      className="border-surface-600 bg-surface-700 text-surface-100 placeholder:text-surface-500 focus:border-surface-400 w-full rounded-md border px-2.5 py-1 text-sm focus:outline-none"
                    />
                    <div className="flex gap-1.5">
                      <button
                        onClick={handleAddUrl}
                        disabled={!urlDraft.trim()}
                        className="bg-surface-700 text-surface-200 hover:bg-surface-600 rounded-md px-3 py-1 text-xs font-medium transition-colors disabled:opacity-40"
                      >
                        Add
                      </button>
                      <button
                        onClick={() => {
                          setShowAddUrl(false)
                          setUrlDraft('')
                          setUrlLabelDraft('')
                        }}
                        className="text-surface-400 hover:text-surface-200 rounded-md px-3 py-1 text-xs transition-colors"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {!isEditingDescription && <div className="border-surface-700/70 border-t xl:hidden" />}

        <div
          // Top padding on the children, not the scroll container: sticky insets count
          // from its padding edge, which left a gap above the header
          className={`min-w-0 ${isEditingDescription ? 'flex-1' : '-mt-3 w-full max-w-5xl xl:mt-0 xl:flex-1'}`}
        >
          {/* Sticky so Edit stays reachable while scrolling a long description; the editor
              scrolls internally, so it isn't sticky there (the editor would slide under it) */}
          <div
            className={`flex items-center justify-between pt-3 pb-2 ${
              isEditingDescription ? '' : 'bg-surface-900 sticky top-0 z-10'
            }`}
          >
            <label className="text-surface-400 text-xs tracking-wide uppercase">Description</label>
            <div className="flex items-center gap-2">
              {isEditingDescription ? (
                <>
                  {autoSaveStatus === 'pending' && (
                    <span className="text-surface-500 text-xs">Unsaved…</span>
                  )}
                  {autoSaveStatus === 'saving' && (
                    <span className="text-surface-400 flex items-center gap-1.5 text-xs">
                      <span className="border-surface-500 border-t-accent-500 h-3 w-3 animate-spin rounded-full border-2" />
                      Saving…
                    </span>
                  )}
                  {autoSaveStatus === 'saved' && (
                    <span className="text-xs text-emerald-400">Saved</span>
                  )}
                  <button
                    onClick={handleDone}
                    disabled={autoSaveStatus === 'saving'}
                    className="bg-surface-600 text-surface-100 hover:bg-surface-500 rounded-md px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50"
                  >
                    Save
                  </button>
                </>
              ) : (
                <button
                  onClick={() => setIsEditingDescription(true)}
                  // py-1 matches the edit-mode Done button, so the row keeps its height
                  className="text-surface-400 hover:text-surface-200 py-1 text-xs transition-colors"
                >
                  Edit
                </button>
              )}
            </div>
          </div>

          {isEditingDescription ? (
            <div>
              <div ref={editorWrapperRef} className="relative">
                <div data-color-mode="dark">
                  <MDEditor
                    value={descriptionDraft}
                    onChange={(val) => setDescriptionDraft(val || '')}
                    height="max(360px, calc(100dvh - 11rem))"
                    visibleDragbar={false}
                    preview="live"
                    textareaProps={suggestionTextareaProps}
                    previewOptions={{
                      skipHtml: false,
                      remarkPlugins: [remarkOutlineList],
                      rehypePlugins: [sanitizeMarkdown],
                      components: {
                        img: EditModeImg,
                        video: EditModeVideo,
                        table: ScrollableTable,
                        a: MarkdownLink,
                      },
                    }}
                  />
                </div>
                {suggestion && suggestion.items.length > 0 && caretPos && (
                  <div
                    className="border-surface-600 bg-surface-800 absolute z-50 w-64 overflow-hidden rounded-md border py-1 shadow-xl"
                    style={{ top: caretPos.top, left: caretPos.left }}
                  >
                    {suggestion.kind === 'emoji' &&
                      suggestion.items.map(([name, emoji], i) => (
                        <button
                          key={name}
                          onMouseDown={(e) => {
                            e.preventDefault()
                            selectSuggestion(i)
                          }}
                          className={suggestionItemClass(i === suggestionIndex)}
                        >
                          <span className="text-base">{emoji}</span>
                          <span className="text-surface-400">:{name}</span>
                        </button>
                      ))}
                    {suggestion.kind === 'mention' &&
                      suggestion.items.map((t, i) => (
                        <button
                          key={t.id}
                          onMouseDown={(e) => {
                            e.preventDefault()
                            selectSuggestion(i)
                          }}
                          className={suggestionItemClass(i === suggestionIndex)}
                        >
                          <span className="truncate">{t.title}</span>
                        </button>
                      ))}
                    {suggestion.kind === 'snippet' &&
                      suggestion.items.map((s, i) => (
                        <button
                          key={s.key}
                          onMouseDown={(e) => {
                            e.preventDefault()
                            selectSuggestion(i)
                          }}
                          className={suggestionItemClass(i === suggestionIndex)}
                        >
                          <span>{s.label}</span>
                          <span className="text-surface-500">/{s.key}</span>
                        </button>
                      ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div
              onClick={(e) => {
                const anchor = (e.target as HTMLElement).closest('a')
                if (anchor) {
                  e.preventDefault()
                  const href = anchor.getAttribute('href') ?? ''
                  if (href.startsWith('#')) {
                    // Heading anchors and mentions of deleted tasks also start with #
                    const id = href.slice(1)
                    if (allTasks.some((t) => t.id === id)) onSelectTask(id)
                  } else {
                    window.open(href, '_blank', 'noopener,noreferrer')
                  }
                  return
                }
              }}
              className="-mx-1 min-h-15 rounded-md px-1"
            >
              {task.description ? (
                (() => {
                  // Renderers run more than once per node, so the index is cached per AST node
                  let nextChecklistIndex = 0
                  const checklistIndices = new WeakMap<object, number>()
                  return (
                    <div data-color-mode="dark">
                      <MDPreview
                        source={task.description}
                        style={{ background: 'transparent' }}
                        skipHtml={false}
                        remarkPlugins={[remarkOutlineList, remarkChecklistLines(checklistLines)]}
                        rehypePlugins={[sanitizeMarkdown]}
                        components={{
                          table: ScrollableTable,
                          a: MarkdownLink,
                          img: DownloadableImg,
                          input: ({ node, ...props }) => {
                            if (props.type !== 'checkbox') return <input {...props} />
                            let index = node ? checklistIndices.get(node) : undefined
                            if (index === undefined) {
                              index = nextChecklistIndex++
                              if (node) checklistIndices.set(node, index)
                            }
                            return (
                              <input
                                type="checkbox"
                                checked={Boolean(props.checked)}
                                onChange={() => handleToggleChecklist(index)}
                                className="mr-1.5 -ml-5 align-middle accent-emerald-600"
                              />
                            )
                          },
                        }}
                      />
                    </div>
                  )
                })()
              ) : (
                <p className="text-surface-500 py-1 text-sm italic">No description.</p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
