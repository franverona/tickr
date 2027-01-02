import type { Task } from '@/lib/types'

// `query` and the tag labels must already be lowercase
export function matchesSearch(task: Task, query: string, tagLabelById: Map<string, string>) {
  return (
    task.title.toLowerCase().includes(query) ||
    task.description.toLowerCase().includes(query) ||
    task.tags.some((id) => tagLabelById.get(id)?.includes(query)) ||
    // URLs too: Jira keys and MR numbers often only appear there
    task.urls.some(
      (url) => url.label.toLowerCase().includes(query) || url.url.toLowerCase().includes(query),
    )
  )
}
