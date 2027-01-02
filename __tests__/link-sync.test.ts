import Database from 'better-sqlite3'
import { Kysely, SqliteDialect } from 'kysely'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DbSchema } from '../lib/db/types'
import { ensureSchema } from '../lib/db/sqlite/migrate'
import { SqliteTaskRepository } from '../lib/db/sqlite/repository'
import { markLinksChanged, pollLinkSync, resetLinkSync, runLinkSync } from '../lib/link-sync'

const GL = 'https://gitlab.com'
const GH = 'https://github.com'

// One DB for the file: ensureSchema() only runs once per module
const sqlite = new Database(':memory:')
const kysely = new Kysely<DbSchema>({ dialect: new SqliteDialect({ database: sqlite }) })
const repo = new SqliteTaskRepository(kysely)

describe('runLinkSync', () => {
  const fetchMock = vi.fn()

  beforeEach(async () => {
    await ensureSchema(kysely)
    sqlite.exec('DELETE FROM task_tags; DELETE FROM task_urls; DELETE FROM tasks;')
    resetLinkSync()
    vi.stubEnv('GITLAB_TOKEN', 'tok')
    vi.stubEnv('GITLAB_URL', '')
    vi.stubEnv('GITHUB_TOKEN', '')
    vi.stubEnv('GITHUB_URL', '')
    vi.stubGlobal('fetch', fetchMock)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    fetchMock.mockReset()
  })

  async function taskWithLinks(urls: string[]) {
    let task = await repo.createTask({ title: 'T', description: '', tags: [], dueDate: null })
    for (const url of urls) task = await repo.addTaskUrl(task.id, { url, label: '' })
    return task
  }

  function respond(body: unknown, status = 200, headers: Record<string, string> = {}) {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status, headers }))
  }

  it('does nothing without a token', async () => {
    vi.stubEnv('GITLAB_TOKEN', '')
    await taskWithLinks([`${GL}/acme/app/-/merge_requests/1`])
    expect(await runLinkSync(repo)).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('makes one request per project and saves changed statuses', async () => {
    await taskWithLinks([
      `${GL}/acme/app/-/merge_requests/1`,
      `${GL}/acme/app/-/merge_requests/2`,
      `${GL}/acme/api/-/merge_requests/9`,
      'https://jira.example/browse/X-1',
    ])
    respond([
      { iid: 1, state: 'opened', draft: true },
      { iid: 2, state: 'merged' },
    ])
    respond([{ iid: 9, state: 'opened' }])

    const changes = await runLinkSync(repo)

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(
      `${GL}/api/v4/projects/acme%2Fapp/merge_requests?per_page=100&iids%5B%5D=1&iids%5B%5D=2`,
    )
    expect(init.headers).toEqual({ 'PRIVATE-TOKEN': 'tok' })
    expect(init.redirect).toBe('manual')
    expect(changes.map((c) => c.status)).toEqual(['draft', 'merged'])
    const [saved] = await repo.getTasks()
    expect(saved.urls.map((u) => u.status)).toEqual(['draft', 'merged', undefined, undefined])
  })

  it('skips merged/closed links, archived tasks and other hosts', async () => {
    const t = await taskWithLinks([
      `${GL}/acme/app/-/merge_requests/1`,
      'https://gitlab.internal/acme/app/-/merge_requests/2',
    ])
    await repo.setTaskUrlStatus(t.id, t.urls[0].id, 'merged')
    const archived = await taskWithLinks([`${GL}/acme/app/-/merge_requests/3`])
    await repo.updateTask(archived.id, { archived: true })

    expect(await runLinkSync(repo)).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('checks each link at most once per interval, but new and edited links right away', async () => {
    const t = await taskWithLinks([`${GL}/acme/app/-/merge_requests/1`])
    respond([{ iid: 1, state: 'opened' }])
    await runLinkSync(repo)
    await runLinkSync(repo)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const withNew = await repo.addTaskUrl(t.id, {
      url: `${GL}/acme/app/-/merge_requests/2`,
      label: '',
    })
    markLinksChanged()
    respond([{ iid: 2, state: 'merged' }])
    expect(await runLinkSync(repo)).toEqual([
      { taskId: t.id, urlId: withNew.urls[1].id, status: 'merged' },
    ])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1][0]).toContain('iids%5B%5D=2')

    await repo.updateTaskUrl(t.id, withNew.urls[0].id, {
      url: `${GL}/acme/app/-/merge_requests/3`,
      label: '',
    })
    markLinksChanged()
    respond([{ iid: 3, state: 'opened', draft: true }])
    await runLinkSync(repo)
    expect(fetchMock.mock.calls[2][0]).toContain('iids%5B%5D=3')
  })

  it('skips loading tasks within the interval after a full scan', async () => {
    await taskWithLinks([`${GL}/acme/app/-/merge_requests/1`])
    respond([{ iid: 1, state: 'opened' }])
    await runLinkSync(repo)
    const getTasks = vi.spyOn(repo, 'getTasks')
    await runLinkSync(repo)
    expect(getTasks).not.toHaveBeenCalled()
  })

  it('runs concurrent calls without fetching the same links twice', async () => {
    await taskWithLinks([`${GL}/acme/app/-/merge_requests/1`])
    respond([{ iid: 1, state: 'opened' }])
    await Promise.all([runLinkSync(repo), runLinkSync(repo)])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('stops on 429 and keeps stored statuses', async () => {
    await taskWithLinks([`${GL}/acme/app/-/merge_requests/1`, `${GL}/acme/api/-/merge_requests/2`])
    respond({ message: 'rate limited' }, 429, { 'Retry-After': '60' })
    expect(await runLinkSync(repo)).toEqual([])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('swallows network errors', async () => {
    await taskWithLinks([`${GL}/acme/app/-/merge_requests/1`])
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'))
    expect(await runLinkSync(repo)).toEqual([])
  })

  it('pauses after a network error instead of retrying on every call', async () => {
    const t = await taskWithLinks([`${GL}/acme/app/-/merge_requests/1`])
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'))
    await runLinkSync(repo)
    await repo.addTaskUrl(t.id, { url: `${GL}/acme/app/-/merge_requests/2`, label: '' })
    await runLinkSync(repo)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('skips a redirecting project without following it or pausing', async () => {
    await taskWithLinks([`${GL}/acme/app/-/merge_requests/1`, `${GL}/acme/api/-/merge_requests/2`])
    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }),
    )
    respond([{ iid: 2, state: 'merged' }])
    expect((await runLinkSync(repo)).map((c) => c.status)).toEqual(['merged'])
  })

  it('skips a response that is not a list', async () => {
    await taskWithLinks([`${GL}/acme/app/-/merge_requests/1`, `${GL}/acme/api/-/merge_requests/2`])
    respond({ message: 'Sign in' })
    respond([{ iid: 2, state: 'merged' }])
    expect((await runLinkSync(repo)).map((c) => c.status)).toEqual(['merged'])
  })

  it('splits more than 100 MRs of one project into several requests', async () => {
    await taskWithLinks(
      Array.from({ length: 101 }, (_, i) => `${GL}/acme/app/-/merge_requests/${i + 1}`),
    )
    respond([{ iid: 1, state: 'merged' }])
    respond([{ iid: 101, state: 'merged' }])
    expect(await runLinkSync(repo)).toHaveLength(2)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1][0]).toContain('iids%5B%5D=101')
  })

  it('keeps going when a task is deleted mid-sync', async () => {
    const gone = await taskWithLinks([`${GL}/acme/app/-/merge_requests/1`])
    await taskWithLinks([`${GL}/acme/api/-/merge_requests/2`])
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes('acme%2Fapp')) await repo.deleteTask(gone.id)
      return new Response(
        JSON.stringify([{ iid: url.includes('acme%2Fapp') ? 1 : 2, state: 'merged' }]),
      )
    })
    expect((await runLinkSync(repo)).map((c) => c.urlId)).toHaveLength(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not save or report a status for a link edited mid-sync', async () => {
    const t = await taskWithLinks([`${GL}/acme/app/-/merge_requests/1`])
    const url = `${GL}/acme/app/-/merge_requests/2`
    fetchMock.mockImplementationOnce(async () => {
      await repo.updateTaskUrl(t.id, t.urls[0].id, { url, label: '' })
      return new Response(JSON.stringify([{ iid: 1, state: 'merged' }]))
    })
    expect(await runLinkSync(repo)).toEqual([])
    const [saved] = await repo.getTasks()
    expect(saved.urls).toEqual([{ id: t.urls[0].id, url, label: '' }])
  })

  it('uses a sub-path GITLAB_URL for the API', async () => {
    vi.stubEnv('GITLAB_URL', 'https://host.example/gitlab/')
    await taskWithLinks(['https://host.example/gitlab/acme/app/-/merge_requests/1'])
    respond([{ iid: 1, state: 'merged' }])
    await runLinkSync(repo)
    expect(fetchMock.mock.calls[0][0]).toMatch(
      /^https:\/\/host\.example\/gitlab\/api\/v4\/projects\/acme%2Fapp\//,
    )
  })

  it('syncs GitHub PRs with GITHUB_TOKEN alone, one request per PR', async () => {
    vi.stubEnv('GITLAB_TOKEN', '')
    vi.stubEnv('GITHUB_TOKEN', 'ghtok')
    await taskWithLinks([
      `${GH}/acme/app/pull/1`,
      `${GH}/acme/app/pull/2`,
      `${GL}/acme/app/-/merge_requests/3`,
    ])
    respond({ number: 1, state: 'open', draft: true })
    respond({ number: 2, state: 'closed', merged: false })

    expect((await runLinkSync(repo)).map((c) => c.status)).toEqual(['draft', 'closed'])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.github.com/repos/acme/app/pulls/1')
    expect(init.headers).toEqual({
      Authorization: 'Bearer ghtok',
      Accept: 'application/vnd.github+json',
    })
    expect(init.redirect).toBe('manual')
  })

  it('syncs a task with both an MR and a PR, each from its own provider and token', async () => {
    vi.stubEnv('GITHUB_TOKEN', 'ghtok')
    await taskWithLinks([`${GH}/acme/app/pull/5`, `${GL}/acme/app/-/merge_requests/7`])
    fetchMock.mockImplementation(async (url: string) =>
      url.startsWith('https://api.github.com/')
        ? new Response(JSON.stringify({ number: 5, state: 'closed', merged: true }))
        : new Response(JSON.stringify([{ iid: 7, state: 'opened', draft: true }])),
    )

    await runLinkSync(repo)

    expect(fetchMock).toHaveBeenCalledTimes(2)
    for (const [url, init] of fetchMock.mock.calls) {
      if (url.startsWith(`${GL}/api/v4/`)) expect(init.headers).toEqual({ 'PRIVATE-TOKEN': 'tok' })
      else expect(init.headers.Authorization).toBe('Bearer ghtok')
    }
    const [saved] = await repo.getTasks()
    expect(saved.urls.map((u) => u.status)).toEqual(['merged', 'draft'])
  })

  it('sends the GitHub token only to the configured API, GitHub Enterprise included', async () => {
    vi.stubEnv('GITLAB_TOKEN', '')
    vi.stubEnv('GITHUB_TOKEN', 'ghtok')
    vi.stubEnv('GITHUB_URL', 'https://ghe.example/')
    await taskWithLinks([
      'https://ghe.example/acme/app/pull/1',
      `${GH}/acme/app/pull/2`,
      'https://evil.example/acme/app/pull/3',
    ])
    respond({ number: 1, state: 'closed', merged: true })
    await runLinkSync(repo)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe('https://ghe.example/api/v3/repos/acme/app/pulls/1')
  })

  it('pauses on a GitHub 403 rate limit', async () => {
    vi.stubEnv('GITLAB_TOKEN', '')
    vi.stubEnv('GITHUB_TOKEN', 'ghtok')
    await taskWithLinks([`${GH}/acme/app/pull/1`, `${GH}/acme/app/pull/2`])
    respond({ message: 'API rate limit exceeded' }, 403, { 'X-RateLimit-Remaining': '0' })
    expect(await runLinkSync(repo)).toEqual([])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('keeps syncing GitLab while GitHub is rate limited', async () => {
    vi.stubEnv('GITHUB_TOKEN', 'ghtok')
    const t = await taskWithLinks([`${GH}/acme/app/pull/1`, `${GH}/acme/app/pull/2`])
    respond({ message: 'API rate limit exceeded' }, 403, { 'X-RateLimit-Remaining': '0' })
    await runLinkSync(repo)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await repo.addTaskUrl(t.id, { url: `${GL}/acme/app/-/merge_requests/3`, label: '' })
    markLinksChanged()
    respond([{ iid: 3, state: 'merged' }])
    expect((await runLinkSync(repo)).map((c) => c.status)).toEqual(['merged'])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1][0]).toContain('/api/v4/')
  })

  it('skips a GitHub response for another PR', async () => {
    vi.stubEnv('GITLAB_TOKEN', '')
    vi.stubEnv('GITHUB_TOKEN', 'ghtok')
    await taskWithLinks([`${GH}/acme/app/pull/1`])
    respond({ message: 'Sign in' })
    expect(await runLinkSync(repo)).toEqual([])
  })
})

describe('pollLinkSync', () => {
  beforeEach(async () => {
    await ensureSchema(kysely)
    resetLinkSync()
    vi.stubEnv('GITLAB_TOKEN', 'tok')
    vi.stubEnv('GITLAB_URL', '')
    vi.stubEnv('GITHUB_TOKEN', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('returns while GitLab is slow, then hands over the result on a later call', async () => {
    const task = await repo.createTask({ title: 'T', description: '', tags: [], dueDate: null })
    await repo.addTaskUrl(task.id, { url: `${GL}/acme/app/-/merge_requests/1`, label: '' })
    let answer!: () => void
    const gate = new Promise<void>((r) => (answer = r))
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        await gate
        return new Response(JSON.stringify([{ iid: 1, state: 'merged' }]))
      }),
    )

    const keepAlive = vi.fn()
    expect(await pollLinkSync(repo, keepAlive)).toEqual({ changes: [], running: true })
    expect(keepAlive).toHaveBeenCalledExactlyOnceWith(expect.any(Promise))
    answer()
    await vi.waitFor(async () => {
      const { changes } = await pollLinkSync(repo, keepAlive)
      expect(changes.map((c) => c.status)).toEqual(['merged'])
    })
    expect(await pollLinkSync(repo, keepAlive)).toEqual({ changes: [], running: false })
  })
})
