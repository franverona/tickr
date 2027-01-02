import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import {
  checkAccess,
  SESSION_COOKIE,
  SESSION_MAX_AGE_S,
  signSession,
  verifyLogin,
  type AuthConfig,
} from '@/lib/auth'
import { isAllowedHost, isLoopbackHost } from '@/lib/hosts'
import { usesBlob } from '@/lib/upload-types'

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
    // The browser sends uploads straight to Blob
    `connect-src 'self'${usesBlob() ? ' https://vercel.com/api/blob/' : ''}`,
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

function isSameOrigin(request: NextRequest, host: string): boolean {
  const scheme = isLoopbackHost(host) ? 'http' : 'https'
  return request.headers.get('origin') === `${scheme}://${host}`
}

async function login(request: NextRequest, config: AuthConfig): Promise<NextResponse> {
  const form = await request.formData().catch(() => null)
  if (!(await verifyLogin(config, form?.get('password'), form?.get('code')))) {
    return redirect(request, '/login?error=1')
  }
  const response = redirect(request, '/')
  response.cookies.set(SESSION_COOKIE, signSession(config), {
    ...COOKIE_OPTIONS,
    maxAge: SESSION_MAX_AGE_S,
  })
  return response
}

function logout(request: NextRequest): NextResponse {
  const response = redirect(request, '/login')
  response.cookies.set(SESSION_COOKIE, '', { ...COOKIE_OPTIONS, maxAge: 0 })
  return response
}

// Browsers fetch the manifest and its icons without cookies
const PUBLIC_FILES = [
  '/icon.svg',
  '/favicon.ico',
  '/manifest.webmanifest',
  '/apple-icon.png',
  '/icon-512.png',
]

function isPublicAsset(pathname: string): boolean {
  return PUBLIC_FILES.includes(pathname) || pathname.startsWith('/_next/static/')
}

// No matcher: the JS chunks name the Server Actions, whose POSTs can go to any path.
// The login and logout POSTs are handled here for the same reason: letting an action through on
// those paths would let every action through.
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
    return pathname === '/login' ? redirect(request, '/') : serve(request)
  }

  const isAction = request.headers.has('next-action')
  if (request.method === 'POST' && !isAction && ['/login', '/logout'].includes(pathname)) {
    if (!isSameOrigin(request, host)) {
      return new NextResponse('Cross-origin request rejected', { status: 403 })
    }
    return pathname === '/login' ? login(request, access.config) : logout(request)
  }

  if (access.state === 'signed-in') {
    return pathname === '/login' ? redirect(request, '/') : serve(request)
  }
  // A redirect would reach an action's client as a page it can't use
  if (request.method !== 'GET' || isAction) {
    return new NextResponse('Unauthorized', { status: 401 })
  }
  return pathname === '/login' || isPublicAsset(pathname)
    ? serve(request)
    : redirect(request, '/login')
}
