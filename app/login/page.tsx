'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import Logo from '@/components/Logo'
import { passkeyErrorMessage, signInWithPasskey } from '@/lib/passkey-client'

export default function LoginPage() {
  const router = useRouter()
  const [error, setError] = useState('')
  const [isPending, setIsPending] = useState(false)

  async function handleSignIn() {
    setError('')
    setIsPending(true)
    try {
      await signInWithPasskey()
      router.replace('/')
    } catch (err) {
      setError(passkeyErrorMessage(err))
      setIsPending(false)
    }
  }

  return (
    <main className="flex min-h-full items-center justify-center p-6">
      <div className="border-surface-700 bg-surface-800 flex w-full max-w-sm flex-col gap-4 rounded-xl border p-6">
        <div className="flex items-center gap-2">
          <Logo size={26} />
          <h1 className="text-lg font-bold tracking-tight">Tickr</h1>
        </div>
        <p className="text-surface-300 text-sm">Sign in with your passkey to see your tasks.</p>
        {error && (
          <p role="alert" className="text-sm text-red-400">
            {error}
          </p>
        )}
        <button
          onClick={handleSignIn}
          disabled={isPending}
          autoFocus
          className="bg-primary-600 text-surface-900 hover:bg-primary-500 rounded-lg px-3 py-2 text-sm font-medium transition-colors disabled:opacity-50"
        >
          {isPending ? 'Waiting for your passkey…' : 'Sign in'}
        </button>
      </div>
    </main>
  )
}
