import { NextRequest } from 'next/server'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createTotpSecret,
  hashPassword,
  SESSION_COOKIE,
  signSession,
  totpCode,
  type AuthConfig,
} from '../lib/auth'
import manifest from '../app/manifest'
import { proxy } from '../proxy'

const HOST = 'tickr.test'
const ORIGIN = `https://${HOST}`
const PASSWORD = 'correct horse battery'
let config: AuthConfig

beforeAll(async () => {
  config = {
    sessionSecret: 's'.repeat(32),
    passwordHash: await hashPassword(PASSWORD),
    totpSecret: createTotpSecret(),
  }
})

interface RequestOptions {
  host?: string | null
  method?: string
  headers?: Record<string, string>
  cookies?: Record<string, string>
  body?: URLSearchParams
}

function send(path: string, { host = HOST, method, headers, cookies, body }: RequestOptions = {}) {
  const cookie = Object.entries(cookies ?? {})
    .map(([k, v]) => `${k}=${v}`)
    .join('; ')
  return proxy(
    new NextRequest(`${ORIGIN}${path}`, {
      method: method ?? 'GET',
      headers: { ...(host && { host }), ...(cookie && { cookie }), ...headers },
      body,
    }),
  )
}

const post = (path: string, options: RequestOptions = {}) =>
  send(path, { method: 'POST', ...options, headers: { origin: ORIGIN, ...options.headers } })

const session = () => ({ [SESSION_COOKIE]: signSession(config) })
const passes = (res: Response) => res.headers.get('x-middleware-next') === '1'
const redirectOf = (res: Response) =>
  res.status === 303 ? new URL(res.headers.get('location')!).pathname : null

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
    for (const path of ['/', '/login']) {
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

  it('only allows direct uploads when Vercel Blob is connected', async () => {
    vi.stubEnv('BLOB_STORE_ID', '')
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', '')
    expect(await csp('/')).toContain("connect-src 'self';")
    vi.stubEnv('BLOB_STORE_ID', 'store_x')
    expect(await csp('/')).toContain("connect-src 'self' https://vercel.com/api/blob/;")
  })

  it('leaves uploads to their own sandbox policy', async () => {
    expect(await csp('/uploads/a.svg')).toBeNull()
    expect(await csp('/api/uploads/a.svg')).toBeNull()
  })
})

describe('with a login', () => {
  beforeEach(() => {
    vi.stubEnv('ALLOWED_HOSTS', HOST)
    vi.stubEnv('SESSION_SECRET', config.sessionSecret)
    vi.stubEnv('AUTH_PASSWORD_HASH', config.passwordHash)
    vi.stubEnv('AUTH_TOTP_SECRET', config.totpSecret)
  })

  it.each([HOST, 'localhost'])('sends logged-out pages on %s to the login', async (host) => {
    for (const path of ['/', '/uploads/a.png', '/api/uploads/a.png', '/login/x', '/_next/x']) {
      expect(redirectOf(await send(path, { host }))).toBe('/login')
    }
  })

  it('serves the login page and its assets', async () => {
    for (const path of ['/login', '/icon.svg', '/favicon.ico', '/_next/static/chunks/a.js']) {
      expect(passes(await send(path))).toBe(true)
    }
  })

  it('serves the manifest and its icons, and nothing under or next to them', async () => {
    for (const path of ['/manifest.webmanifest', ...manifest().icons!.map(({ src }) => src)]) {
      expect(passes(await send(path))).toBe(true)
      expect(redirectOf(await send(`${path}/x`))).toBe('/login')
      expect(redirectOf(await send(`${path}x`))).toBe('/login')
    }
  })

  it('answers 401 to logged-out actions and uploads, on any path', async () => {
    const action = { headers: { 'next-action': 'x' } }
    for (const path of ['/', '/login', '/logout', '/_next/static/a.js']) {
      expect((await post(path, action)).status).toBe(401)
    }
    expect((await send('/login', action)).status).toBe(401)
    expect((await post('/api/upload')).status).toBe(401)
  })

  it('serves everything with a session, and skips the login page', async () => {
    const cookies = session()
    expect(passes(await send('/', { cookies }))).toBe(true)
    expect(passes(await post('/', { cookies, headers: { 'next-action': 'x' } }))).toBe(true)
    expect(redirectOf(await send('/login', { cookies }))).toBe('/')
  })

  it('rejects an altered session', async () => {
    const cookies = { [SESSION_COOKIE]: `${session()[SESSION_COOKIE]}x` }
    expect(redirectOf(await send('/', { cookies }))).toBe('/login')
  })

  const logIn = (password: string, code: string) =>
    post('/login', { body: new URLSearchParams({ password, code }) })

  it('logs in with the password and the code', async () => {
    const res = await logIn(PASSWORD, totpCode(config.totpSecret))
    expect(redirectOf(res)).toBe('/')
    const cookie = res.cookies.get(SESSION_COOKIE)!
    expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: 'lax', path: '/' })
    expect(passes(await send('/', { cookies: { [SESSION_COOKIE]: cookie.value } }))).toBe(true)
  })

  it('gives the same answer to a wrong password, a wrong code and an empty form', async () => {
    for (const res of [
      await logIn('wrong', totpCode(config.totpSecret)),
      await logIn(PASSWORD, 'abcdef'),
      await post('/login'),
    ]) {
      expect(res.headers.get('location')).toBe(`${ORIGIN}/login?error=1`)
      expect(res.cookies.get(SESSION_COOKIE)).toBeUndefined()
    }
  })

  it('rejects cross-origin login and logout requests', async () => {
    for (const path of ['/login', '/logout']) {
      for (const origin of ['https://evil.test', 'null', `http://${HOST}`]) {
        const res = await post(path, { cookies: session(), headers: { origin } })
        expect(res.status).toBe(403)
      }
      expect((await send(path, { method: 'POST', cookies: session() })).status).toBe(403)
    }
  })

  it('logs out', async () => {
    const res = await post('/logout', { cookies: session() })
    expect(redirectOf(res)).toBe('/login')
    expect(res.cookies.get(SESSION_COOKIE)).toMatchObject({ value: '', maxAge: 0 })
  })
})
