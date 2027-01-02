'use client'

import { useState, useRef, useEffect, useId } from 'react'
import { createTask } from '@/app/actions'
import type { Tag, Task } from '@/lib/types'
import TagSelector from './TagSelector'
import CloseIcon from './CloseIcon'
import { sanitizeMarkdown } from '@/lib/markdown-sanitize'
import { MDEditor, MarkdownLink } from './MdEditor'
import { suggestLabel } from '@/lib/suggestLabel'
import { useFocusTrap } from '@/lib/useFocusTrap'

interface DraftLink {
  url: string
  label: string
}

interface CreateTaskModalProps {
  tags: Tag[]
  onCreated: (task: Task) => void
  onClose: () => void
  onTagCreated: (tag: Tag) => void
  isDoc?: boolean
}

export default function CreateTaskModal({
  tags,
  onCreated,
  onClose,
  onTagCreated,
  isDoc = false,
}: CreateTaskModalProps) {
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [selectedTags, setSelectedTags] = useState<string[]>([])
  const [links, setLinks] = useState<DraftLink[]>([])
  const [urlDraft, setUrlDraft] = useState('')
  const [urlLabelDraft, setUrlLabelDraft] = useState('')
  const [isPending, setIsPending] = useState(false)
  const [error, setError] = useState('')
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false)
  const titleRef = useRef<HTMLInputElement>(null)
  const modalRef = useFocusTrap<HTMLDivElement>(titleRef)
  const headingId = useId()

  const isDirty =
    title.trim() !== '' ||
    description.trim() !== '' ||
    selectedTags.length > 0 ||
    links.length > 0 ||
    urlDraft.trim() !== '' ||
    dueDate !== ''

  function requestClose() {
    if (isDirty) setShowDiscardConfirm(true)
    else onClose()
  }

  function linksWithDraft(): DraftLink[] {
    const url = urlDraft.trim()
    if (!url) return links
    return [...links, { url, label: urlLabelDraft.trim() || suggestLabel(url) || url }]
  }

  function handleAddLink() {
    if (!urlDraft.trim()) return
    setLinks(linksWithDraft())
    setUrlDraft('')
    setUrlLabelDraft('')
  }

  function handleRemoveLink(index: number) {
    setLinks((prev) => prev.filter((_, i) => i !== index))
  }

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const activeEl = document.activeElement
      const isTyping =
        activeEl instanceof HTMLInputElement ||
        activeEl instanceof HTMLTextAreaElement ||
        (activeEl instanceof HTMLElement && activeEl.isContentEditable)
      if (isTyping) return
      requestClose()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose, isDirty])

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!title.trim()) {
      setError('Title is required')
      return
    }
    setIsPending(true)
    try {
      const task = await createTask({
        title: title.trim(),
        description,
        tags: selectedTags,
        dueDate: dueDate || null,
        isDoc,
        urls: linksWithDraft(),
      })
      onCreated(task)
    } catch {
      setError('Failed to create task — please try again')
    } finally {
      setIsPending(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) requestClose()
      }}
    >
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        className="border-surface-600 bg-surface-800 flex max-h-[95vh] w-full max-w-3xl flex-col rounded-xl border shadow-2xl"
      >
        <div className="border-surface-700 flex items-center justify-between border-b px-5 py-3">
          <h2
            id={headingId}
            className="text-surface-100 text-sm font-semibold tracking-wide uppercase"
          >
            {isDoc ? 'New Doc' : 'New Task'}
          </h2>
          <button
            onClick={requestClose}
            aria-label="Close"
            className="text-surface-400 hover:text-surface-100 flex transition-colors"
          >
            <CloseIcon size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-1 flex-col overflow-hidden">
          <div className="flex-1 space-y-4 overflow-y-auto p-5">
            <div>
              <input
                ref={titleRef}
                type="text"
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value)
                  setError('')
                }}
                placeholder="Task title"
                className="border-surface-600 bg-surface-700 text-surface-100 placeholder:text-surface-500 focus:border-surface-400 w-full rounded-lg border px-3 py-2 text-base focus:outline-none"
              />
              {error && <p className="mt-1 text-xs text-red-400">{error}</p>}
            </div>

            <div>
              <label className="text-surface-400 mb-2 block text-xs tracking-wide uppercase">
                Tags
              </label>
              <TagSelector
                tags={tags}
                selected={selectedTags}
                onChange={setSelectedTags}
                onTagCreated={onTagCreated}
              />
            </div>

            {!isDoc && (
              <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
                <label className="text-surface-400 text-xs tracking-wide uppercase sm:w-16 sm:shrink-0">
                  Due date
                </label>
                <input
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="border-surface-600 bg-surface-700 text-surface-100 focus:border-surface-400 rounded-md border px-2 py-1 text-sm focus:outline-none"
                />
              </div>
            )}

            <div>
              <label className="text-surface-400 mb-2 block text-xs tracking-wide uppercase">
                Links
              </label>
              {links.length > 0 && (
                <ul className="mb-2 space-y-1">
                  {links.map((link, i) => (
                    <li
                      key={i}
                      className="border-surface-600 bg-surface-700 flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-sm"
                    >
                      <span className="text-surface-200 truncate">
                        {link.label} <span className="text-surface-500 truncate">{link.url}</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRemoveLink(i)}
                        aria-label="Remove link"
                        className="text-surface-400 hover:text-surface-100 flex shrink-0"
                      >
                        <CloseIcon />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex gap-2">
                <input
                  type="text"
                  value={urlDraft}
                  onChange={(e) => setUrlDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      handleAddLink()
                    }
                  }}
                  placeholder="https://…"
                  className="border-surface-600 bg-surface-700 text-surface-100 placeholder:text-surface-500 focus:border-surface-400 flex-1 rounded-md border px-2.5 py-1.5 text-sm focus:outline-none"
                />
                <input
                  type="text"
                  value={urlLabelDraft}
                  onChange={(e) => setUrlLabelDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      handleAddLink()
                    }
                  }}
                  placeholder={suggestLabel(urlDraft) || 'Label'}
                  className="border-surface-600 bg-surface-700 text-surface-100 placeholder:text-surface-500 focus:border-surface-400 w-32 rounded-md border px-2.5 py-1.5 text-sm focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleAddLink}
                  disabled={!urlDraft.trim()}
                  className="bg-surface-700 text-surface-200 hover:bg-surface-600 shrink-0 rounded-md px-3 py-1.5 text-sm font-medium transition-colors disabled:opacity-50"
                >
                  Add
                </button>
              </div>
            </div>

            <div>
              <label className="text-surface-400 mb-2 block text-xs tracking-wide uppercase">
                Description
              </label>
              <div data-color-mode="dark">
                <MDEditor
                  value={description}
                  onChange={(val) => setDescription(val || '')}
                  height={240}
                  preview="edit"
                  previewOptions={{
                    rehypePlugins: [sanitizeMarkdown],
                    components: { a: MarkdownLink },
                  }}
                />
              </div>
            </div>
          </div>

          <div className="border-surface-700 flex items-center justify-end gap-2 border-t px-5 py-3">
            {showDiscardConfirm ? (
              <>
                <span key="label" className="text-surface-400 mr-auto text-sm">
                  Discard this task?
                </span>
                <button
                  key="keep-editing"
                  type="button"
                  onClick={() => setShowDiscardConfirm(false)}
                  className="bg-surface-700 text-surface-200 hover:bg-surface-600 rounded-lg px-4 py-1.5 text-sm font-medium transition-colors"
                >
                  Keep Editing
                </button>
                <button
                  key="discard"
                  type="button"
                  onClick={onClose}
                  className="rounded-lg bg-red-700 px-4 py-1.5 text-sm font-medium text-red-100 transition-colors hover:bg-red-600"
                >
                  Discard
                </button>
              </>
            ) : (
              <>
                {/* Explicit keys: without them React reconciles "Keep
                    Editing" (type="button") into this same-position "Create
                    Task" (type="submit") in place rather than replacing the
                    node — mutating a button's type mid-click makes the
                    browser treat that same click as a form submit. */}
                <button
                  key="cancel"
                  type="button"
                  onClick={requestClose}
                  className="bg-surface-700 text-surface-200 hover:bg-surface-600 rounded-lg px-4 py-1.5 text-sm font-medium transition-colors"
                >
                  Cancel
                </button>
                <button
                  key="submit"
                  type="submit"
                  disabled={isPending}
                  className="bg-primary-600 text-surface-900 hover:bg-primary-500 rounded-lg px-4 py-1.5 text-sm font-medium transition-colors disabled:opacity-50"
                >
                  {isPending ? 'Creating…' : isDoc ? 'Create Doc' : 'Create Task'}
                </button>
              </>
            )}
          </div>
        </form>
      </div>
    </div>
  )
}
