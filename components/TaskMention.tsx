import type { Tag, Task } from '@/lib/types'
import { formatDueDate, getDueStatus } from '@/lib/dates'
import TagBadge from './TagBadge'
import { MarkdownLink } from './MdEditor'

// Task ids are UUIDs; any other #hash is a heading anchor
const MENTION_HREF_RE = /^#[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const DUE_CLASS = {
  overdue: 'text-red-300',
  today: 'text-amber-300',
  soon: 'text-sky-300',
} as const

function stateLabel(task: Task): string {
  if (task.isDoc) return 'doc'
  if (task.archived) return 'archived'
  if (task.completed) return 'done'
  return 'active'
}

type TaskMentionProps = React.AnchorHTMLAttributes<HTMLAnchorElement> & {
  tasks: Task[]
  tags: Tag[]
}

/** A markdown link that renders `[title](#task-id)` as a preview card of that task */
export default function TaskMention({ tasks, tags, ...props }: TaskMentionProps) {
  const href = props.href ?? ''
  if (!MENTION_HREF_RE.test(href)) return <MarkdownLink {...props} />

  const task = tasks.find((t) => t.id === href.slice(1))
  if (!task) {
    return (
      <span title="Missing task" className="text-surface-500 line-through">
        {props.children}
      </span>
    )
  }

  const dueStatus = getDueStatus(task.dueDate, task.completed)
  const taskTags = task.tags.flatMap((id) => tags.find((t) => t.id === id) ?? [])
  return (
    <a
      href={href}
      title={`Open "${task.title}"`}
      className="border-surface-600 bg-surface-800 hover:border-surface-500 hover:bg-surface-700 inline-flex max-w-full flex-wrap items-center gap-1.5 rounded-md border px-2 py-0.5 align-middle text-sm no-underline!"
    >
      <span className={`text-surface-100 truncate ${task.completed ? 'line-through' : ''}`}>
        {task.title}
      </span>
      <span className="text-surface-400 text-xs">{stateLabel(task)}</span>
      {taskTags.map((tag) => (
        <TagBadge key={tag.id} tag={tag} size="sm" />
      ))}
      {task.dueDate && (
        <span className={`text-xs ${dueStatus ? DUE_CLASS[dueStatus] : 'text-surface-400'}`}>
          {formatDueDate(task.dueDate)}
        </span>
      )}
    </a>
  )
}
