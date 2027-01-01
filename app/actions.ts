'use server'

import { cookies, headers } from 'next/headers'
import { after } from 'next/server'
import { hasAccess } from '@/lib/auth'
import { getRepository } from '@/lib/db'
import { autoArchiveCutoff, autoArchiveWeeks } from '@/lib/auto-archive'
import { TagNameError } from '@/lib/db/slug'
import { markLinksChanged, pollLinkSync, type LinkStatusChange } from '@/lib/link-sync'
import { isLinkStatus, type LinkStatus, type Tag, type Task } from '@/lib/types'
import type { ImportedTag, ImportedTask } from '@/lib/import'

// Every action must get the repository here: an action is a public endpoint
async function repository() {
  if (!hasAccess(await headers(), await cookies())) throw new Error('Unauthorized')
  return getRepository()
}

export async function getTags(): Promise<Tag[]> {
  return (await repository()).getTags()
}

// Duplicate/invalid names come back as { error }: production redacts thrown messages
async function tagNameErrorAsResult(op: Promise<Tag>): Promise<Tag | { error: string }> {
  try {
    return await op
  } catch (err) {
    if (err instanceof TagNameError) return { error: err.message }
    throw err
  }
}

export async function createTag(data: {
  label: string
  color: string
}): Promise<Tag | { error: string }> {
  return tagNameErrorAsResult((await repository()).createTag(data))
}

export async function updateTag(
  id: string,
  data: { label?: string; color?: string },
): Promise<Tag | { error: string }> {
  return tagNameErrorAsResult((await repository()).updateTag(id, data))
}

export async function deleteTag(id: string): Promise<void> {
  return (await repository()).deleteTag(id)
}

// Only the initial page load auto-archives; exports read tasks as they are
export async function getTasks(options?: { autoArchive?: boolean }): Promise<Task[]> {
  const repo = await repository()
  const cutoff = options?.autoArchive ? autoArchiveCutoff(new Date(), autoArchiveWeeks()) : null
  if (cutoff) await repo.archiveCompletedBefore(cutoff)
  return repo.getTasks()
}

export async function createTask(data: {
  title: string
  description: string
  tags: string[]
  dueDate?: string | null
  isDoc?: boolean
  urls?: { url: string; label: string }[]
}): Promise<Task> {
  const task = await (await repository()).createTask(data)
  if (data.urls?.length) markLinksChanged()
  return task
}

export async function updateTask(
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
): Promise<Task> {
  return (await repository()).updateTask(id, data)
}

export async function reorderTasks(orderedIds: string[]): Promise<void> {
  return (await repository()).reorderTasks(orderedIds)
}

export async function deleteTask(id: string): Promise<void> {
  return (await repository()).deleteTask(id)
}

// shortcut: per-item Promise.allSettled, not bulk SQL; batch per backend if selections reach the hundreds
export interface BulkUpdateResult {
  succeeded: Task[]
  failedIds: string[]
}

export async function updateTasks(
  ids: string[],
  data: Partial<{
    title: string
    description: string
    tags: string[]
    completed: boolean
    archived: boolean
    isDoc: boolean
    dueDate: string | null
  }>,
): Promise<BulkUpdateResult> {
  const repo = await repository()
  const results = await Promise.allSettled(ids.map((id) => repo.updateTask(id, data)))
  const succeeded: Task[] = []
  const failedIds: string[] = []
  results.forEach((result, i) => {
    if (result.status === 'fulfilled') succeeded.push(result.value)
    else failedIds.push(ids[i])
  })
  return { succeeded, failedIds }
}

export interface BulkDeleteResult {
  succeededIds: string[]
  failedIds: string[]
}

export async function deleteTasks(ids: string[]): Promise<BulkDeleteResult> {
  const repo = await repository()
  const results = await Promise.allSettled(ids.map((id) => repo.deleteTask(id)))
  const succeededIds: string[] = []
  const failedIds: string[] = []
  results.forEach((result, i) => {
    if (result.status === 'fulfilled') succeededIds.push(ids[i])
    else failedIds.push(ids[i])
  })
  return { succeededIds, failedIds }
}

export async function addTaskUrl(
  taskId: string,
  data: { url: string; label: string },
): Promise<Task> {
  const task = await (await repository()).addTaskUrl(taskId, data)
  markLinksChanged()
  return task
}

export async function deleteTaskUrl(taskId: string, urlId: string): Promise<Task> {
  return (await repository()).deleteTaskUrl(taskId, urlId)
}

export async function updateTaskUrl(
  taskId: string,
  urlId: string,
  data: { url: string; label: string },
): Promise<Task> {
  const task = await (await repository()).updateTaskUrl(taskId, urlId, data)
  markLinksChanged()
  return task
}

export async function setTaskUrlStatus(
  taskId: string,
  urlId: string,
  status: LinkStatus | null,
): Promise<Task> {
  const repo = await repository()
  // Server Actions take any client value; only these reach the database
  if (status !== null && !isLinkStatus(status)) throw new Error('Invalid link status')
  return repo.setTaskUrlStatus(taskId, urlId, status)
}

// Throttled and run in the background on the server, and never throws, so the page can call it
// freely; `running` means call again to collect the rest
export async function syncLinkStatuses(): Promise<{
  changes: LinkStatusChange[]
  running: boolean
}> {
  // Vercel can suspend the server once it has answered, cutting the sync short
  return pollLinkSync(await repository(), (run) => after(() => run))
}

export async function importTasks(
  items: ImportedTask[],
  overrideAll = false,
  tags: ImportedTag[] = [],
): Promise<{ imported: number; tasks: Task[]; tags: Tag[] }> {
  const repo = await repository()
  // An empty file (e.g. an empty backup) would turn an override into a plain wipe
  if (overrideAll && items.length === 0) throw new Error('Nothing to import: no tasks')
  return repo.importTasks(items, overrideAll, tags)
}
