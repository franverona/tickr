import { describe, expect, it } from 'vitest'
import { checkAccess, readToken, SESSION_MAX_AGE_S, signToken } from '../lib/auth'

const secret = 'a'.repeat(32)
const passkeys = JSON.stringify([
  { id: 'mac', publicKey: 'AAAA' },
  { id: 'phone', publicKey: 'BBBB' },
])
const ALLOWED_HOSTS = 'tickr.test'
const session = (id: string) => signToken(secret, 'session', id, SESSION_MAX_AGE_S)

describe('checkAccess', () => {
  const state = (host: string | null, env: Record<string, string>, token?: string) =>
    checkAccess(host, token, { ALLOWED_HOSTS, ...env }).state

  it('is open only on loopback with no login configured', () => {
    expect(state('localhost:9876', {})).toBe('open')
    expect(state('localhost:9876', { SESSION_SECRET: '', AUTH_PASSKEYS: ' ' })).toBe('open')
    expect(state('tickr.test', {})).toBe('forbidden')
  })

  it.each(['localhost:9876', 'tickr.test'])('needs a session on %s once configured', (host) => {
    const env = { SESSION_SECRET: secret, AUTH_PASSKEYS: passkeys }
    expect(state(host, env)).toBe('signed-out')
    expect(state(host, env, session('mac'))).toBe('signed-in')
  })

  it.each(['localhost:9876', 'tickr.test'])('only allows setup on %s without passkeys', (host) => {
    expect(state(host, { SESSION_SECRET: secret })).toBe('setup')
    expect(state(host, { SESSION_SECRET: secret }, session('mac'))).toBe('setup')
  })

  it.each([
    { AUTH_PASSKEYS: passkeys },
    { SESSION_SECRET: 'short', AUTH_PASSKEYS: passkeys },
    { SESSION_SECRET: 'short' },
    ...['junk', '[]', '{}', '[null]', '[{"id":"mac"}]', '[{"id":"a.b","publicKey":"AAAA"}]'].map(
      (AUTH_PASSKEYS) => ({ SESSION_SECRET: secret, AUTH_PASSKEYS }),
    ),
  ])('fails closed on a partial or malformed config: %o', (env) => {
    expect(state('localhost', env as Record<string, string>, session('mac'))).toBe('forbidden')
    expect(state('tickr.test', env as Record<string, string>, session('mac'))).toBe('forbidden')
  })

  it('refuses hosts off the allowlist even with a session', () => {
    const env = { SESSION_SECRET: secret, AUTH_PASSKEYS: passkeys }
    expect(state('tickr.vercel.app', env, session('mac'))).toBe('forbidden')
    expect(state(null, env, session('mac'))).toBe('forbidden')
  })

  it('ends the sessions of a removed passkey', () => {
    const env = { SESSION_SECRET: secret, AUTH_PASSKEYS: '[{"id":"phone","publicKey":"BBBB"}]' }
    expect(state('tickr.test', env, session('mac'))).toBe('signed-out')
    expect(state('tickr.test', env, session('phone'))).toBe('signed-in')
  })

  it("doesn't accept a login or setup challenge as a session", () => {
    const env = { SESSION_SECRET: secret, AUTH_PASSKEYS: passkeys }
    for (const purpose of ['login', 'setup'] as const) {
      expect(state('tickr.test', env, signToken(secret, purpose, 'mac', 300))).toBe('signed-out')
    }
  })
})

describe('signToken / readToken', () => {
  const now = 1_700_000_000_000
  const token = signToken(secret, 'session', 'mac', 60, now)
  const read = (t: string | undefined, at = now, key = secret) => readToken(key, 'session', t, at)

  it('returns the value until it expires', () => {
    expect(read(token)).toBe('mac')
    expect(read(token, now + 59_999)).toBe('mac')
    expect(read(token, now + 60_000)).toBeNull()
  })

  it('rejects another secret, so changing it signs everyone out', () => {
    expect(read(token, now, 'b'.repeat(32))).toBeNull()
  })

  it('rejects an altered token, and junk', () => {
    const [expiresAt, value, signature] = token.split('.')
    expect(read(`${Number(expiresAt) + 1}.${value}.${signature}`)).toBeNull()
    expect(read(`${expiresAt}.phone.${signature}`)).toBeNull()
    expect(read(`${expiresAt}.${value}.${signature.slice(1)}`)).toBeNull()
    expect(read(`${token}.x`)).toBeNull()
    expect(read(`${expiresAt}.${value}.`)).toBeNull()
    expect(read('')).toBeNull()
    expect(read(undefined)).toBeNull()
  })
})
