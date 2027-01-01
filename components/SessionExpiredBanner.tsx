'use client'

import { useEffect, useState } from 'react'

const CHECK_INTERVAL_MS = 5 * 60_000

// With a session /login redirects, without one it answers 200. Null when it can't tell (offline,
// server error).
async function isSessionExpired(): Promise<boolean | null> {
  try {
    const res = await fetch('/login', { redirect: 'manual', cache: 'no-store' })
    if (res.type === 'opaqueredirect') return false
    return res.ok ? true : null
  } catch {
    return null
  }
}

// `failure`: any new non-null value triggers a check, since an expired session fails every save
export default function SessionExpiredBanner({ failure }: { failure: unknown }) {
  const [isExpired, setIsExpired] = useState(false)

  useEffect(() => {
    let cancelled = false
    function check() {
      if (document.visibilityState !== 'visible') return
      isSessionExpired().then((expired) => {
        if (!cancelled && expired !== null) setIsExpired(expired)
      })
    }
    if (failure) check()
    const interval = setInterval(check, CHECK_INTERVAL_MS)
    document.addEventListener('visibilitychange', check)
    return () => {
      cancelled = true
      clearInterval(interval)
      document.removeEventListener('visibilitychange', check)
    }
  }, [failure])

  if (!isExpired) return null
  return (
    <div
      role="alert"
      className="shrink-0 border-b border-amber-400/30 bg-amber-400/15 px-3 py-2 text-center text-sm text-amber-200"
    >
      Your session has expired, so changes aren’t being saved. Keep this task open,{' '}
      <a href="/login" target="_blank" className="font-medium underline">
        log in again
      </a>{' '}
      in a new tab, then come back here.
    </div>
  )
}
