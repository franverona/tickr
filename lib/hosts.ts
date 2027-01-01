const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]'])

export function hostname(host: string | null): string | null {
  if (!host) return null
  try {
    return new URL(`http://${host}`).hostname
  } catch {
    return null
  }
}

export function isLoopbackHost(host: string | null): boolean {
  const name = hostname(host)
  return name !== null && LOOPBACK_HOSTNAMES.has(name)
}

// DNS rebinding makes Origin and Host match, but Host still carries the attacker's domain
export function isAllowedHost(
  host: string | null,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const name = hostname(host)
  if (name === null) return false
  const allowed = (env.ALLOWED_HOSTS ?? '').split(',').map((h) => hostname(h.trim()))
  return LOOPBACK_HOSTNAMES.has(name) || allowed.includes(name)
}
