import type { LinkStatus, Tag, Task } from '../types'
import type { ImportedTag, ImportedTask } from '../import'

// completed/archived: 0|1 on SQLite/MySQL, boolean on Postgres

export interface TasksTable<Bool = number> {
  id: string
  title: string
  description: string
  completed: Bool
  archived: Bool
  is_doc: Bool
  due_date: string | null
  created_at: string
  updated_at: string
  completed_at: string | null
  archived_at: string | null
  sort_order: number | null
}

export interface TagsTable {
  id: string
  label: string
  color: string
  created_at: string
}

export interface TaskUrlsTable {
  id: string
  task_id: string
  url: string
  label: string
  status: LinkStatus | null
  created_at: string
}

export interface TaskTagsTable {
  task_id: string
  tag_id: string
  position: number
}

export interface DbSchema {
  tasks: TasksTable
  tags: TagsTable
  task_urls: TaskUrlsTable
  task_tags: TaskTagsTable
}

export type DbType = 'sqlite' | 'postgres' | 'mysql' | 'firestore'

export interface TaskRepository {
  getTags(): Promise<Tag[]>
  createTag(data: { label: string; color: string }): Promise<Tag>
  updateTag(id: string, data: { label?: string; color?: string }): Promise<Tag>
  deleteTag(id: string): Promise<void>

  getTasks(): Promise<Task[]>
  createTask(data: {
    title: string
    description: string
    tags: string[]
    dueDate?: string | null
    isDoc?: boolean
    urls?: { url: string; label: string }[]
  }): Promise<Task>
  updateTask(
    id: string,
    data: Partial<{
      title: string
      description: string
      tags: string[]
      completed: boolean
      archived: boolean
      isDoc: boolean
      dueDate: string | null
    }>,
  ): Promise<Task>
  reorderTasks(orderedIds: string[]): Promise<void>
  // Done tasks (not docs) whose completedAt is strictly before `cutoff`
  archiveCompletedBefore(cutoff: string): Promise<void>
  deleteTask(id: string): Promise<void>

  addTaskUrl(taskId: string, data: { url: string; label: string }): Promise<Task>
  deleteTaskUrl(taskId: string, urlId: string): Promise<Task>
  updateTaskUrl(taskId: string, urlId: string, data: { url: string; label: string }): Promise<Task>
  // With `expectedUrl`, a link whose URL is no longer that one keeps its status
  setTaskUrlStatus(
    taskId: string,
    urlId: string,
    status: LinkStatus | null,
    expectedUrl?: string,
  ): Promise<Task>

  importTasks(
    items: ImportedTask[],
    overrideAll?: boolean,
    tags?: ImportedTag[],
  ): Promise<{ imported: number; tasks: Task[]; tags: Tag[] }>
}
