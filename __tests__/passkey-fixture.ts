import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto'

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest()
const b64 = (data: string | Buffer) => Buffer.from(data).toString('base64url')

// CBOR byte strings and text, enough for a passkey
const bytes = (b: Buffer) =>
  Buffer.concat([
    b.length < 256 ? Buffer.from([0x58, b.length]) : Buffer.from([0x59, b.length >> 8, b.length]),
    b,
  ])
const text = (s: string) => Buffer.concat([Buffer.from([0x60 + s.length]), Buffer.from(s)])

interface Overrides {
  rpID?: string
  flags?: number
}

const UP = 0x01
export const UP_UV = UP | 0x04
export const UP_ONLY = UP

// A software authenticator holding one ES256 passkey
export function createAuthenticator() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const { x, y } = publicKey.export({ format: 'jwk' })
  const cose = Buffer.concat([
    Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21]),
    bytes(Buffer.from(x!, 'base64url')),
    Buffer.from([0x22]),
    bytes(Buffer.from(y!, 'base64url')),
  ])
  const rawId = randomBytes(16)
  const id = b64(rawId)
  const authData = (rpID: string, flags: number) =>
    Buffer.concat([sha256(rpID), Buffer.from([flags, 0, 0, 0, 0])])
  const clientData = (type: string, challenge: string, origin: string) =>
    Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }))

  return {
    passkey: { id, publicKey: b64(cose) },
    signIn(challenge: string, origin: string, { rpID, flags = UP_UV }: Overrides = {}) {
      const data = authData(rpID ?? new URL(origin).hostname, flags)
      const client = clientData('webauthn.get', challenge, origin)
      const signature = createSign('sha256')
        .update(Buffer.concat([data, sha256(client)]))
        .sign(privateKey)
      return {
        id,
        rawId: id,
        type: 'public-key',
        clientExtensionResults: {},
        response: {
          authenticatorData: b64(data),
          clientDataJSON: b64(client),
          signature: b64(signature),
        },
      }
    },
    register(challenge: string, origin: string, { rpID, flags = UP_UV }: Overrides = {}) {
      const data = Buffer.concat([
        authData(rpID ?? new URL(origin).hostname, flags | 0x40),
        Buffer.alloc(16),
        Buffer.from([0, rawId.length]),
        rawId,
        cose,
      ])
      const attestation = Buffer.concat([
        Buffer.from([0xa3]),
        text('fmt'),
        text('none'),
        text('attStmt'),
        Buffer.from([0xa0]),
        text('authData'),
        bytes(data),
      ])
      return {
        id,
        rawId: id,
        type: 'public-key',
        clientExtensionResults: {},
        response: {
          attestationObject: b64(attestation),
          clientDataJSON: b64(clientData('webauthn.create', challenge, origin)),
        },
      }
    },
  }
}
