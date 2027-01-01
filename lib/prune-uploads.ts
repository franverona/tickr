import type { TaskRepository } from './db/types'
import type { Task } from './types'
import type { UploadStore } from './upload-store'

// Looser than export's LOCAL_UPLOAD_RE: deleting is irreversible, so any mention
// (absolute URL, unquoted attribute, a task link) keeps the file
const ANY_UPLOAD_RE = /\/uploads\/([\w.-]+)/g

function mentionedUploads(tasks: Task[]): Set<string> {
  const names = new Set<string>()
  for (const task of tasks) {
    const text = [task.description, ...task.urls.map((u) => u.url)].join('\n')
    for (const [, name] of text.matchAll(ANY_UPLOAD_RE)) names.add(name)
  }
  return names
}

// A file this new may belong to an upload whose description isn't saved yet
// (autosave pending, import mid-way), so it's never treated as orphaned
const GRACE_MS = 24 * 60 * 60 * 1000

// Uploads no task description references. Node only (`pnpm uploads:prune`).
export async function findOrphanUploads({
  repo,
  uploads,
  now = Date.now(),
}: {
  repo: TaskRepository
  uploads: UploadStore
  now?: number
}): Promise<{ taskCount: number; orphans: { name: string; bytes: number }[] }> {
  const tasks = await repo.getTasks()
  const referenced = mentionedUploads(tasks)

  const orphans = (await uploads.list())
    .filter((f) => !referenced.has(f.name) && now - f.modifiedMs > GRACE_MS)
    .map(({ name, bytes }) => ({ name, bytes }))
    .sort((a, b) => (a.name < b.name ? -1 : 1))
  return { taskCount: tasks.length, orphans }
}
