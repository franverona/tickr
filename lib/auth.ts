import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { isAllowedHost, isLoopbackHost } from './hosts'

// __Host- forces Secure and no Domain, so a sibling subdomain can't set or overwrite it
export const SESSION_COOKIE = '__Host-tickr-session'
export const SESSION_MAX_AGE_S = 7 * 24 * 60 * 60

export interface AuthConfig {
  sessionSecret: string
  passwordHash: string
  totpSecret: string
}

export type Access =
  | { state: 'open' }
  | { state: 'forbidden' }
  | { state: 'signed-in' | 'signed-out'; config: AuthConfig }

// 128 MB and ~0.3 s per guess, for when the hash leaks: a chosen password is easier to guess
// than a random one
const SCRYPT = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }
const PASSWORD_HASH_RE = /^[\w-]{22}\.[\w-]{43}$/

function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // Normalized, since keyboards can type the same accented letter as different characters
    scrypt(password.normalize('NFKC'), salt, 32, SCRYPT, (err, key) =>
      err ? reject(err) : resolve(key),
    )
  })
}

// "<salt>.<key>" in base64url: no `$`, which dotenv would expand
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  return `${salt.toString('base64url')}.${(await deriveKey(password, salt)).toString('base64url')}`
}

async function verifyPassword(password: string, hash: string): Promise<boolean> {
  const [salt, key] = hash.split('.').map((part) => Buffer.from(part, 'base64url'))
  return timingSafeEqual(await deriveKey(password, salt), key)
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
// 160 bits, the size RFC 4226 recommends
const TOTP_SECRET_RE = /^[A-Z2-7]{32}$/
const TOTP_STEP_MS = 30_000

export function createTotpSecret(): string {
  // 256 is a multiple of 32, so every letter is equally likely
  return Array.from(randomBytes(32), (byte) => BASE32[byte % 32]).join('')
}

// RFC 6238 with the defaults authenticator apps use: SHA-1, 30 seconds, 6 digits
export function totpCode(secret: string, now = Date.now()): string {
  const bits = Array.from(secret, (c) => BASE32.indexOf(c).toString(2).padStart(5, '0')).join('')
  const key = Buffer.from(bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(now / TOTP_STEP_MS)))
  const digest = createHmac('sha1', key).update(counter).digest()
  const offset = digest[digest.length - 1] & 0xf
  const value = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000
  return String(value).padStart(6, '0')
}

// One step either way, for a phone clock that's slightly off.
// shortcut: a code can be reused until it expires (~90 s), store the last one used if that matters
export function verifyTotp(secret: string, code: string, now = Date.now()): boolean {
  const given = Buffer.from(code.replace(/\s/g, ''))
  return [-1, 0, 1].some((step) => {
    const expected = Buffer.from(totpCode(secret, now + step * TOTP_STEP_MS))
    return given.length === expected.length && timingSafeEqual(given, expected)
  })
}

// The code goes first: without the phone a password can't even be tried, so guessing isn't
// practical without a rate limit, and bots don't spend the CPU that hashing takes
export async function verifyLogin(
  config: AuthConfig,
  password: unknown,
  code: unknown,
): Promise<boolean> {
  if (typeof password !== 'string' || typeof code !== 'string') return false
  return verifyTotp(config.totpSecret, code) && verifyPassword(password, config.passwordHash)
}

// Covers every credential, so changing any of them ends every session
function sessionMac(config: AuthConfig, expiresAt: string): Buffer {
  return createHmac('sha256', config.sessionSecret)
    .update(`${expiresAt}.${config.passwordHash}.${config.totpSecret}`)
    .digest()
}

export function signSession(config: AuthConfig, now = Date.now()): string {
  const expiresAt = String(now + SESSION_MAX_AGE_S * 1000)
  return `${expiresAt}.${sessionMac(config, expiresAt).toString('base64url')}`
}

export function verifySession(
  config: AuthConfig,
  token: string | undefined,
  now = Date.now(),
): boolean {
  const [expiresAt, signature, ...rest] = token?.split('.') ?? []
  if (!/^\d{1,15}$/.test(expiresAt ?? '') || !signature || rest.length > 0) return false
  const given = Buffer.from(signature, 'base64url')
  const expected = sessionMac(config, expiresAt)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false
  return Number(expiresAt) > now
}

// Fails closed: only a loopback host with none of the variables set is served without a login
export function checkAccess(
  host: string | null,
  sessionToken: string | undefined,
  env: Record<string, string | undefined> = process.env,
): Access {
  if (!isAllowedHost(host, env)) return { state: 'forbidden' }
  const sessionSecret = env.SESSION_SECRET?.trim() ?? ''
  const passwordHash = env.AUTH_PASSWORD_HASH?.trim() ?? ''
  const totpSecret = env.AUTH_TOTP_SECRET?.trim() ?? ''
  if (!sessionSecret && !passwordHash && !totpSecret) {
    return { state: isLoopbackHost(host) ? 'open' : 'forbidden' }
  }
  if (
    sessionSecret.length < 32 ||
    !PASSWORD_HASH_RE.test(passwordHash) ||
    !TOTP_SECRET_RE.test(totpSecret)
  ) {
    return { state: 'forbidden' }
  }
  const config = { sessionSecret, passwordHash, totpSecret }
  return { state: verifySession(config, sessionToken) ? 'signed-in' : 'signed-out', config }
}

// Checked next to the data as well as in proxy.ts, so bypassing the proxy isn't enough
export function hasAccess(
  headers: { get(name: string): string | null },
  cookies: { get(name: string): { value: string } | undefined },
): boolean {
  const { state } = checkAccess(headers.get('host'), cookies.get(SESSION_COOKIE)?.value)
  return state === 'open' || state === 'signed-in'
}
