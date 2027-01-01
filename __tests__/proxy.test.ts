import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHALLENGE_COOKIE, SESSION_COOKIE, signToken } from '../lib/auth'
import { proxy } from '../proxy'
import { createAuthenticator } from './passkey-fixture'

const SECRET = 's'.repeat(32)
const HOST = 'tickr.test'
const ORIGIN = `https://${HOST}`
const device = createAuthenticator()

interface RequestOptions {
  host?: string | null
  method?: string
  headers?: Record<string, string>
  cookies?: Record<string, string>
  body?: unknown
}

function send(path: string, { host = HOST, method, headers, cookies, body }: RequestOptions = {}) {
  const cookie = Object.entries(cookies ?? {})
    .map(([k, v]) => `${k}=${v}`)
    .join('; ')
  return proxy(
    new NextRequest(`${ORIGIN}${path}`, {
      method: method ?? 'GET',
      headers: { ...(host && { host }), ...(cookie && { cookie }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )
}

const post = (path: string, options: RequestOptions = {}) =>
  send(path, { method: 'POST', ...options, headers: { origin: ORIGIN, ...options.headers } })

const session = () => ({ [SESSION_COOKIE]: signToken(SECRET, 'session', device.passkey.id, 60) })
const passes = (res: Response) => res.headers.get('x-middleware-next') === '1'
const redirectOf = (res: Response) =>
  res.status === 303 ? new URL(res.headers.get('location')!).pathname : null

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('without a login', () => {
  it.each(['localhost:9876', '127.0.0.1:3000', '[::1]:9876', 'LOCALHOST'])(
    'serves %s',
    async (host) => {
      expect(passes(await send('/', { host }))).toBe(true)
    },
  )

  it.each(['evil.test:9876', 'localhost.evil.test', '192.168.1.5:9876', null])(
    'rejects %s',
    async (host) => {
      expect((await send('/', { host })).status).toBe(403)
    },
  )

  it('refuses ALLOWED_HOSTS until the login is configured', async () => {
    vi.stubEnv('ALLOWED_HOSTS', 'tickr.lan, tickr.test')
    for (const path of ['/', '/login', '/login/setup']) {
      expect((await send(path)).status).toBe(403)
    }
  })

  it('has no login page', async () => {
    expect(redirectOf(await send('/login', { host: 'localhost' }))).toBe('/')
  })
})

describe('Content Security Policy', () => {
  const csp = async (path: string) =>
    (await send(path, { host: 'localhost' })).headers.get('content-security-policy')

  it('only allows scripts with a nonce that changes per request', async () => {
    const [a, b] = [await csp('/'), await csp('/')]
    expect(a).toMatch(/script-src 'self' 'nonce-[\w-]+' 'strict-dynamic';/)
    expect(a).toContain("frame-ancestors 'none'")
    expect(a).not.toBe(b)
  })

  it('leaves uploads to their own sandbox policy', async () => {
    expect(await csp('/uploads/a.svg')).toBeNull()
    expect(await csp('/api/uploads/a.svg')).toBeNull()
  })
})

describe('with a login', () => {
  beforeEach(() => {
    vi.stubEnv('ALLOWED_HOSTS', HOST)
    vi.stubEnv('SESSION_SECRET', SECRET)
    vi.stubEnv('AUTH_PASSKEYS', JSON.stringify([device.passkey]))
  })

  it.each([HOST, 'localhost'])('sends logged-out pages on %s to the login', async (host) => {
    for (const path of ['/', '/uploads/a.png', '/api/uploads/a.png', '/login/setup', '/_next/x']) {
      expect(redirectOf(await send(path, { host }))).toBe('/login')
    }
  })

  it('serves the login page and its assets', async () => {
    for (const path of ['/login', '/icon.svg', '/favicon.ico', '/_next/static/chunks/a.js']) {
      expect(passes(await send(path))).toBe(true)
    }
  })

  it('answers 401 to logged-out actions and uploads, on any path', async () => {
    const action = { headers: { 'next-action': 'x' } }
    for (const path of ['/', '/login', '/login/options', '/logout', '/_next/static/a.js']) {
      expect((await post(path, action)).status).toBe(401)
    }
    expect((await send('/login', action)).status).toBe(401)
    expect((await post('/api/upload')).status).toBe(401)
  })

  it('serves everything with a session, and skips the login page', async () => {
    const cookies = session()
    expect(passes(await send('/', { cookies }))).toBe(true)
    expect(passes(await send('/login/setup', { cookies }))).toBe(true)
    expect(passes(await post('/', { cookies, headers: { 'next-action': 'x' } }))).toBe(true)
    expect(redirectOf(await send('/login', { cookies }))).toBe('/')
  })

  it('rejects an altered session', async () => {
    const cookies = { [SESSION_COOKIE]: `${session()[SESSION_COOKIE]}x` }
    expect(redirectOf(await send('/', { cookies }))).toBe('/login')
  })

  it('signs in with a passkey', async () => {
    const options = await post('/login/options')
    const { challenge } = await options.json()
    const cookies = { [CHALLENGE_COOKIE]: options.cookies.get(CHALLENGE_COOKIE)!.value }
    const res = await post('/login', { cookies, body: device.signIn(challenge, ORIGIN) })
    expect(res.status).toBe(200)
    expect(res.cookies.get(CHALLENGE_COOKIE)?.value).toBe('')
    const cookie = res.cookies.get(SESSION_COOKIE)!
    expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: 'lax', path: '/' })
    expect(passes(await send('/', { cookies: { [SESSION_COOKIE]: cookie.value } }))).toBe(true)
  })

  it('rejects a sign-in with no challenge, an expired one or a setup one', async () => {
    const challenge = Buffer.from('challenge').toString('base64url')
    const body = device.signIn(challenge, ORIGIN)
    for (const token of [
      '',
      signToken(SECRET, 'login', challenge, -1),
      signToken(SECRET, 'setup', challenge, 60),
    ]) {
      const res = await post('/login', { cookies: { [CHALLENGE_COOKIE]: token }, body })
      expect(res.status).toBe(401)
      expect(res.cookies.get(SESSION_COOKIE)).toBeUndefined()
    }
  })

  it('rejects cross-origin login, setup and logout requests', async () => {
    for (const path of ['/login/options', '/login', '/login/setup', '/logout']) {
      for (const origin of ['https://evil.test', 'null', `http://${HOST}`]) {
        const res = await post(path, { cookies: session(), headers: { origin } })
        expect(res.status).toBe(403)
      }
      expect((await send(path, { method: 'POST', cookies: session() })).status).toBe(403)
    }
  })

  it('keeps setup closed to logged-out visitors', async () => {
    expect((await post('/login/setup/options')).status).toBe(409)
    expect((await post('/login/setup', { body: {} })).status).toBe(409)
  })

  it('adds a second passkey to the list while signed in', async () => {
    const options = await post('/login/setup/options', { cookies: session() })
    const { challenge } = await options.json()
    const second = createAuthenticator()
    const res = await post('/login/setup', {
      cookies: { ...session(), [CHALLENGE_COOKIE]: options.cookies.get(CHALLENGE_COOKIE)!.value },
      body: second.register(challenge, ORIGIN),
    })
    expect(JSON.parse((await res.json()).passkeys)).toEqual([device.passkey, second.passkey])
  })

  it('logs out', async () => {
    const res = await post('/logout', { cookies: session() })
    expect(redirectOf(res)).toBe('/login')
    expect(res.cookies.get(SESSION_COOKIE)).toMatchObject({ value: '', maxAge: 0 })
  })
})

describe('before any passkey is set', () => {
  beforeEach(() => {
    vi.stubEnv('ALLOWED_HOSTS', HOST)
    vi.stubEnv('SESSION_SECRET', SECRET)
  })

  it('serves only the setup page', async () => {
    expect(passes(await send('/login/setup'))).toBe(true)
    for (const path of ['/', '/login', '/uploads/a.png']) {
      expect(redirectOf(await send(path, { cookies: session() }))).toBe('/login/setup')
    }
    expect((await post('/', { headers: { 'next-action': 'x' } })).status).toBe(401)
    expect((await post('/login/options')).status).toBe(409)
  })

  it('creates the first passkey', async () => {
    const options = await post('/login/setup/options')
    const { challenge } = await options.json()
    const res = await post('/login/setup', {
      cookies: { [CHALLENGE_COOKIE]: options.cookies.get(CHALLENGE_COOKIE)!.value },
      body: device.register(challenge, ORIGIN),
    })
    expect(JSON.parse((await res.json()).passkeys)).toEqual([device.passkey])
    expect(res.cookies.get(SESSION_COOKIE)).toBeUndefined()
  })
})
