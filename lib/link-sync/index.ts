import type { TaskRepository } from '../db/types'
import type { Task, TaskUrl } from '../types'
import { github } from './github'
import { gitlab } from './gitlab'
import type { LinkProvider, LinkStatusChange, ProviderClient } from './types'

export type { LinkStatusChange } from './types'

const PROVIDERS: LinkProvider[] = [gitlab, github]

const SYNC_INTERVAL_MS = 5 * 60_000
const MAX_REQUESTS_PER_SYNC = 20
const REQUEST_TIMEOUT_MS = 10_000

// shortcut: in-memory, per process, and never pruned (a few bytes per link ever synced). Each
// Vercel instance checks on its own, which one user's traffic keeps harmless; move to the DB if the
// extra requests ever reach a provider's rate limit
// Last check per link, keyed by id + url so editing a link's URL makes it due again
const checkedAt = new Map<string, number>()
// Per provider, set after a 429, a network error or a bad base URL, so a dead connection isn't
// retried on every trigger and doesn't hold up the other providers
const pausedUntil = new Map<string, number>()
// Last full scan: within SYNC_INTERVAL_MS no link is due, so the sync skips loading every task
let lastScanAt = 0

// After a link is added or edited, so the next sync checks it right away
export function markLinksChanged() {
  lastScanAt = 0
}

export function resetLinkSync() {
  checkedAt.clear()
  pausedUntil.clear()
  lastScanAt = 0
  running = null
  finished = []
}

function pause(name: string, ms = SYNC_INTERVAL_MS) {
  pausedUntil.set(name, Date.now() + ms)
}

type Due = { task: Task; link: TaskUrl; id: number }
type Client = ProviderClient & { name: string }

// Syncs the non-archived, non-doc, not yet merged/closed links of every provider whose token is
// set, each link at most once per SYNC_INTERVAL_MS, so callers can trigger it freely. Never
// throws: failures keep the stored statuses. Returns the links it changed.
export async function runLinkSync(repo: TaskRepository): Promise<LinkStatusChange[]> {
  if (Date.now() - lastScanAt < SYNC_INTERVAL_MS) return []
  const clients: Client[] = []
  for (const p of PROVIDERS) {
    if (Date.now() < (pausedUntil.get(p.name) ?? 0)) continue
    try {
      const client = p.connect()
      if (client) clients.push({ ...client, name: p.name })
    } catch (err) {
      pause(p.name)
      console.warn(`${p.name} sync: bad config:`, err instanceof Error ? err.message : err)
    }
  }
  if (clients.length === 0) return []

  const changes: LinkStatusChange[] = []
  try {
    const groups = new Map<string, { client: Client; group: string; links: Due[] }>()
    const tasks = await repo.getTasks()
    // No await from here until every picked link is marked, so concurrent calls don't overlap
    const now = Date.now()
    for (const task of tasks) {
      if (task.archived || task.isDoc) continue
      for (const link of task.urls) {
        if (link.status === 'merged' || link.status === 'closed') continue
        if (now - (checkedAt.get(`${link.id} ${link.url}`) ?? 0) < SYNC_INTERVAL_MS) continue
        for (const client of clients) {
          const ref = client.match(link.url)
          if (!ref) continue
          const key = `${client.name}\n${ref.group}`
          const entry = groups.get(key) ?? { client, group: ref.group, links: [] }
          entry.links.push({ task, link, id: ref.id })
          groups.set(key, entry)
          break
        }
      }
    }

    const requests: { client: Client; url: string; links: Due[] }[] = []
    for (const { client, group, links } of groups.values()) {
      for (const { url, ids } of client.requests(group, [...new Set(links.map((l) => l.id))]))
        requests.push({ client, url, links: links.filter((l) => ids.includes(l.id)) })
    }
    const picked = requests.slice(0, MAX_REQUESTS_PER_SYNC)
    // Links left past the cap are still due, so the next trigger must scan again
    if (picked.length === requests.length) lastScanAt = now
    for (const { links } of picked)
      for (const { link } of links) checkedAt.set(`${link.id} ${link.url}`, now)

    // Sequential, to stay far below the providers' rate limits
    for (const { client, url, links } of picked) {
      if (Date.now() < (pausedUntil.get(client.name) ?? 0)) continue
      let res: Response
      try {
        res = await fetch(url, {
          headers: client.headers,
          cache: 'no-store',
          // fetch keeps custom headers on a cross-origin redirect, which would leak the token. Not
          // 'error': a throw would pause the provider, so the 3xx is skipped as not ok below
          redirect: 'manual',
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        })
      } catch (err) {
        // Offline, off VPN or a timeout
        pause(client.name)
        console.warn(`${client.name} sync failed:`, err instanceof Error ? err.message : err)
        continue
      }
      if (client.isRateLimited(res)) {
        pause(
          client.name,
          Math.max(Number(res.headers.get('Retry-After')) * 1000 || 0, SYNC_INTERVAL_MS),
        )
        console.warn(`${client.name} sync: rate limited, retrying later`)
        continue
      }
      if (!res.ok) {
        console.warn(`${client.name} sync: ${url} returned ${res.status}`)
        continue
      }
      const items = client.parse(await res.json().catch(() => null))
      // e.g. an SSO or proxy page answering 200
      if (!items) {
        console.warn(`${client.name} sync: ${url} returned an unexpected response`)
        continue
      }
      for (const { task, link, id } of links) {
        const status = items.find((i) => i.id === id)?.status
        if (status === undefined || status === (link.status ?? null)) continue
        try {
          const saved = await repo.setTaskUrlStatus(task.id, link.id, status, link.url)
          // The link was edited or deleted while the sync ran, so the status wasn't saved
          if (saved.urls.find((u) => u.id === link.id)?.url !== link.url) continue
          changes.push({ taskId: task.id, urlId: link.id, status })
        } catch (err) {
          // The task was deleted (e.g. in another tab) while the sync ran
          console.warn(
            `${client.name} sync: could not save a status:`,
            err instanceof Error ? err.message : err,
          )
        }
      }
    }
  } catch (err) {
    // Loading the tasks failed
    for (const { name } of clients) pause(name)
    console.warn('Link status sync failed:', err instanceof Error ? err.message : err)
  }
  return changes
}

// Next.js runs a client's Server Actions one at a time, so a sync awaiting a provider would hold
// up every edit behind it. Instead the sync runs in the background: each call starts one if none is
// running, waits up to POLL_WAIT_MS for it, and returns the links changed by finished runs.
// `running` tells the page to poll again.
const POLL_WAIT_MS = 300
let running: Promise<void> | null = null
// shortcut: handed to whichever tab polls this instance first; the rest see the change on reload
let finished: LinkStatusChange[] = []

export async function pollLinkSync(
  repo: TaskRepository,
  keepAlive: (run: Promise<void>) => void,
): Promise<{ changes: LinkStatusChange[]; running: boolean }> {
  if (!running) {
    const run: Promise<void> = runLinkSync(repo)
      .then((changes) => {
        finished.push(...changes)
      })
      .finally(() => {
        if (running === run) running = null
      })
    running = run
    keepAlive(run)
  }
  await Promise.race([running, new Promise((r) => setTimeout(r, POLL_WAIT_MS))])
  const changes = finished
  finished = []
  return { changes, running: running !== null }
}
