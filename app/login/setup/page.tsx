'use client'

import { useState } from 'react'
import Logo from '@/components/Logo'
import { createPasskey, passkeyErrorMessage } from '@/lib/passkey-client'

export default function PasskeySetupPage() {
  const [error, setError] = useState('')
  const [isPending, setIsPending] = useState(false)
  const [passkeys, setPasskeys] = useState('')

  async function handleCreate() {
    setError('')
    setIsPending(true)
    try {
      setPasskeys(await createPasskey())
    } catch (err) {
      setError(passkeyErrorMessage(err))
    } finally {
      setIsPending(false)
    }
  }

  return (
    <main className="flex min-h-full items-center justify-center p-6">
      <div className="border-surface-700 bg-surface-800 flex w-full max-w-lg flex-col gap-4 rounded-xl border p-6">
        <div className="flex items-center gap-2">
          <Logo size={26} />
          <h1 className="text-lg font-bold tracking-tight">Set up a passkey</h1>
        </div>
        {passkeys ? (
          <>
            <label className="text-surface-300 flex flex-col gap-2 text-sm">
              <span>
                Nothing is saved yet. Set <code>AUTH_PASSKEYS</code> to this value, replacing any
                current one, then redeploy or restart Tickr:
              </span>
              <textarea
                readOnly
                rows={6}
                value={passkeys}
                onFocus={(e) => e.target.select()}
                className="border-surface-600 bg-surface-900 text-surface-100 rounded-lg border p-2.5 font-mono text-xs break-all"
              />
            </label>
            <p className="text-surface-400 text-sm">It only has public keys, so it isn’t secret.</p>
          </>
        ) : (
          <>
            <p className="text-surface-300 text-sm">
              Create a passkey with this device or your password manager. It only works once you add
              it to Tickr’s <code>AUTH_PASSKEYS</code> setting.
            </p>
            {error && (
              <p role="alert" className="text-sm text-red-400">
                {error}
              </p>
            )}
            <button
              onClick={handleCreate}
              disabled={isPending}
              className="bg-primary-600 text-surface-900 hover:bg-primary-500 rounded-lg px-3 py-2 text-sm font-medium transition-colors disabled:opacity-50"
            >
              {isPending ? 'Waiting for your passkey…' : 'Create passkey'}
            </button>
          </>
        )}
      </div>
    </main>
  )
}
