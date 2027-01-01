import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser'

// Message is shown to the user as-is
class PasskeyError extends Error {}

async function post(url: string, body: unknown = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new PasskeyError(data?.error ?? `Request failed (HTTP ${res.status})`)
  return data
}

function assertSupported() {
  if (!browserSupportsWebAuthn()) {
    throw new PasskeyError("This browser doesn't support passkeys, or the page isn't on HTTPS.")
  }
}

export async function signInWithPasskey(): Promise<void> {
  assertSupported()
  const optionsJSON = await post('/login/options')
  await post('/login', await startAuthentication({ optionsJSON }))
}

// The new value for AUTH_PASSKEYS
export async function createPasskey(): Promise<string> {
  assertSupported()
  const optionsJSON = await post('/login/setup/options')
  const { passkeys } = await post('/login/setup', await startRegistration({ optionsJSON }))
  return passkeys
}

export function passkeyErrorMessage(err: unknown): string {
  if (err instanceof PasskeyError) return err.message
  const name = err instanceof Error ? err.name : ''
  // Browsers report a cancelled prompt, a timeout, no matching passkey and a failed phone
  // connection the same way
  if (name === 'NotAllowedError' || name === 'AbortError') {
    return 'The passkey prompt was cancelled, timed out or failed. Try again. With a phone, turn on Bluetooth on both devices.'
  }
  if (name === 'InvalidStateError') return 'This device already has a passkey for Tickr.'
  return 'Something went wrong. Check your connection and try again.'
}
