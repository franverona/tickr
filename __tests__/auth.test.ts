import { beforeAll, describe, expect, it } from 'vitest'
import {
  checkAccess,
  createTotpSecret,
  hashPassword,
  SESSION_MAX_AGE_S,
  signSession,
  totpCode,
  verifyLogin,
  verifySession,
  verifyTotp,
  type AuthConfig,
} from '../lib/auth'

const PASSWORD = 'correct horse battery'
let config: AuthConfig
let vars: Record<string, string>

beforeAll(async () => {
  config = {
    sessionSecret: 's'.repeat(32),
    passwordHash: await hashPassword(PASSWORD),
    totpSecret: createTotpSecret(),
  }
  vars = {
    ALLOWED_HOSTS: 'tickr.test',
    SESSION_SECRET: config.sessionSecret,
    AUTH_PASSWORD_HASH: config.passwordHash,
    AUTH_TOTP_SECRET: config.totpSecret,
  }
})

describe('totpCode', () => {
  // RFC 6238, appendix B: the SHA-1 values, cut to their last 6 digits
  it.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
    [20000000000, '353130'],
  ])('matches the RFC at %i s', (seconds, code) => {
    expect(totpCode('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', seconds * 1000)).toBe(code)
  })
})

describe('verifyTotp', () => {
  const now = 1_700_000_010_000
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
  const verify = (code: string) => verifyTotp(secret, code, now)

  it('accepts the current code and its neighbours, spaces included', () => {
    for (const offset of [-30_000, 0, 30_000]) {
      expect(verify(totpCode(secret, now + offset))).toBe(true)
    }
    const code = totpCode(secret, now)
    expect(verify(` ${code.slice(0, 3)} ${code.slice(3)}`)).toBe(true)
  })

  it('rejects older codes, other keys and junk', () => {
    expect(verify(totpCode(secret, now - 90_000))).toBe(false)
    expect(verify(totpCode('A'.repeat(32), now))).toBe(false)
    for (const junk of ['', '12345', '1234567', 'abcdef', '１２３４５６']) {
      expect(verify(junk)).toBe(false)
    }
  })
})

describe('verifyLogin', () => {
  it('needs both the password and the code', async () => {
    const code = totpCode(config.totpSecret)
    expect(await verifyLogin(config, PASSWORD, code)).toBe(true)
    expect(await verifyLogin(config, `${PASSWORD} `, code)).toBe(false)
    expect(await verifyLogin(config, '', code)).toBe(false)
    expect(await verifyLogin(config, PASSWORD, 'abcdef')).toBe(false)
    expect(await verifyLogin(config, undefined, code)).toBe(false)
    expect(await verifyLogin(config, PASSWORD, null)).toBe(false)
  })

  it('accepts an accented password however it was typed', async () => {
    const accented = { ...config, passwordHash: await hashPassword('contraseña'.normalize('NFC')) }
    const code = totpCode(config.totpSecret)
    expect(await verifyLogin(accented, 'contraseña'.normalize('NFD'), code)).toBe(true)
  })
})

describe('sessions', () => {
  const now = 1_700_000_000_000

  it('last 7 days', () => {
    const token = signSession(config, now)
    expect(SESSION_MAX_AGE_S).toBe(7 * 86_400)
    expect(verifySession(config, token, now + SESSION_MAX_AGE_S * 1000 - 1)).toBe(true)
    expect(verifySession(config, token, now + SESSION_MAX_AGE_S * 1000)).toBe(false)
  })

  it.each(['sessionSecret', 'passwordHash', 'totpSecret'] as const)(
    'end when %s changes',
    (key) => {
      const token = signSession(config, now)
      expect(verifySession({ ...config, [key]: `${config[key]}x` }, token, now)).toBe(false)
    },
  )

  it('reject an altered token, and junk', () => {
    const [expiresAt, signature] = signSession(config, now).split('.')
    for (const token of [
      `${Number(expiresAt) + 1}.${signature}`,
      `${expiresAt}.${signature.slice(1)}`,
      `${expiresAt}.${signature}.x`,
      `${expiresAt}.`,
      '',
      undefined,
    ]) {
      expect(verifySession(config, token, now)).toBe(false)
    }
  })
})

describe('checkAccess', () => {
  const state = (host: string | null, v: Record<string, string>, token?: string) =>
    checkAccess(host, token, v).state

  it('is open only on loopback with no login configured', () => {
    const none = { ALLOWED_HOSTS: 'tickr.test', SESSION_SECRET: '', AUTH_TOTP_SECRET: ' ' }
    expect(state('localhost:9876', {})).toBe('open')
    expect(state('localhost:9876', none)).toBe('open')
    expect(state('tickr.test', none)).toBe('forbidden')
  })

  it.each(['localhost:9876', 'tickr.test'])('needs a session on %s once configured', (host) => {
    expect(state(host, vars)).toBe('signed-out')
    expect(state(host, vars, signSession(config))).toBe('signed-in')
  })

  it.each(['SESSION_SECRET', 'AUTH_PASSWORD_HASH', 'AUTH_TOTP_SECRET'])(
    'fails closed when %s is missing, malformed or the only one set',
    (key) => {
      for (const host of ['localhost', 'tickr.test']) {
        for (const value of ['', 'junk', vars[key].slice(1)]) {
          expect(state(host, { ...vars, [key]: value }, signSession(config))).toBe('forbidden')
        }
        expect(state(host, { ALLOWED_HOSTS: 'tickr.test', [key]: vars[key] })).toBe('forbidden')
      }
    },
  )

  it('refuses hosts off the allowlist even with a session', () => {
    expect(state('tickr.vercel.app', vars, signSession(config))).toBe('forbidden')
    expect(state(null, vars, signSession(config))).toBe('forbidden')
  })
})
