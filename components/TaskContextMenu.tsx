'use client'

import { useEffect, useRef, useState } from 'react'
import { quickDueDate } from '@/lib/dates'
import type { TaskTab } from '@/lib/types'

interface Props {
  x: number
  y: number
  tab: TaskTab
  onComplete: () => void
  onReopen: () => void
  onArchive: () => void
  onUnarchive: () => void
  onDelete: () => void
  onDuplicate: () => void
  onCopyMarkdown: () => void
  onDownload: (format: 'md' | 'html') => void
  onPrint: () => void
  onToggleDoc: () => void
  onClose: () => void
  /** Quick due dates, shown for active tasks only (completed ones aren't due) */
  onSetDueDate?: (dueDate: string | null) => void
  hasDueDate?: boolean
}

export default function TaskContextMenu({
  x,
  y,
  tab,
  onComplete,
  onReopen,
  onArchive,
  onUnarchive,
  onDelete,
  onDuplicate,
  onCopyMarkdown,
  onDownload,
  onPrint,
  onToggleDoc,
  onClose,
  onSetDueDate,
  hasDueDate,
}: Props) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ x, y })
  const [confirmDelete, setConfirmDelete] = useState(false)

  useEffect(() => {
    const el = menuRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    let nx = x
    let ny = y
    if (x + rect.width > vw) nx = vw - rect.width - 8
    if (y + rect.height > vh) ny = vh - rect.height - 8
    if (nx !== x || ny !== y) setPos({ x: nx, y: ny })
  }, [x, y])

  useEffect(() => {
    const items = menuRef.current?.querySelectorAll<HTMLButtonElement>('button')
    items?.[0]?.focus()
  }, [])

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        onClose()
        return
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      const items = menuRef.current
        ? Array.from(menuRef.current.querySelectorAll<HTMLButtonElement>('button'))
        : []
      if (items.length === 0) return
      e.preventDefault()
      const current = items.indexOf(document.activeElement as HTMLButtonElement)
      const next =
        e.key === 'ArrowDown'
          ? (current + 1) % items.length
          : (current - 1 + items.length) % items.length
      items[next]?.focus()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const item =
    'flex w-full items-center px-3 py-1.5 text-left text-sm text-surface-300 transition-colors hover:bg-surface-700 hover:text-surface-100'
  const danger =
    'flex w-full items-center px-3 py-1.5 text-left text-sm text-red-400 transition-colors hover:bg-surface-700 hover:text-red-300'

  return (
    <>
      <div
        className="fixed inset-0 z-30"
        onMouseDown={onClose}
        onContextMenu={(e) => {
          e.preventDefault()
          onClose()
        }}
      />
      <div
        ref={menuRef}
        role="menu"
        aria-orientation="vertical"
        style={{ left: pos.x, top: pos.y }}
        className="border-surface-700 bg-surface-800 fixed z-40 w-44 rounded-lg border py-1 shadow-xl"
      >
        {tab === 'active' && (
          <button role="menuitem" onClick={onComplete} className={item}>
            Mark as Complete
          </button>
        )}
        {tab === 'done' && (
          <button role="menuitem" onClick={onReopen} className={item}>
            Reopen
          </button>
        )}
        {(tab === 'active' || tab === 'done') && (
          <button role="menuitem" onClick={onArchive} className={item}>
            Archive
          </button>
        )}
        {tab === 'archived' && (
          <button role="menuitem" onClick={onUnarchive} className={item}>
            Unarchive
          </button>
        )}
        <button role="menuitem" onClick={onDuplicate} className={item}>
          Duplicate
        </button>
        <button role="menuitem" onClick={onCopyMarkdown} className={item}>
          Copy as Markdown
        </button>
        <button role="menuitem" onClick={() => onDownload('md')} className={item}>
          Download as Markdown
        </button>
        <button role="menuitem" onClick={() => onDownload('html')} className={item}>
          Download as HTML
        </button>
        <button role="menuitem" onClick={onPrint} className={item}>
          Print / Save as PDF
        </button>
        <button role="menuitem" onClick={onToggleDoc} className={item}>
          {tab === 'docs' ? 'Convert to task' : 'Convert to doc'}
        </button>
        {tab === 'active' && onSetDueDate && (
          <>
            <div className="border-surface-700 my-1 border-t" />
            <button
              role="menuitem"
              onClick={() => onSetDueDate(quickDueDate('tomorrow'))}
              className={item}
            >
              Due tomorrow
            </button>
            <button
              role="menuitem"
              onClick={() => onSetDueDate(quickDueDate('next-monday'))}
              className={item}
            >
              Due next Monday
            </button>
            {hasDueDate && (
              <button role="menuitem" onClick={() => onSetDueDate(null)} className={item}>
                Clear due date
              </button>
            )}
          </>
        )}
        <div className="border-surface-700 my-1 border-t" />
        {confirmDelete ? (
          <button role="menuitem" onClick={onDelete} className={danger}>
            Confirm Delete?
          </button>
        ) : (
          <button role="menuitem" onClick={() => setConfirmDelete(true)} className={danger}>
            Delete
          </button>
        )}
      </div>
    </>
  )
}
