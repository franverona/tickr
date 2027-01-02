import { randomUUID } from 'crypto'
import { Kysely, sql } from 'kysely'
import type { TagsTable, TaskUrlsTable, TaskTagsTable, TasksTable, TaskRepository } from '../types'
import type { LinkStatus, Tag, Task, TaskUrl } from '../../types'
import type { ImportedTag, ImportedTask } from '../../import'
import { COLOR_PALETTE } from '../../constants'
import { planImportIds } from '../mentions'
import { slugify, TagNameError, uniqueSlug } from '../slug'

// Generic over how completed/archived is stored: boolean on Postgres, 0|1 elsewhere
export interface SqlSchema<Bool> {
  tasks: TasksTable<Bool>
  tags: TagsTable
  task_urls: TaskUrlsTable
  task_tags: TaskTagsTable
}

export interface SqlRepositoryConfig<Bool> {
  ensureSchema: (kysely: Kysely<SqlSchema<Bool>>) => Promise<void>
  boolIn: (b: boolean) => Bool
  boolOut: (v: Bool) => boolean
  /** MySQL has no ON CONFLICT */
  tagConflictStrategy: 'onConflict' | 'ignore'
}

export function createSqlTaskRepository<Bool>(
  kysely: Kysely<SqlSchema<Bool>>,
  config: SqlRepositoryConfig<Bool>,
): TaskRepository {
  const { ensureSchema, boolIn, boolOut, tagConflictStrategy } = config

  async function ready(): Promise<Kysely<SqlSchema<Bool>>> {
    await ensureSchema(kysely)
    return kysely
  }

  // `unknown` + a cast in boolOut: Kysely's column-type wrappers can't resolve
  // back to a bare `Bool` type parameter
  type TaskRow = Omit<TasksTable<Bool>, 'completed' | 'archived' | 'is_doc'> & {
    completed: unknown
    archived: unknown
    is_doc: unknown
  }

  function rowToTask(row: TaskRow, tags: string[], urls: TaskUrl[]): Task {
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      tags,
      completed: boolOut(row.completed as Bool),
      archived: boolOut(row.archived as Bool),
      isDoc: boolOut(row.is_doc as Bool),
      dueDate: row.due_date ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      completedAt: row.completed_at,
      archivedAt: row.archived_at,
      urls,
    }
  }

  async function getTaskTagIds(db: Kysely<SqlSchema<Bool>>, taskId: string): Promise<string[]> {
    const rows = await db
      .selectFrom('task_tags')
      .select('tag_id')
      .where('task_id', '=', taskId)
      .orderBy('position', 'asc')
      .execute()
    return rows.map((r) => r.tag_id)
  }

  // A link change is a task change: bump updated_at with it, as Firestore does
  async function changeTaskUrls(
    taskId: string,
    change: (trx: Kysely<SqlSchema<Bool>>, now: string) => Promise<unknown>,
  ): Promise<Task> {
    const db = await ready()
    const now = new Date().toISOString()
    await db.transaction().execute(async (trx) => {
      await change(trx, now)
      await trx.updateTable('tasks').set({ updated_at: now }).where('id', '=', taskId).execute()
    })
    const row = await db
      .selectFrom('tasks')
      .selectAll()
      .where('id', '=', taskId)
      .executeTakeFirstOrThrow()
    return rowToTask(row, await getTaskTagIds(db, taskId), await getTaskUrls(db, taskId))
  }

  // status only when set, so links read back the same as Firestore's
  function rowToUrl(row: Pick<TaskUrlsTable, 'id' | 'url' | 'label' | 'status'>): TaskUrl {
    const { status, ...url } = row
    return status ? { ...url, status } : url
  }

  async function getTaskUrls(db: Kysely<SqlSchema<Bool>>, taskId: string): Promise<TaskUrl[]> {
    const rows = await db
      .selectFrom('task_urls')
      .select(['id', 'url', 'label', 'status'])
      .where('task_id', '=', taskId)
      .orderBy('created_at', 'asc')
      .execute()
    return rows.map(rowToUrl)
  }

  async function buildTagMap(db: Kysely<SqlSchema<Bool>>): Promise<Map<string, string[]>> {
    const rows = await db
      .selectFrom('task_tags')
      .select(['task_id', 'tag_id'])
      .orderBy('position', 'asc')
      .execute()
    const map = new Map<string, string[]>()
    for (const row of rows) {
      const arr = map.get(row.task_id) ?? []
      arr.push(row.tag_id)
      map.set(row.task_id, arr)
    }
    return map
  }

  async function buildUrlMap(db: Kysely<SqlSchema<Bool>>): Promise<Map<string, TaskUrl[]>> {
    const rows = await db
      .selectFrom('task_urls')
      .select(['id', 'task_id', 'url', 'label', 'status'])
      .orderBy('created_at', 'asc')
      .execute()
    const map = new Map<string, TaskUrl[]>()
    for (const { task_id, ...row } of rows) {
      const arr = map.get(task_id) ?? []
      arr.push(rowToUrl(row))
      map.set(task_id, arr)
    }
    return map
  }

  return {
    async getTags(): Promise<Tag[]> {
      const db = await ready()
      return db
        .selectFrom('tags')
        .select(['id', 'label', 'color'])
        .orderBy('created_at', 'asc')
        .execute()
    },

    async createTag(data: { label: string; color: string }): Promise<Tag> {
      const db = await ready()
      const slug = slugify(data.label)
      if (!slug) throw new TagNameError('Invalid tag name')

      const tags = await db.selectFrom('tags').select(['id', 'label']).execute()
      const key = data.label.trim().toLowerCase()
      if (tags.some((t) => t.label.toLowerCase() === key))
        throw new TagNameError(`A tag named "${data.label}" already exists`)
      const id = uniqueSlug(slug, new Set(tags.map((t) => t.id)))

      const now = new Date().toISOString()
      await db
        .insertInto('tags')
        .values({ id, label: data.label.trim(), color: data.color, created_at: now })
        .execute()

      return { id, label: data.label.trim(), color: data.color }
    },

    async updateTag(id: string, data: { label?: string; color?: string }): Promise<Tag> {
      const db = await ready()
      const current = await db
        .selectFrom('tags')
        .select(['id', 'label', 'color'])
        .where('id', '=', id)
        .executeTakeFirst()
      if (!current) throw new Error(`Tag ${id} not found`)

      const label = data.label?.trim() ?? current.label
      const color = data.color ?? current.color

      // Import matches tags by lowercased label, so two tags must never share one
      if (label.toLowerCase() !== current.label.toLowerCase()) {
        const tags = await db.selectFrom('tags').select(['id', 'label']).execute()
        if (tags.some((t) => t.id !== id && t.label.toLowerCase() === label.toLowerCase()))
          throw new TagNameError(`A tag named "${label}" already exists`)
      }

      await db.updateTable('tags').set({ label, color }).where('id', '=', id).execute()
      return { id, label, color }
    },

    async deleteTag(id: string): Promise<void> {
      const db = await ready()
      await db.transaction().execute(async (trx) => {
        await trx.deleteFrom('task_tags').where('tag_id', '=', id).execute()
        await trx.deleteFrom('tags').where('id', '=', id).execute()
      })
    },

    async getTasks(): Promise<Task[]> {
      const db = await ready()
      const rows = await db.selectFrom('tasks').selectAll().orderBy('sort_order', 'asc').execute()
      const tagMap = await buildTagMap(db)
      const urlMap = await buildUrlMap(db)
      return rows.map((row) => rowToTask(row, tagMap.get(row.id) ?? [], urlMap.get(row.id) ?? []))
    },

    async createTask(data: {
      title: string
      description: string
      tags: string[]
      dueDate?: string | null
      isDoc?: boolean
      urls?: { url: string; label: string }[]
    }): Promise<Task> {
      const db = await ready()
      const id = randomUUID()
      const now = new Date().toISOString()

      const minRow = await db
        .selectFrom('tasks')
        .select((eb) => eb.fn.min('sort_order').as('min'))
        .where('completed', '=', boolIn(false) as never)
        .executeTakeFirstOrThrow()
      const sortOrder = minRow.min !== null ? minRow.min - 1000 : 0

      await db.transaction().execute(async (trx) => {
        await trx
          .insertInto('tasks')
          .values({
            id,
            title: data.title,
            description: data.description,
            completed: boolIn(false),
            archived: boolIn(false),
            is_doc: boolIn(data.isDoc ?? false),
            due_date: data.isDoc ? null : (data.dueDate ?? null),
            created_at: now,
            updated_at: now,
            completed_at: null,
            archived_at: null,
            sort_order: sortOrder,
          } as never)
          .execute()

        // Set: a repeated tag id would break the task_tags primary key
        for (const [i, tagId] of [...new Set(data.tags)].entries()) {
          await trx
            .insertInto('task_tags')
            .values({ task_id: id, tag_id: tagId, position: i })
            .execute()
        }

        // Links and tags are read back ordered by created_at, so each gets its own
        // millisecond: Postgres and MySQL don't keep insertion order on ties
        for (const [i, link] of (data.urls ?? []).entries()) {
          await trx
            .insertInto('task_urls')
            .values({
              id: randomUUID(),
              task_id: id,
              url: link.url.trim(),
              label: link.label.trim(),
              created_at: new Date(Date.parse(now) + i).toISOString(),
            })
            .execute()
        }
      })

      const row = await db
        .selectFrom('tasks')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
      return rowToTask(row, await getTaskTagIds(db, id), await getTaskUrls(db, id))
    },

    async updateTask(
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
      const db = await ready()
      // A doc is never done, archived or due
      if (data.isDoc) data = { ...data, completed: false, archived: false, dueDate: null }
      const now = new Date().toISOString()

      // Only the given columns, no read-then-merge, so concurrent saves of
      // different fields don't clobber each other
      const patch: Record<string, unknown> = { updated_at: now }
      if (data.title !== undefined) patch.title = data.title
      if (data.description !== undefined) patch.description = data.description
      // Timestamps record when a flag flipped, so setting it to the value it
      // already has must keep them. This read decides only that.
      const current =
        data.completed !== undefined || data.archived !== undefined
          ? await db
              .selectFrom('tasks')
              .select(['completed', 'archived'])
              .where('id', '=', id)
              .executeTakeFirst()
          : undefined
      if (data.completed !== undefined) {
        patch.completed = boolIn(data.completed)
        if (!current || boolOut(current.completed as Bool) !== data.completed)
          patch.completed_at = data.completed ? now : null
      }
      if (data.archived !== undefined) {
        patch.archived = boolIn(data.archived)
        if (!current || boolOut(current.archived as Bool) !== data.archived)
          patch.archived_at = data.archived ? now : null
      }
      if (data.dueDate !== undefined) patch.due_date = data.dueDate
      if (data.isDoc !== undefined) patch.is_doc = boolIn(data.isDoc)

      await db.transaction().execute(async (trx) => {
        const result = await trx
          .updateTable('tasks')
          .set(patch as never)
          .where('id', '=', id)
          .executeTakeFirst()
        if (!result || !result.numUpdatedRows) throw new Error(`Task ${id} not found`)

        if (data.tags !== undefined) {
          await trx.deleteFrom('task_tags').where('task_id', '=', id).execute()
          for (const [i, tagId] of [...new Set(data.tags)].entries()) {
            await trx
              .insertInto('task_tags')
              .values({ task_id: id, tag_id: tagId, position: i })
              .execute()
          }
        }
      })

      const updated = await db
        .selectFrom('tasks')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
      return rowToTask(updated, await getTaskTagIds(db, id), await getTaskUrls(db, id))
    },

    async reorderTasks(orderedIds: string[]): Promise<void> {
      if (orderedIds.length === 0) return
      const db = await ready()
      // One UPDATE ... CASE, not a round trip per task. sql.lit: as untyped params,
      // Postgres resolves the CASE as text and refuses it for an integer column.
      const whenClauses = orderedIds.map((id, i) => sql`WHEN ${id} THEN ${sql.lit(i * 1000)}`)
      await sql`
        UPDATE tasks
        SET sort_order = CASE id ${sql.join(whenClauses, sql` `)} END
        WHERE id IN (${sql.join(orderedIds)})
      `.execute(db)
    },

    async archiveCompletedBefore(cutoff: string): Promise<void> {
      const db = await ready()
      const now = new Date().toISOString()
      await db
        .updateTable('tasks')
        .set({ archived: boolIn(true), archived_at: now, updated_at: now } as never)
        .where('completed', '=', boolIn(true) as never)
        .where('archived', '=', boolIn(false) as never)
        .where('is_doc', '=', boolIn(false) as never)
        .where('completed_at', '<', cutoff)
        .execute()
    },

    async deleteTask(id: string): Promise<void> {
      const db = await ready()
      await db.deleteFrom('tasks').where('id', '=', id).execute()
    },

    async addTaskUrl(taskId: string, data: { url: string; label: string }): Promise<Task> {
      return changeTaskUrls(taskId, (trx, now) =>
        trx
          .insertInto('task_urls')
          .values({
            id: randomUUID(),
            task_id: taskId,
            url: data.url.trim(),
            label: data.label.trim(),
            created_at: now,
          })
          .execute(),
      )
    },

    async deleteTaskUrl(taskId: string, urlId: string): Promise<Task> {
      return changeTaskUrls(taskId, (trx) =>
        trx.deleteFrom('task_urls').where('id', '=', urlId).where('task_id', '=', taskId).execute(),
      )
    },

    async updateTaskUrl(
      taskId: string,
      urlId: string,
      data: { url: string; label: string },
    ): Promise<Task> {
      const url = data.url.trim()
      return changeTaskUrls(taskId, async (trx) => {
        // A new URL is a different MR: its old merged/closed status would stop the sync checking it
        await trx
          .updateTable('task_urls')
          .set({ status: null })
          .where('id', '=', urlId)
          .where('task_id', '=', taskId)
          .where('url', '!=', url)
          .execute()
        await trx
          .updateTable('task_urls')
          .set({ url, label: data.label.trim() })
          .where('id', '=', urlId)
          .where('task_id', '=', taskId)
          .execute()
      })
    },

    async setTaskUrlStatus(
      taskId: string,
      urlId: string,
      status: LinkStatus | null,
      expectedUrl?: string,
    ): Promise<Task> {
      return changeTaskUrls(taskId, (trx) => {
        const update = trx
          .updateTable('task_urls')
          .set({ status })
          .where('id', '=', urlId)
          .where('task_id', '=', taskId)
        return (
          expectedUrl === undefined ? update : update.where('url', '=', expectedUrl)
        ).execute()
      })
    },

    async importTasks(
      items: ImportedTask[],
      overrideAll = false,
      extraTags: ImportedTag[] = [],
    ): Promise<{ imported: number; tasks: Task[]; tags: Tag[] }> {
      const db = await ready()
      const importedTags = [...items.flatMap((item) => item.tags), ...extraTags]
      const now = new Date().toISOString()

      let imported = 0

      // One transaction for the wipe and the inserts, so a failed override
      // import rolls back to the previous data instead of leaving it empty.
      await db.transaction().execute(async (trx) => {
        if (overrideAll) {
          await trx.deleteFrom('task_urls').execute()
          await trx.deleteFrom('task_tags').execute()
          await trx.deleteFrom('tasks').execute()
          await trx.deleteFrom('tags').execute()
        }

        const existingTags = await trx
          .selectFrom('tags')
          .select(['id', 'label', 'color'])
          .orderBy('created_at', 'asc')
          .execute()
        let colorIndex = existingTags.length
        const tagMap = new Map<string, string>() // label.toLowerCase() → id
        for (const tag of existingTags) {
          tagMap.set(tag.label.toLowerCase(), tag.id)
        }

        const takenIds = new Set(existingTags.map((t) => t.id))

        const validColors = new Set<string>(COLOR_PALETTE.map((c) => c.classes))
        const tagsToCreate: Array<{ id: string; label: string; color: string }> = []
        for (const { label, color: importedColor } of importedTags) {
          const key = label.toLowerCase()
          if (tagMap.has(key)) continue
          const slug = slugify(label)
          if (!slug) continue
          const id = uniqueSlug(slug, takenIds)
          takenIds.add(id)
          let color: string
          if (validColors.has(importedColor)) {
            color = importedColor
          } else {
            color = COLOR_PALETTE[colorIndex % COLOR_PALETTE.length].classes
            colorIndex++
          }
          tagsToCreate.push({ id, label: label.trim(), color })
          tagMap.set(key, id)
        }

        const maxRow = await trx
          .selectFrom('tasks')
          .select((eb) => eb.fn.max('sort_order').as('max'))
          .executeTakeFirstOrThrow()
        let sortOrder = (maxRow.max ?? -1000) + 1000

        // One millisecond each, like createTask's links: ties have no stable order
        for (const [i, tag] of tagsToCreate.entries()) {
          const insert = trx.insertInto('tags').values({
            id: tag.id,
            label: tag.label,
            color: tag.color,
            created_at: new Date(Date.parse(now) + i).toISOString(),
          })
          await (
            tagConflictStrategy === 'ignore'
              ? insert.ignore()
              : insert.onConflict((oc) => oc.doNothing())
          ).execute()
        }
        const { newIds, remap } = planImportIds(items)
        for (const [i, item] of items.entries()) {
          if (!item.title.trim()) continue
          // Set: labels that differ only in case ("Bug; bug") map to one id
          const tagIds = [
            ...new Set(
              item.tags
                .map(({ label }) => tagMap.get(label.toLowerCase()))
                .filter((id): id is string => id !== undefined),
            ),
          ]

          const taskId = newIds[i]
          await trx
            .insertInto('tasks')
            .values({
              id: taskId,
              title: item.title.trim(),
              description: remap(item.description),
              completed: boolIn(item.completed),
              archived: boolIn(item.archived),
              is_doc: boolIn(item.isDoc ?? false),
              due_date: item.dueDate ?? null,
              created_at: item.createdAt ?? item.completedAt ?? now,
              updated_at: item.updatedAt ?? now,
              completed_at: item.completed ? (item.completedAt ?? now) : null,
              archived_at: item.archived ? (item.archivedAt ?? now) : null,
              sort_order: sortOrder,
            } as never)
            .execute()

          for (let i = 0; i < tagIds.length; i++) {
            await trx
              .insertInto('task_tags')
              .values({ task_id: taskId, tag_id: tagIds[i], position: i })
              .execute()
          }

          for (const [i, link] of item.links.entries()) {
            await trx
              .insertInto('task_urls')
              .values({
                id: randomUUID(),
                task_id: taskId,
                url: link.url,
                label: link.label,
                status: link.status ?? null,
                created_at: new Date(Date.parse(now) + i).toISOString(),
              })
              .execute()
          }
          sortOrder += 1000
          imported++
        }
      })

      const allRows = await db
        .selectFrom('tasks')
        .selectAll()
        .orderBy('sort_order', 'asc')
        .execute()
      const tagMapAll = await buildTagMap(db)
      const urlMap = await buildUrlMap(db)
      const allTags = await db
        .selectFrom('tags')
        .select(['id', 'label', 'color'])
        .orderBy('created_at', 'asc')
        .execute()

      return {
        imported,
        tasks: allRows.map((r) => rowToTask(r, tagMapAll.get(r.id) ?? [], urlMap.get(r.id) ?? [])),
        tags: allTags,
      }
    },
  }
}
