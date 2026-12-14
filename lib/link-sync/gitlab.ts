import type { LinkProvider, SyncedStatus } from './types'

// GitLab's largest page; the default (20) would silently drop the other MRs
const MAX_IIDS_PER_REQUEST = 100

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

// `locked` (mid-merge) is left undefined
export function mapMrState(mr: { state: string; draft?: boolean }): SyncedStatus {
  if (mr.state === 'opened') return mr.draft ? 'draft' : null
  if (mr.state === 'merged' || mr.state === 'closed') return mr.state
  return undefined
}

export const gitlab: LinkProvider = {
  name: 'GitLab',
  connect() {
    const token = process.env.GITLAB_TOKEN
    if (!token) return null
    const base = (process.env.GITLAB_URL || 'https://gitlab.com').replace(/\/+$/, '')
    new URL(base)
    return {
      headers: { 'PRIVATE-TOKEN': token },
      match(url) {
        const mr = parseMrUrl(url, base)
        return mr && { group: mr.project, id: mr.iid }
      },
      // One request per project, more past MAX_IIDS_PER_REQUEST distinct MRs
      requests(project, iids) {
        const out = []
        for (let i = 0; i < iids.length; i += MAX_IIDS_PER_REQUEST) {
          const ids = iids.slice(i, i + MAX_IIDS_PER_REQUEST)
          const params = new URLSearchParams({ per_page: String(MAX_IIDS_PER_REQUEST) })
          for (const iid of ids) params.append('iids[]', String(iid))
          const path = `projects/${encodeURIComponent(project)}/merge_requests`
          out.push({ url: `${base}/api/v4/${path}?${params}`, ids })
        }
        return out
      },
      isRateLimited: (res) => res.status === 429,
      parse(body) {
        if (!Array.isArray(body)) return null
        return body.map((mr) => ({
          id: mr?.iid,
          status: typeof mr?.state === 'string' ? mapMrState(mr) : undefined,
        }))
      },
    }
  },
}
