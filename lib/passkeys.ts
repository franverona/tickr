import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server'
import { CHALLENGE_MAX_AGE_S, type Passkey } from './auth'
import { hostname, isLoopbackHost } from './hosts'

// ES256 and RS256: every authenticator supports one, and every Node version verifies both
const ALGORITHMS = [-7, -257]

// The library's 60 s default is too short to scan a QR code with a phone and confirm there
const TIMEOUT_MS = CHALLENGE_MAX_AGE_S * 1000

// Callers must have checked the host against the allowlist
export function siteOrigin(host: string): string {
  return `${isLoopbackHost(host) ? 'http' : 'https'}://${host}`
}

export function signInOptions(host: string) {
  return generateAuthenticationOptions({
    rpID: hostname(host)!,
    userVerification: 'required',
    timeout: TIMEOUT_MS,
  })
}

// The passkey's id, or null when the response doesn't prove possession of a listed passkey.
// `response` is untrusted: the library validates it and throws on anything malformed.
export async function verifySignIn(
  response: unknown,
  challenge: string,
  host: string,
  passkeys: Passkey[],
): Promise<string | null> {
  const assertion = response as AuthenticationResponseJSON | null
  const passkey = passkeys.find((p) => p.id === assertion?.id)
  if (!assertion || !passkey) return null
  try {
    const { verified } = await verifyAuthenticationResponse({
      response: assertion,
      expectedChallenge: challenge,
      expectedOrigin: siteOrigin(host),
      expectedRPID: hostname(host)!,
      requireUserVerification: true,
      credential: {
        id: passkey.id,
        publicKey: new Uint8Array(Buffer.from(passkey.publicKey, 'base64url')),
        // Synced passkeys always report 0, so there's no counter worth storing
        counter: 0,
      },
    })
    return verified ? passkey.id : null
  } catch (err) {
    console.warn('Passkey sign-in rejected:', err instanceof Error ? err.message : err)
    return null
  }
}

export function setupOptions(host: string, existing: Passkey[]) {
  return generateRegistrationOptions({
    rpName: 'Tickr',
    rpID: hostname(host)!,
    userName: 'Tickr',
    excludeCredentials: existing.map(({ id }) => ({ id })),
    // Discoverable, because sign-in doesn't list the passkey ids to visitors
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    supportedAlgorithmIDs: ALGORITHMS,
    timeout: TIMEOUT_MS,
  })
}

export async function verifySetup(
  response: unknown,
  challenge: string,
  host: string,
): Promise<Passkey | null> {
  try {
    const { verified, registrationInfo } = await verifyRegistrationResponse({
      response: response as RegistrationResponseJSON,
      expectedChallenge: challenge,
      expectedOrigin: siteOrigin(host),
      expectedRPID: hostname(host)!,
      requireUserVerification: true,
      supportedAlgorithmIDs: ALGORITHMS,
    })
    if (!verified) return null
    const { id, publicKey } = registrationInfo.credential
    return { id, publicKey: Buffer.from(publicKey).toString('base64url') }
  } catch (err) {
    console.warn('Passkey setup rejected:', err instanceof Error ? err.message : err)
    return null
  }
}
