import Database from 'better-sqlite3'
import { Kysely, MysqlDialect, PostgresDialect, SqliteDialect } from 'kysely'
import { createPool } from 'mysql2'
import { createConnection } from 'mysql2/promise'
import { Firestore } from '@google-cloud/firestore'
import { Pool } from 'pg'
import { describe, expect, it, vi } from 'vitest'
import type { DbSchema, TaskRepository } from '../lib/db/types'
import type { PgDbSchema } from '../lib/db/postgres/schema'
import { PostgresTaskRepository } from '../lib/db/postgres/repository'
import { MysqlTaskRepository } from '../lib/db/mysql/repository'
import { FirestoreTaskRepository } from '../lib/db/firestore/repository'
import { exportToCSV, exportToJSON } from '../lib/export'
import { parseCSVContent, parseJSONContent } from '../lib/import'
import type { Tag, Task } from '../lib/types'

// migrate.ts caches its run per module, so each in-memory DB needs a fresh module
async function makeSqliteRepo(): Promise<TaskRepository> {
  vi.resetModules()
  const { SqliteTaskRepository } = await import('../lib/db/sqlite/repository')
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  const kysely = new Kysely<DbSchema>({ dialect: new SqliteDialect({ database: db }) })
  return new SqliteTaskRepository(kysely)
}

// Never the app's DATABASE_URL: these tests wipe the database they point at
const POSTGRES_URL =
  process.env.POSTGRES_TEST_URL ?? 'postgresql://postgres:postgres@localhost:5432/tickr_test'

function makePostgresRepo(): TaskRepository {
  const kysely = new Kysely<PgDbSchema>({
    dialect: new PostgresDialect({ pool: new Pool({ connectionString: POSTGRES_URL }) }),
  })
  return new PostgresTaskRepository(kysely)
}

async function isPostgresAvailable(): Promise<boolean> {
  const url = process.env.POSTGRES_TEST_URL ?? POSTGRES_URL.replace(/tickr_test$/, 'postgres')
  const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 1000 })
  try {
    await pool.query('select 1')
    if (!process.env.POSTGRES_TEST_URL) {
      const { rowCount } = await pool.query(
        `select 1 from pg_database where datname = 'tickr_test'`,
      )
      if (!rowCount) await pool.query('create database tickr_test')
    }
    return true
  } catch (err) {
    if (process.env.CI) throw err // CI always starts the service; never skip there
    return false
  } finally {
    await pool.end()
  }
}

const MYSQL_URL = process.env.MYSQL_TEST_URL ?? 'mysql://root:mysql@localhost:3306/tickr_test'

function makeMysqlRepo(): TaskRepository {
  const kysely = new Kysely<DbSchema>({
    dialect: new MysqlDialect({ pool: createPool(MYSQL_URL) }),
  })
  return new MysqlTaskRepository(kysely)
}

async function isMysqlAvailable(): Promise<boolean> {
  try {
    const conn = await createConnection(
      process.env.MYSQL_TEST_URL ?? MYSQL_URL.replace(/\/tickr_test$/, ''),
    )
    await conn.query('select 1')
    if (!process.env.MYSQL_TEST_URL) await conn.query('create database if not exists tickr_test')
    await conn.end()
    return true
  } catch (err) {
    if (process.env.CI) throw err // CI always starts the service; never skip there
    return false
  }
}

// Emulator only: explicit host + ssl:false can't reach a live project
const FIRESTORE_HOST = process.env.FIRESTORE_TEST_HOST ?? 'localhost:8080'

function makeFirestoreRepo(): TaskRepository {
  return new FirestoreTaskRepository(
    new Firestore({ projectId: 'tickr-test', host: FIRESTORE_HOST, ssl: false }),
  )
}

async function isFirestoreAvailable(): Promise<boolean> {
  try {
    const res = await fetch(`http://${FIRESTORE_HOST}`, { signal: AbortSignal.timeout(1000) })
    if (!res.ok) throw new Error(`Firestore emulator responded ${res.status}`)
    return true
  } catch (err) {
    if (process.env.CI) throw err // CI always starts the emulator; never skip there
    return false
  }
}

// Several links created together, so their order depends on more than a shared timestamp
const SEED_LINKS = ['Ticket', 'MR', 'Docs', 'Design', 'Logs'].map((label, i) => ({
  url: `https://example.com/${i}`,
  label,
}))

async function seedSource(repo: TaskRepository): Promise<void> {
  // Postgres/MySQL persist between runs
  await repo.importTasks([], true)

  const bug = await repo.createTag({
    label: 'Bug',
    color: 'bg-red-600 text-red-100 border-red-500',
  })
  const wip = await repo.createTag({
    label: 'In Progress',
    color: 'bg-blue-600 text-blue-100 border-blue-500',
  })

  const seeded = await repo.createTask({
    title: 'Fix login crash',
    description: 'Repro: log in with an expired token.',
    tags: [bug.id, wip.id],
    dueDate: '2026-08-01',
    urls: SEED_LINKS,
  })
  await repo.setTaskUrlStatus(seeded.id, seeded.urls[1].id, 'merged')

  const [{ id: doneTaskId }] = await repo.getTasks()
  await repo.updateTask(doneTaskId, { completed: true })

  await repo.createTask({ title: 'Release runbook', description: '1. Tag', tags: [], isDoc: true })
}

function tagLabelsOf(task: Task, tags: Tag[]): string[] {
  const byId = new Map(tags.map((t) => [t.id, t.label]))
  return task.tags.map((id) => byId.get(id) ?? id).sort()
}

async function assertRoundTrip(source: TaskRepository, destination: TaskRepository): Promise<void> {
  await seedSource(source)
  const sourceTasks = await source.getTasks()
  const sourceTags = await source.getTags()

  // Override, since persistent destinations keep the last run's data
  const jsonItems = parseJSONContent(exportToJSON(sourceTasks, sourceTags))
  const { tasks: destTasks, tags: destTags } = await destination.importTasks(jsonItems, true)

  expect(destTasks).toHaveLength(sourceTasks.length)
  expect(sourceTasks.filter((t) => t.isDoc).map((t) => t.title)).toEqual(['Release runbook'])
  const seeded = sourceTasks.find((t) => t.title === 'Fix login crash')!
  expect(seeded.urls.map((u) => u.label)).toEqual(SEED_LINKS.map((l) => l.label))
  expect(seeded.urls.map((u) => u.status)).toEqual([
    undefined,
    'merged',
    undefined,
    undefined,
    undefined,
  ])

  const byTitle = new Map(destTasks.map((t) => [t.title, t]))
  for (const sourceTask of sourceTasks) {
    const imported = byTitle.get(sourceTask.title)
    expect(imported).toBeDefined()
    expect(imported!.description).toBe(sourceTask.description)
    expect(imported!.completed).toBe(sourceTask.completed)
    expect(imported!.archived).toBe(sourceTask.archived)
    expect(imported!.isDoc).toBe(sourceTask.isDoc)
    expect(imported!.dueDate).toBe(sourceTask.dueDate)
    expect(imported!.createdAt).toBe(sourceTask.createdAt)
    expect(imported!.updatedAt).toBe(sourceTask.updatedAt)
    expect(imported!.completedAt).toBe(sourceTask.completedAt)
    expect(imported!.archivedAt).toBe(sourceTask.archivedAt)
    expect(tagLabelsOf(imported!, destTags)).toEqual(tagLabelsOf(sourceTask, sourceTags))
    const links = (t: Task) => t.urls.map(({ url, label, status }) => ({ url, label, status }))
    expect(links(imported!)).toEqual(links(sourceTask))
  }

  // CSV is a lossier format, but tags/status/links/due date/timestamps must
  // still round-trip correctly across backends.
  const csvItems = parseCSVContent(exportToCSV(sourceTasks, sourceTags))
  expect(csvItems).toHaveLength(sourceTasks.length)
  const csvByTitle = new Map(csvItems.map((t) => [t.title, t]))
  for (const sourceTask of sourceTasks) {
    const item = csvByTitle.get(sourceTask.title)
    expect(item).toBeDefined()
    expect(item!.completed).toBe(sourceTask.completed)
    expect(item!.archived).toBe(sourceTask.archived)
    expect(item!.isDoc).toBe(sourceTask.isDoc)
    expect(item!.dueDate).toBe(sourceTask.dueDate)
    expect(item!.createdAt).toBe(sourceTask.createdAt)
    expect(item!.tags.map((t) => t.label).sort()).toEqual(tagLabelsOf(sourceTask, sourceTags))
  }
}

describe('cross-backend import/export round trip', () => {
  it('sqlite -> sqlite (proves the shared ImportedTask contract)', async () => {
    await assertRoundTrip(await makeSqliteRepo(), await makeSqliteRepo())
  })

  it('sqlite -> postgres', async (ctx) => {
    if (!(await isPostgresAvailable())) {
      ctx.skip()
      return
    }
    await assertRoundTrip(await makeSqliteRepo(), makePostgresRepo())
  })

  it('postgres -> sqlite', async (ctx) => {
    if (!(await isPostgresAvailable())) {
      ctx.skip()
      return
    }
    await assertRoundTrip(makePostgresRepo(), await makeSqliteRepo())
  })

  it('sqlite -> mysql', async (ctx) => {
    if (!(await isMysqlAvailable())) {
      ctx.skip()
      return
    }
    await assertRoundTrip(await makeSqliteRepo(), makeMysqlRepo())
  })

  it('mysql -> sqlite', async (ctx) => {
    if (!(await isMysqlAvailable())) {
      ctx.skip()
      return
    }
    await assertRoundTrip(makeMysqlRepo(), await makeSqliteRepo())
  })

  it('sqlite -> firestore', async (ctx) => {
    if (!(await isFirestoreAvailable())) {
      ctx.skip()
      return
    }
    await assertRoundTrip(await makeSqliteRepo(), makeFirestoreRepo())
  })

  it('firestore -> sqlite', async (ctx) => {
    if (!(await isFirestoreAvailable())) {
      ctx.skip()
      return
    }
    await assertRoundTrip(makeFirestoreRepo(), await makeSqliteRepo())
  })
})

async function assertReorder(repo: TaskRepository): Promise<void> {
  await repo.importTasks([], true)
  const a = await repo.createTask({ title: 'A', description: '', tags: [] })
  const b = await repo.createTask({ title: 'B', description: '', tags: [] })
  const c = await repo.createTask({ title: 'C', description: '', tags: [] })

  await repo.reorderTasks([c.id, a.id, b.id])

  expect((await repo.getTasks()).map((t) => t.id)).toEqual([c.id, a.id, b.id])
}

describe('reorderTasks per backend', () => {
  it('sqlite', async () => {
    await assertReorder(await makeSqliteRepo())
  })

  it('postgres', async (ctx) => {
    if (!(await isPostgresAvailable())) {
      ctx.skip()
      return
    }
    await assertReorder(makePostgresRepo())
  })

  it('mysql', async (ctx) => {
    if (!(await isMysqlAvailable())) {
      ctx.skip()
      return
    }
    await assertReorder(makeMysqlRepo())
  })

  it('firestore', async (ctx) => {
    if (!(await isFirestoreAvailable())) {
      ctx.skip()
      return
    }
    await assertReorder(makeFirestoreRepo())
  })
})

async function assertLongDescription(repo: TaskRepository): Promise<void> {
  await repo.importTasks([], true)
  // Over MySQL's 64 KB TEXT cap
  const description = 'x'.repeat(100_000)
  const task = await repo.createTask({ title: 'Long', description, tags: [] })
  const [stored] = await repo.getTasks()
  expect(stored.id).toBe(task.id)
  expect(stored.description).toHaveLength(description.length)
}

describe('descriptions over 64 KB per backend', () => {
  it('sqlite', async () => {
    await assertLongDescription(await makeSqliteRepo())
  })

  it('postgres', async (ctx) => {
    if (!(await isPostgresAvailable())) {
      ctx.skip()
      return
    }
    await assertLongDescription(makePostgresRepo())
  })

  it('mysql', async (ctx) => {
    if (!(await isMysqlAvailable())) {
      ctx.skip()
      return
    }
    await assertLongDescription(makeMysqlRepo())
  })

  it('firestore', async (ctx) => {
    if (!(await isFirestoreAvailable())) {
      ctx.skip()
      return
    }
    await assertLongDescription(makeFirestoreRepo())
  })
})

async function assertAccentedTagsDistinct(repo: TaskRepository): Promise<void> {
  await repo.importTasks([], true)
  const color = 'bg-red-600 text-red-100 border-red-500'
  const accented = await repo.createTag({ label: 'Café', color })
  const plain = await repo.createTag({ label: 'Cafe', color })
  expect([accented.id, plain.id]).toEqual(['café', 'cafe'])
  const task = await repo.createTask({ title: 'T', description: '', tags: [plain.id] })
  const [stored] = await repo.getTasks()
  expect(stored.id).toBe(task.id)
  expect(stored.tags).toEqual(['cafe'])
}

// MySQL's default collation is accent-insensitive, so id columns need a binary one
describe('accented and plain tag ids stay distinct per backend', () => {
  it('sqlite', async () => {
    await assertAccentedTagsDistinct(await makeSqliteRepo())
  })

  it('postgres', async (ctx) => {
    if (!(await isPostgresAvailable())) {
      ctx.skip()
      return
    }
    await assertAccentedTagsDistinct(makePostgresRepo())
  })

  it('mysql', async (ctx) => {
    if (!(await isMysqlAvailable())) {
      ctx.skip()
      return
    }
    await assertAccentedTagsDistinct(makeMysqlRepo())
  })

  it('firestore', async (ctx) => {
    if (!(await isFirestoreAvailable())) {
      ctx.skip()
      return
    }
    await assertAccentedTagsDistinct(makeFirestoreRepo())
  })
})

async function assertLinkStatus(repo: TaskRepository): Promise<void> {
  await repo.importTasks([], true)
  const task = await repo.createTask({
    title: 'T',
    description: '',
    tags: [],
    urls: SEED_LINKS.slice(0, 2),
  })
  const [first, second] = task.urls

  let updated = await repo.setTaskUrlStatus(task.id, second.id, 'closed')
  expect(updated.urls.map((u) => u.status)).toEqual([undefined, 'closed'])
  updated = await repo.setTaskUrlStatus(task.id, second.id, null)
  // Cleared, not stored as null, so it reads back like a link that never had one
  expect(updated.urls[1]).toEqual({ id: second.id, url: second.url, label: second.label })

  await repo.setTaskUrlStatus(task.id, first.id, 'merged')
  const [stored] = await repo.getTasks()
  expect(stored.urls.map((u) => u.status)).toEqual(['merged', undefined])

  updated = await repo.updateTaskUrl(task.id, first.id, { url: first.url, label: 'Renamed' })
  expect(updated.urls[0].status).toBe('merged')
  updated = await repo.updateTaskUrl(task.id, first.id, { url: `${first.url}-next`, label: 'X' })
  expect(updated.urls[0]).toEqual({ id: first.id, url: `${first.url}-next`, label: 'X' })

  updated = await repo.setTaskUrlStatus(task.id, first.id, 'merged', first.url)
  expect(updated.urls[0].status).toBeUndefined()
  updated = await repo.setTaskUrlStatus(task.id, first.id, 'merged', `${first.url}-next`)
  expect(updated.urls[0].status).toBe('merged')
}

describe('link status per backend', () => {
  it('sqlite', async () => {
    await assertLinkStatus(await makeSqliteRepo())
  })

  it('postgres', async (ctx) => {
    if (!(await isPostgresAvailable())) {
      ctx.skip()
      return
    }
    await assertLinkStatus(makePostgresRepo())
  })

  it('mysql', async (ctx) => {
    if (!(await isMysqlAvailable())) {
      ctx.skip()
      return
    }
    await assertLinkStatus(makeMysqlRepo())
  })

  it('firestore', async (ctx) => {
    if (!(await isFirestoreAvailable())) {
      ctx.skip()
      return
    }
    await assertLinkStatus(makeFirestoreRepo())
  })
})

async function assertOverlappingLinkWrites(repo: TaskRepository): Promise<void> {
  await repo.importTasks([], true)
  const task = await repo.createTask({ title: 'T', description: '', tags: [], urls: SEED_LINKS })
  const [synced, edited, deleted, ...untouched] = task.urls

  await Promise.all([
    repo.setTaskUrlStatus(task.id, synced.id, 'merged', synced.url),
    repo.addTaskUrl(task.id, { url: 'https://example.com/new', label: 'New' }),
    repo.updateTaskUrl(task.id, edited.id, { url: edited.url, label: 'Renamed' }),
    repo.deleteTaskUrl(task.id, deleted.id),
  ])

  const [stored] = await repo.getTasks()
  // Sorted: SQL orders by created_at, which the new link can share with the others
  expect(stored.urls.sort((a, b) => a.url.localeCompare(b.url))).toEqual([
    { ...synced, status: 'merged' },
    { ...edited, label: 'Renamed' },
    ...untouched,
    { id: expect.any(String), url: 'https://example.com/new', label: 'New' },
  ])
}

describe('overlapping link writes per backend', () => {
  it('sqlite', async () => {
    await assertOverlappingLinkWrites(await makeSqliteRepo())
  })

  it('postgres', async (ctx) => {
    if (!(await isPostgresAvailable())) {
      ctx.skip()
      return
    }
    await assertOverlappingLinkWrites(makePostgresRepo())
  })

  it('mysql', async (ctx) => {
    if (!(await isMysqlAvailable())) {
      ctx.skip()
      return
    }
    await assertOverlappingLinkWrites(makeMysqlRepo())
  })

  // The emulator makes overlapping transactions wait and retry, which takes seconds
  it('firestore', async (ctx) => {
    if (!(await isFirestoreAvailable())) {
      ctx.skip()
      return
    }
    await assertOverlappingLinkWrites(makeFirestoreRepo())
  }, 30_000)
})

async function assertDocConversion(repo: TaskRepository): Promise<void> {
  await repo.importTasks([], true)
  const task = await repo.createTask({
    title: 'T',
    description: '',
    tags: [],
    dueDate: '2026-08-01',
  })
  await repo.updateTask(task.id, { completed: true, archived: true })

  const doc = await repo.updateTask(task.id, { isDoc: true })
  expect(doc).toMatchObject({ isDoc: true, completed: false, archived: false, dueDate: null })
  expect(doc.completedAt).toBeNull()
  expect(doc.archivedAt).toBeNull()

  await repo.updateTask(task.id, { isDoc: false })
  const [stored] = await repo.getTasks()
  expect(stored).toMatchObject({ isDoc: false, completed: false, archived: false })
}

describe('doc conversion per backend', () => {
  it('sqlite', async () => {
    await assertDocConversion(await makeSqliteRepo())
  })

  it('postgres', async (ctx) => {
    if (!(await isPostgresAvailable())) {
      ctx.skip()
      return
    }
    await assertDocConversion(makePostgresRepo())
  })

  it('mysql', async (ctx) => {
    if (!(await isMysqlAvailable())) {
      ctx.skip()
      return
    }
    await assertDocConversion(makeMysqlRepo())
  })

  it('firestore', async (ctx) => {
    if (!(await isFirestoreAvailable())) {
      ctx.skip()
      return
    }
    await assertDocConversion(makeFirestoreRepo())
  })
})

async function assertAutoArchive(repo: TaskRepository): Promise<void> {
  const cutoff = '2026-11-16T12:00:00.000Z'
  const base = { description: '', tags: [], dueDate: null, links: [] }
  await repo.importTasks(
    [
      {
        ...base,
        title: 'old',
        completed: true,
        archived: false,
        completedAt: '2026-11-01T00:00:00.000Z',
      },
      { ...base, title: 'boundary', completed: true, archived: false, completedAt: cutoff },
      { ...base, title: 'active', completed: false, archived: false },
    ],
    true,
  )
  await repo.archiveCompletedBefore(cutoff)
  const byTitle = Object.fromEntries((await repo.getTasks()).map((t) => [t.title, t]))
  expect(byTitle.old.archived).toBe(true)
  expect(byTitle.old.archivedAt).not.toBeNull()
  expect(byTitle.boundary.archived).toBe(false)
  expect(byTitle.active.archived).toBe(false)
}

describe('auto-archive per backend', () => {
  it('sqlite', async () => {
    await assertAutoArchive(await makeSqliteRepo())
  })

  it('postgres', async (ctx) => {
    if (!(await isPostgresAvailable())) {
      ctx.skip()
      return
    }
    await assertAutoArchive(makePostgresRepo())
  })

  it('mysql', async (ctx) => {
    if (!(await isMysqlAvailable())) {
      ctx.skip()
      return
    }
    await assertAutoArchive(makeMysqlRepo())
  })

  it('firestore', async (ctx) => {
    if (!(await isFirestoreAvailable())) {
      ctx.skip()
      return
    }
    await assertAutoArchive(makeFirestoreRepo())
  })
})
