import type { LinkStatus } from '../types'

// A link whose status the sync changed
export interface LinkStatusChange {
  taskId: string
  urlId: string
  status: LinkStatus | null
}

// A link's place at its provider: links sharing a group can be fetched together
export interface LinkRef {
  group: string
  id: number
}

// undefined: a state we don't track, so the stored status is kept
export type SyncedStatus = LinkStatus | null | undefined

// A provider configured from the environment. The engine sends `headers` (the token) only to the
// URLs `requests` builds, so `match` must only accept links on the provider's own origin
export interface ProviderClient {
  match(url: string): LinkRef | null
  // The API requests covering these ids of one group, each with the ids it answers
  requests(group: string, ids: number[]): { url: string; ids: number[] }[]
  headers: Record<string, string>
  isRateLimited(res: Response): boolean
  // Each item of a response body with its id and status; null for an unexpected body
  parse(body: unknown): { id: unknown; status: SyncedStatus }[] | null
}

export interface LinkProvider {
  name: string
  // null when its token isn't set; throws on a bad base URL
  connect(): ProviderClient | null
}
