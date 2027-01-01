import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setupOptions, signInOptions, verifySetup, verifySignIn } from '../lib/passkeys'
import { createAuthenticator, UP_ONLY } from './passkey-fixture'

const HOST = 'tickr.test'
const ORIGIN = 'https://tickr.test'
const challenge = Buffer.from('a random challenge').toString('base64url')
const other = Buffer.from('another challenge').toString('base64url')
const device = createAuthenticator()

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

it('leaves 5 minutes for the prompt, enough to use a phone by QR code', async () => {
  expect((await signInOptions(HOST)).timeout).toBe(300_000)
  expect((await setupOptions(HOST, [])).timeout).toBe(300_000)
})

describe('verifySignIn', () => {
  const verify = (response: unknown) => verifySignIn(response, challenge, HOST, [device.passkey])

  it('accepts a listed passkey', async () => {
    expect(await verify(device.signIn(challenge, ORIGIN))).toBe(device.passkey.id)
  })

  it('accepts localhost over http, port included', async () => {
    const response = device.signIn(challenge, 'http://localhost:3100')
    expect(await verifySignIn(response, challenge, 'localhost:3100', [device.passkey])).toBe(
      device.passkey.id,
    )
  })

  it.each([
    ['an unlisted passkey', createAuthenticator().signIn(challenge, ORIGIN)],
    [
      "another key using a listed passkey's id",
      {
        ...createAuthenticator().signIn(challenge, ORIGIN),
        id: device.passkey.id,
        rawId: device.passkey.id,
      },
    ],
    ['another challenge', device.signIn(other, ORIGIN)],
    ['another origin', device.signIn(challenge, 'https://evil.test', { rpID: HOST })],
    ['plain http', device.signIn(challenge, 'http://tickr.test')],
    ['another domain', device.signIn(challenge, ORIGIN, { rpID: 'evil.test' })],
    ['no user verification', device.signIn(challenge, ORIGIN, { flags: UP_ONLY })],
    ['a registration', device.register(challenge, ORIGIN)],
    ['an empty response', { id: device.passkey.id }],
    ['null', null],
  ])('rejects %s', async (_name, response) => {
    expect(await verify(response)).toBeNull()
  })
})

describe('verifySetup', () => {
  it('returns a passkey that can then sign in', async () => {
    const passkey = await verifySetup(device.register(challenge, ORIGIN), challenge, HOST)
    expect(passkey).toEqual(device.passkey)
    const response = device.signIn(other, ORIGIN)
    expect(await verifySignIn(response, other, HOST, [passkey!])).toBe(passkey!.id)
  })

  it.each([
    ['another challenge', device.register(other, ORIGIN)],
    ['another origin', device.register(challenge, 'https://evil.test', { rpID: HOST })],
    ['no user verification', device.register(challenge, ORIGIN, { flags: UP_ONLY })],
    ['null', null],
  ])('rejects %s', async (_name, response) => {
    expect(await verifySetup(response, challenge, HOST)).toBeNull()
  })
})
