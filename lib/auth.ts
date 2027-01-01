import { createHmac, timingSafeEqual } from 'node:crypto'
import { isAllowedHost, isLoopbackHost } from './hosts'

// __Host- forces Secure and no Domain, so a sibling subdomain can't set or overwrite them
export const SESSION_COOKIE = '__Host-tickr-session'
export const CHALLENGE_COOKIE = '__Host-tickr-challenge'
export const SESSION_MAX_AGE_S = 7 * 24 * 60 * 60
export const CHALLENGE_MAX_AGE_S = 5 * 60

export interface Passkey {
  id: string
  publicKey: string
}

export interface AuthConfig {
  secret: string
  passkeys: Passkey[]
}

export type Access =
  | { state: 'open' }
  | { state: 'forbidden' }
  | { state: 'setup' | 'signed-in' | 'signed-out'; config: AuthConfig }

// Signed into the token, so a login challenge can't be replayed as a session or a setup
type TokenPurpose = 'session' | 'login' | 'setup'

const BASE64URL_RE = /^[\w-]+$/

function mac(secret: string, purpose: TokenPurpose, payload: string): Buffer {
  return createHmac('sha256', secret).update(`${purpose}.${payload}`).digest()
}

// `value` must be base64url: a dot would break the token apart
export function signToken(
  secret: string,
  purpose: TokenPurpose,
  value: string,
  maxAgeS: number,
  now = Date.now(),
): string {
  const payload = `${now + maxAgeS * 1000}.${value}`
  return `${payload}.${mac(secret, purpose, payload).toString('base64url')}`
}

// The signed value, or null when the token is missing, altered, expired or for another purpose
export function readToken(
  secret: string,
  purpose: TokenPurpose,
  token: string | undefined,
  now = Date.now(),
): string | null {
  const [expiresAt, value, signature, ...rest] = token?.split('.') ?? []
  if (!/^\d{1,15}$/.test(expiresAt ?? '') || !value || !signature || rest.length > 0) return null
  const given = Buffer.from(signature, 'base64url')
  const expected = mac(secret, purpose, `${expiresAt}.${value}`)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  return Number(expiresAt) > now ? value : null
}

function parsePasskeys(raw: string): Passkey[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return null
  const isKey = (v: unknown) => typeof v === 'string' && BASE64URL_RE.test(v)
  return parsed.every((p) => isKey(p?.id) && isKey(p?.publicKey)) ? parsed : null
}

// Fails closed: only a loopback host with neither variable set is served without a login
export function checkAccess(
  host: string | null,
  sessionToken: string | undefined,
  env: Record<string, string | undefined> = process.env,
): Access {
  if (!isAllowedHost(host, env)) return { state: 'forbidden' }
  const secret = env.SESSION_SECRET?.trim()
  const rawPasskeys = env.AUTH_PASSKEYS?.trim()
  if (!secret && !rawPasskeys) return { state: isLoopbackHost(host) ? 'open' : 'forbidden' }
  if (!secret || secret.length < 32) return { state: 'forbidden' }
  if (!rawPasskeys) return { state: 'setup', config: { secret, passkeys: [] } }
  const passkeys = parsePasskeys(rawPasskeys)
  if (!passkeys) return { state: 'forbidden' }

  const passkeyId = readToken(secret, 'session', sessionToken)
  // Removing a passkey from AUTH_PASSKEYS also ends its sessions
  const signedIn = passkeys.some((p) => p.id === passkeyId)
  return { state: signedIn ? 'signed-in' : 'signed-out', config: { secret, passkeys } }
}

// Checked next to the data as well as in proxy.ts, so bypassing the proxy isn't enough
export function hasAccess(
  headers: { get(name: string): string | null },
  cookies: { get(name: string): { value: string } | undefined },
): boolean {
  const { state } = checkAccess(headers.get('host'), cookies.get(SESSION_COOKIE)?.value)
  return state === 'open' || state === 'signed-in'
}
