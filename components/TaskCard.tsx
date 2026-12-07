'use client'

import { forwardRef } from 'react'
import type { Tag, Task } from '@/lib/types'
import TagBadge from './TagBadge'
import DocIcon from './DocIcon'
import { formatDueDate, formatTimestamp, getDueStatus } from '@/lib/dates'
import { checklistProgress } from '@/lib/checklist'
import { ticketLabel } from '@/lib/suggestLabel'
import { isReviewLink } from '@/lib/standup'
import { LinkStatusIcon, linkStatusLabel } from './LinkStatusIcon'

interface TaskCardProps {
  task: Task
  tags: Tag[]
  isSelected: boolean
  onClick: () => void
  onContextMenu?: (e: React.MouseEvent) => void
  onKeyDown?: (e: React.KeyboardEvent<HTMLButtonElement>) => void
  selectMode?: boolean
  checked?: boolean
  tabIndex?: number
  showStatus?: boolean
  // Stacked card for the narrow list beside an open task
  compact?: boolean
  onToggleComplete?: () => void
}

const TaskCard = forwardRef<HTMLButtonElement, TaskCardProps>(function TaskCard(
  {
    task,
    tags,
    isSelected,
    onClick,
    onContextMenu,
    onKeyDown,
    selectMode,
    checked,
    tabIndex,
    showStatus,
    compact,
    onToggleComplete,
  },
  ref,
) {
  const dueStatus = getDueStatus(task.dueDate, task.completed)
  const doneAt = task.completed ? task.completedAt : null
  const checklist = checklistProgress(task.description)
  // Hidden while selecting, so every click on a card toggles it
  const tickets = selectMode
    ? []
    : [
        ...new Map(
          task.urls.flatMap((u) => {
            const label = ticketLabel(u.url)
            return label ? [[u.url, { label, status: u.status }] as const] : []
          }),
        ).entries(),
      ]

  return (
    <div
      className={`group/card relative flex rounded-lg border px-3 transition-colors ${
        compact ? 'flex-col gap-1.5 py-2 pr-8' : 'min-h-10 items-center gap-2 py-1.5'
      } ${
        dueStatus === 'overdue'
          ? 'border-l-2 border-l-red-500'
          : dueStatus === 'today'
            ? 'border-l-2 border-l-amber-500'
            : ''
      } ${
        isSelected
          ? 'border-surface-400 bg-surface-700'
          : 'border-surface-700 bg-surface-800 hover:border-surface-600 hover:bg-surface-700/50'
      }`}
    >
      {/* The ::after stretches the button over the whole row; links and the
          complete button sit above it with z-10 */}
      <button
        ref={ref}
        tabIndex={tabIndex}
        onClick={onClick}
        onContextMenu={onContextMenu}
        onKeyDown={onKeyDown}
        className={`focus-visible:after:outline-accent-500 flex min-w-0 flex-1 text-left outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:outline-2 ${
          compact ? 'flex-wrap items-start gap-x-2 gap-y-1.5' : 'items-center gap-2'
        }`}
      >
        {selectMode && (
          <span
            role="checkbox"
            aria-checked={checked ?? false}
            className={`${compact ? 'mt-0.5' : ''} flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border ${
              checked ? 'border-accent-500 bg-accent-500' : 'border-surface-500'
            }`}
          >
            {checked && (
              <svg
                width="9"
                height="9"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="3"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="text-surface-900"
              >
                <polyline points="20 6 9 17 4 12" />
              </svg>
            )}
          </span>
        )}
        {task.isDoc && !selectMode && (
          <DocIcon className={`text-surface-400 shrink-0 ${compact ? 'mt-1' : ''}`} />
        )}
        <span
          className={`flex-1 text-sm font-medium ${compact ? 'line-clamp-2 leading-snug' : 'min-w-32 truncate'} ${
            task.completed ? 'text-surface-300' : 'text-surface-100'
          }`}
        >
          {task.title}
        </span>

        {(task.tags.length > 0 ||
          checklist.total > 0 ||
          task.dueDate ||
          doneAt ||
          (showStatus && (task.archived || task.completed))) && (
          <div
            className={`flex items-center gap-1 ${
              compact
                ? 'basis-full flex-wrap'
                : 'min-w-0 shrink overflow-hidden whitespace-nowrap *:shrink-0'
            }`}
          >
            {showStatus && (task.archived || task.completed) && (
              <span className="border-surface-600 bg-surface-700 text-surface-300 inline-flex items-center rounded-full border px-1.5 py-0.5 text-[11px] font-medium">
                {task.archived ? 'Archived' : 'Done'}
              </span>
            )}
            {task.tags.map((tagId) => {
              const tag = tags.find((t) => t.id === tagId)
              return tag ? <TagBadge key={tagId} tag={tag} size="sm" /> : null
            })}
            {checklist.total > 0 && (
              <span
                title={`${checklist.done} of ${checklist.total} checklist items done`}
                className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[11px] font-medium ${
                  checklist.done === checklist.total
                    ? 'border-emerald-600 bg-emerald-950 text-emerald-300'
                    : 'border-surface-600 bg-surface-700 text-surface-300'
                }`}
              >
                <svg
                  width="9"
                  height="9"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <polyline points="20 6 9 17 4 12" />
                </svg>
                {checklist.done}/{checklist.total}
              </span>
            )}
            {doneAt ? (
              <span className="border-surface-600 bg-surface-700 text-surface-300 inline-flex items-center rounded-full border px-1.5 py-0.5 text-[11px] font-medium">
                Done {formatTimestamp(doneAt)}
              </span>
            ) : task.dueDate ? (
              <span
                className={`inline-flex items-center rounded-full border px-1.5 py-0.5 text-[11px] font-medium ${
                  dueStatus === 'overdue'
                    ? 'border-red-500 bg-red-950 text-red-300'
                    : dueStatus === 'today'
                      ? 'border-amber-500 bg-amber-950 text-amber-300'
                      : dueStatus === 'soon'
                        ? 'border-sky-500 bg-sky-950 text-sky-300'
                        : 'border-surface-600 bg-surface-700 text-surface-300'
                }`}
              >
                {formatDueDate(task.dueDate)}
              </span>
            ) : null}
          </div>
        )}
      </button>
      {tickets.length > 0 && (
        // Siblings of the card like the complete button: a link can't sit
        // inside a <button>, and clicking one mustn't open the task
        <div className={`relative z-10 flex gap-1 ${compact ? 'flex-wrap' : 'shrink-0'}`}>
          {tickets.map(([url, { label, status }]) => (
            <a
              key={url}
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              tabIndex={tabIndex}
              draggable={false}
              title={isReviewLink(url) ? `${linkStatusLabel(status)}: ${url}` : url}
              aria-label={
                isReviewLink(url) ? `Open ${label} (${linkStatusLabel(status)})` : `Open ${label}`
              }
              className="border-surface-600 bg-surface-700 text-surface-200 hover:border-surface-400 hover:text-surface-100 inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[11px] font-medium transition-colors"
            >
              {isReviewLink(url) ? (
                <LinkStatusIcon status={status} size={10} />
              ) : (
                <svg
                  width="9"
                  height="9"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                  <polyline points="15 3 21 3 21 9" />
                  <line x1="10" y1="14" x2="21" y2="3" />
                </svg>
              )}
              {label}
            </a>
          ))}
        </div>
      )}
      {onToggleComplete && (
        // A sibling of the card, since a <button> can't contain another one
        <button
          onClick={onToggleComplete}
          tabIndex={tabIndex}
          aria-label={task.completed ? `Reopen ${task.title}` : `Complete ${task.title}`}
          title={task.completed ? 'Reopen' : 'Mark complete'}
          className={`${compact ? 'absolute top-2 right-2' : 'relative shrink-0'} z-10 flex h-4.5 w-4.5 items-center justify-center rounded-full border transition-colors group-hover/card:opacity-100 focus:opacity-100 pointer-coarse:opacity-100 ${
            task.completed
              ? 'border-emerald-600 bg-emerald-700 text-emerald-100'
              : 'border-surface-500 text-surface-400 opacity-0 hover:border-emerald-500 hover:text-emerald-400'
          }`}
        >
          <svg
            width="10"
            height="10"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <polyline points="20 6 9 17 4 12" />
          </svg>
        </button>
      )}
    </div>
  )
})

export default TaskCard
