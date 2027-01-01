import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import {
  CHALLENGE_COOKIE,
  CHALLENGE_MAX_AGE_S,
  checkAccess,
  readToken,
  SESSION_COOKIE,
  SESSION_MAX_AGE_S,
  signToken,
  type AuthConfig,
} from '@/lib/auth'
import { isAllowedHost } from '@/lib/hosts'
import { setupOptions, signInOptions, siteOrigin, verifySetup, verifySignIn } from '@/lib/passkeys'

const COOKIE_OPTIONS = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' } as const

// Injected script could reach every Server Action, so only Next's own (nonced) scripts and what
// they load run. Styles stay inline: the editor sets style attributes, which a nonce can't cover.
// Descriptions can embed images and videos from anywhere.
function contentSecurityPolicy(nonce: string): string {
  const devEval = process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ''
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${devEval}`,
    "style-src 'self' 'unsafe-inline'",
    'img-src * data: blob:',
    'media-src * data: blob:',
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ')
}

function serve(request: NextRequest): NextResponse {
  // /api/uploads sets its own sandbox CSP, which this would replace
  if (/^\/(api\/)?uploads\//.test(request.nextUrl.pathname)) return NextResponse.next()
  const csp = contentSecurityPolicy(crypto.randomUUID())
  // Next reads the nonce from the request's CSP header and puts it on its scripts
  const headers = new Headers(request.headers)
  headers.set('Content-Security-Policy', csp)
  const response = NextResponse.next({ request: { headers } })
  response.headers.set('Content-Security-Policy', csp)
  return response
}

function redirect(request: NextRequest, path: string): NextResponse {
  return NextResponse.redirect(new URL(path, request.url), 303)
}

function sendChallenge(
  purpose: 'login' | 'setup',
  config: AuthConfig,
  options: { challenge: string },
): NextResponse {
  const response = NextResponse.json(options)
  response.cookies.set(
    CHALLENGE_COOKIE,
    signToken(config.secret, purpose, options.challenge, CHALLENGE_MAX_AGE_S),
    { ...COOKIE_OPTIONS, maxAge: CHALLENGE_MAX_AGE_S },
  )
  return response
}

async function signIn(request: NextRequest, host: string, config: AuthConfig) {
  const challenge = readToken(config.secret, 'login', request.cookies.get(CHALLENGE_COOKIE)?.value)
  const body: unknown = await request.json().catch(() => null)
  const passkeyId = challenge && (await verifySignIn(body, challenge, host, config.passkeys))
  const response = passkeyId
    ? NextResponse.json({ ok: true })
    : NextResponse.json({ error: 'Sign-in failed. Try again.' }, { status: 401 })
  if (passkeyId) {
    response.cookies.set(
      SESSION_COOKIE,
      signToken(config.secret, 'session', passkeyId, SESSION_MAX_AGE_S),
      { ...COOKIE_OPTIONS, maxAge: SESSION_MAX_AGE_S },
    )
  }
  response.cookies.set(CHALLENGE_COOKIE, '', { ...COOKIE_OPTIONS, maxAge: 0 })
  return response
}

// Saves nothing: a passkey only counts once the owner puts it in AUTH_PASSKEYS
async function setUp(request: NextRequest, host: string, config: AuthConfig) {
  const challenge = readToken(config.secret, 'setup', request.cookies.get(CHALLENGE_COOKIE)?.value)
  const body: unknown = await request.json().catch(() => null)
  const passkey = challenge && (await verifySetup(body, challenge, host))
  const response = passkey
    ? NextResponse.json({ passkeys: JSON.stringify([...config.passkeys, passkey]) })
    : NextResponse.json({ error: "Couldn't create the passkey. Try again." }, { status: 400 })
  response.cookies.set(CHALLENGE_COOKIE, '', { ...COOKIE_OPTIONS, maxAge: 0 })
  return response
}

function isPublicAsset(pathname: string): boolean {
  return (
    pathname === '/icon.svg' || pathname === '/favicon.ico' || pathname.startsWith('/_next/static/')
  )
}

// No matcher: the JS chunks name the Server Actions, whose POSTs can go to any path.
// The login, setup and logout POSTs are handled here for the same reason: letting an action
// through on those paths would let every action through.
export async function proxy(request: NextRequest) {
  const host = request.headers.get('host')
  if (!host || !isAllowedHost(host)) {
    return new NextResponse('Host not allowed. See ALLOWED_HOSTS in the README.', { status: 403 })
  }
  const { pathname } = request.nextUrl
  const access = checkAccess(host, request.cookies.get(SESSION_COOKIE)?.value)
  if (access.state === 'forbidden') {
    return new NextResponse('Login not configured. See Login in the README.', { status: 403 })
  }
  if (access.state === 'open') {
    return pathname === '/login' || pathname === '/login/setup'
      ? redirect(request, '/')
      : serve(request)
  }

  const { state, config } = access
  const canSetUp = state === 'setup' || state === 'signed-in'
  const isAction = request.headers.has('next-action')

  if (request.method === 'POST' && !isAction) {
    const handler = {
      '/login/options': async () =>
        state === 'signed-out' && sendChallenge('login', config, await signInOptions(host)),
      '/login': async () => state === 'signed-out' && signIn(request, host, config),
      '/login/setup/options': async () =>
        canSetUp && sendChallenge('setup', config, await setupOptions(host, config.passkeys)),
      '/login/setup': async () => canSetUp && setUp(request, host, config),
      '/logout': async () => {
        const response = redirect(request, '/login')
        response.cookies.set(SESSION_COOKIE, '', { ...COOKIE_OPTIONS, maxAge: 0 })
        return response
      },
    }[pathname]
    if (handler) {
      if (request.headers.get('origin') !== siteOrigin(host)) {
        return new NextResponse('Cross-origin request rejected', { status: 403 })
      }
      return (await handler()) || NextResponse.json({ error: 'Not available' }, { status: 409 })
    }
  }

  if (state === 'signed-in') {
    return pathname === '/login' ? redirect(request, '/') : serve(request)
  }
  // A redirect would reach an action's client as a page it can't use
  if (request.method !== 'GET' || isAction) {
    return new NextResponse('Unauthorized', { status: 401 })
  }
  const entry = state === 'setup' ? '/login/setup' : '/login'
  return pathname === entry || isPublicAsset(pathname) ? serve(request) : redirect(request, entry)
}
