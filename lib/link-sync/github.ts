import type { LinkProvider, SyncedStatus } from './types'

// github.com's API has its own host; GitHub Enterprise Server's is under /api/v3
export function githubApiBase(base: string): string {
  return new URL(base).origin === 'https://github.com' ? 'https://api.github.com' : `${base}/api/v3`
}

// `<base>/<owner>/<repo>/pull/<number>`, on GITHUB_URL's origin and path only
export function parsePrUrl(url: string, base: string): { repo: string; number: number } | null {
  try {
    const u = new URL(url)
    const b = new URL(base)
    const root = b.pathname.replace(/\/+$/, '')
    if (u.origin !== b.origin || !u.pathname.startsWith(`${root}/`)) return null
    // Only GitHub's name characters, so the path is safe to put in the API URL as is
    const m = u.pathname.slice(root.length).match(/^\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:\/|$)/)
    return m ? { repo: m[1], number: Number(m[2]) } : null
  } catch {
    return null
  }
}

export function mapPrState(pr: {
  state: string
  draft?: boolean
  merged?: boolean
  merged_at?: string | null
}): SyncedStatus {
  if (pr.state === 'open') return pr.draft ? 'draft' : null
  if (pr.state === 'closed') return pr.merged || pr.merged_at ? 'merged' : 'closed'
  return undefined
}

export const github: LinkProvider = {
  name: 'GitHub',
  connect() {
    const token = process.env.GITHUB_TOKEN
    if (!token) return null
    const base = (process.env.GITHUB_URL || 'https://github.com').replace(/\/+$/, '')
    const api = githubApiBase(base)
    return {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
      match(url) {
        const pr = parsePrUrl(url, base)
        return pr && { group: pr.repo, id: pr.number }
      },
      // One request per PR: GitHub can't list PRs by number
      requests: (repo, numbers) =>
        numbers.map((n) => ({ url: `${api}/repos/${repo}/pulls/${n}`, ids: [n] })),
      // GitHub signals its rate limits with a 403 too
      isRateLimited: (res) =>
        res.status === 429 ||
        (res.status === 403 &&
          (res.headers.get('X-RateLimit-Remaining') === '0' || res.headers.has('Retry-After'))),
      parse(pr) {
        if (!pr || typeof pr !== 'object' || Array.isArray(pr)) return null
        const { number, state } = pr as { number?: unknown; state?: unknown }
        return [
          {
            id: number,
            status: typeof state === 'string' ? mapPrState(pr as { state: string }) : undefined,
          },
        ]
      },
    }
  },
}
