import type { LinkStatus } from './types'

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

// undefined: a state we don't track, so the stored status is kept
export function mapPrState(pr: {
  state: string
  draft?: boolean
  merged?: boolean
  merged_at?: string | null
}): LinkStatus | null | undefined {
  if (pr.state === 'open') return pr.draft ? 'draft' : null
  if (pr.state === 'closed') return pr.merged || pr.merged_at ? 'merged' : 'closed'
  return undefined
}
