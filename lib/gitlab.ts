import type { TaskRepository } from './db/types'
import { githubApiBase, mapPrState, parsePrUrl } from './github'
import type { LinkStatus, Task, TaskUrl } from './types'

// A link whose status the sync changed
export interface LinkStatusChange {
  taskId: string
  urlId: string
  status: LinkStatus | null
}

const SYNC_INTERVAL_MS = 5 * 60_000
const MAX_REQUESTS_PER_SYNC = 20
// GitLab's largest page; the default (20) would silently drop the other MRs
const MAX_IIDS_PER_REQUEST = 100
const REQUEST_TIMEOUT_MS = 10_000

// shortcut: in-memory, per process (fine for the single pm2 process; move to the DB if it runs
// multi-instance) and never pruned (a few bytes per link ever synced)
// Last check per link, keyed by id + url so editing a link's URL makes it due again
const checkedAt = new Map<string, number>()
// Set after a 429 or a network error, so a dead connection isn't retried on every trigger
let pausedUntil = 0
// Last full scan: within SYNC_INTERVAL_MS no link is due, so the sync skips loading every task
let lastScanAt = 0

// After a link is added or edited, so the next sync checks it right away
export function markGitlabLinksChanged() {
  lastScanAt = 0
}

export function resetGitlabThrottle() {
  checkedAt.clear()
  pausedUntil = 0
  lastScanAt = 0
  running = null
  finished = []
}

// `<base>/<group/…/project>/-/merge_requests/<iid>` (or the old form without `/-`), where base is
// GITLAB_URL's origin plus its path (a relative-root install), on that origin only
export function parseMrUrl(url: string, base: string): { project: string; iid: number } | null {
  try {
    const u = new URL(url)
    const b = new URL(base)
    const root = b.pathname.replace(/\/+$/, '')
    if (u.origin !== b.origin || !u.pathname.startsWith(`${root}/`)) return null
    const m = u.pathname.slice(root.length).match(/^\/(.+?)(?:\/-)?\/merge_requests\/(\d+)(?:\/|$)/)
    // decodeURIComponent throws on a malformed escape like `%zz`
    return m ? { project: decodeURIComponent(m[1]), iid: Number(m[2]) } : null
  } catch {
    return null
  }
}

// undefined: a state we don't track (e.g. `locked` mid-merge), so the stored status is kept
export function mapMrState(mr: { state: string; draft?: boolean }): LinkStatus | null | undefined {
  if (mr.state === 'opened') return mr.draft ? 'draft' : null
  if (mr.state === 'merged' || mr.state === 'closed') return mr.state
  return undefined
}

type Due = { task: Task; link: TaskUrl; iid: number }

// Syncs the non-archived, non-doc, not yet merged/closed GitLab MR and GitHub PR links not checked
// in the last SYNC_INTERVAL_MS, each provider only if its token is set, so callers can trigger it
// freely. Never throws: failures keep the stored statuses. Returns the links it changed.
export async function syncGitlabStatuses(repo: TaskRepository): Promise<LinkStatusChange[]> {
  const glToken = process.env.GITLAB_TOKEN
  const ghToken = process.env.GITHUB_TOKEN
  if (
    (!glToken && !ghToken) ||
    Date.now() < pausedUntil ||
    Date.now() - lastScanAt < SYNC_INTERVAL_MS
  )
    return []

  const changes: LinkStatusChange[] = []
  try {
    const glBase = (process.env.GITLAB_URL || 'https://gitlab.com').replace(/\/+$/, '')
    const ghBase = (process.env.GITHUB_URL || 'https://github.com').replace(/\/+$/, '')
    // A bad GITLAB_URL or GITHUB_URL throws here, into the catch below
    if (glToken) new URL(glBase)
    const ghApi = ghToken ? githubApiBase(ghBase) : ''
    const byProject = new Map<string, Due[]>()
    // One request per PR: GitHub can't list PRs by number
    const byPr = new Map<string, Due[]>()
    const tasks = await repo.getTasks()
    // No await from here until every picked link is marked, so concurrent calls don't overlap
    const now = Date.now()
    for (const task of tasks) {
      if (task.archived || task.isDoc) continue
      for (const link of task.urls) {
        if (link.status === 'merged' || link.status === 'closed') continue
        if (now - (checkedAt.get(`${link.id} ${link.url}`) ?? 0) < SYNC_INTERVAL_MS) continue
        const mr = glToken ? parseMrUrl(link.url, glBase) : null
        const pr = !mr && ghToken ? parsePrUrl(link.url, ghBase) : null
        if (mr)
          byProject.set(mr.project, [
            ...(byProject.get(mr.project) ?? []),
            { task, link, iid: mr.iid },
          ])
        if (pr) {
          const key = `${pr.repo}/pulls/${pr.number}`
          byPr.set(key, [...(byPr.get(key) ?? []), { task, link, iid: pr.number }])
        }
      }
    }

    // One request per project (more past MAX_IIDS_PER_REQUEST distinct MRs)
    const requests: { gitlab: boolean; name: string; url: string; links: Due[] }[] = []
    for (const [project, links] of byProject) {
      const iids = [...new Set(links.map((l) => l.iid))]
      for (let i = 0; i < iids.length; i += MAX_IIDS_PER_REQUEST) {
        const chunk = new Set(iids.slice(i, i + MAX_IIDS_PER_REQUEST))
        const params = new URLSearchParams({ per_page: String(MAX_IIDS_PER_REQUEST) })
        for (const iid of chunk) params.append('iids[]', String(iid))
        requests.push({
          gitlab: true,
          name: project,
          url: `${glBase}/api/v4/projects/${encodeURIComponent(project)}/merge_requests?${params}`,
          links: links.filter((l) => chunk.has(l.iid)),
        })
      }
    }
    for (const [key, links] of byPr)
      requests.push({ gitlab: false, name: key, url: `${ghApi}/repos/${key}`, links })
    const picked = requests.slice(0, MAX_REQUESTS_PER_SYNC)
    // Links left past the cap are still due, so the next trigger must scan again
    if (picked.length === requests.length) lastScanAt = now
    for (const { links } of picked)
      for (const { link } of links) checkedAt.set(`${link.id} ${link.url}`, now)

    // Sequential, to stay far below the providers' rate limits
    for (const { gitlab, name, url, links } of picked) {
      const provider = gitlab ? 'GitLab' : 'GitHub'
      const res = await fetch(url, {
        headers: gitlab
          ? { 'PRIVATE-TOKEN': glToken! }
          : { Authorization: `Bearer ${ghToken}`, Accept: 'application/vnd.github+json' },
        cache: 'no-store',
        // fetch keeps custom headers on a cross-origin redirect, which would leak the token. Not
        // 'error': a throw would pause the whole sync, so the 3xx is skipped as not ok below
        redirect: 'manual',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      // GitHub signals its rate limits with a 403 too
      const limited =
        res.status === 429 ||
        (!gitlab &&
          res.status === 403 &&
          (res.headers.get('X-RateLimit-Remaining') === '0' || res.headers.has('Retry-After')))
      if (limited) {
        const retryAfterMs = Number(res.headers.get('Retry-After')) * 1000 || 0
        pausedUntil = Date.now() + Math.max(retryAfterMs, SYNC_INTERVAL_MS)
        console.warn(`${provider} sync: rate limited, retrying later`)
        break
      }
      if (!res.ok) {
        console.warn(`${provider} sync: ${name} returned ${res.status}`)
        continue
      }
      const body: unknown = await res.json().catch(() => null)
      // GitLab answers a list of MRs, GitHub one PR
      const items = gitlab ? body : body && typeof body === 'object' ? [body] : null
      // e.g. an SSO or proxy page answering 200
      if (!Array.isArray(items)) {
        console.warn(`${provider} sync: ${name} returned an unexpected response`)
        continue
      }
      for (const { task, link, iid } of links) {
        const item = items.find((m) => m?.[gitlab ? 'iid' : 'number'] === iid)
        const map = gitlab ? mapMrState : mapPrState
        const status = item && typeof item.state === 'string' ? map(item) : undefined
        if (status === undefined || status === (link.status ?? null)) continue
        try {
          await repo.setTaskUrlStatus(task.id, link.id, status)
          changes.push({ taskId: task.id, urlId: link.id, status })
        } catch (err) {
          // The task was deleted (e.g. in another tab) while the sync ran
          console.warn(
            `${provider} sync: could not save a status:`,
            err instanceof Error ? err.message : err,
          )
        }
      }
    }
  } catch (err) {
    // Offline, off VPN, timeout, a redirect or a bad GITLAB_URL/GITHUB_URL
    pausedUntil = Date.now() + SYNC_INTERVAL_MS
    console.warn('Link status sync failed:', err instanceof Error ? err.message : err)
  }
  return changes
}

// Next.js runs a client's Server Actions one at a time, so a sync awaiting GitLab/GitHub would hold up
// every edit behind it. Instead the sync runs in the background: each call starts one if none is
// running, waits up to POLL_WAIT_MS for it, and returns the links changed by finished runs.
// `running` tells the page to poll again.
const POLL_WAIT_MS = 300
let running: Promise<void> | null = null
// shortcut: handed to whichever tab polls first; other tabs see the change on reload
let finished: LinkStatusChange[] = []

export async function pollGitlabSync(
  repo: TaskRepository,
): Promise<{ changes: LinkStatusChange[]; running: boolean }> {
  if (!running) {
    const run: Promise<void> = syncGitlabStatuses(repo)
      .then((changes) => {
        finished.push(...changes)
      })
      .finally(() => {
        if (running === run) running = null
      })
    running = run
  }
  await Promise.race([running, new Promise((r) => setTimeout(r, POLL_WAIT_MS))])
  const changes = finished
  finished = []
  return { changes, running: running !== null }
}
