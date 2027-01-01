import Logo from '@/components/Logo'

const INPUT_CLASS =
  'border-surface-600 bg-surface-900 text-surface-100 focus:border-accent-500 rounded-lg border px-3 py-2 text-sm focus:outline-none'

// A plain form: proxy.ts handles the POST, as a Server Action can't be let through unauthenticated
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>
}) {
  const failed = (await searchParams).error === '1'
  return (
    <main className="flex min-h-full items-center justify-center p-6">
      <form
        method="post"
        action="/login"
        className="border-surface-700 bg-surface-800 flex w-full max-w-sm flex-col gap-4 rounded-xl border p-6"
      >
        <div className="flex items-center gap-2">
          <Logo size={26} />
          <h1 className="text-lg font-bold tracking-tight">Tickr</h1>
        </div>
        <label className="text-surface-300 flex flex-col gap-1.5 text-sm">
          Password
          <input
            type="password"
            name="password"
            required
            autoFocus
            autoComplete="current-password"
            className={INPUT_CLASS}
          />
        </label>
        <label className="text-surface-300 flex flex-col gap-1.5 text-sm">
          6-digit code from your authenticator app
          <input
            name="code"
            required
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\s*\d{3}\s?\d{3}\s*"
            title="6 digits"
            className={`${INPUT_CLASS} tracking-widest`}
          />
        </label>
        {failed && (
          <p role="alert" className="text-sm text-red-400">
            Wrong password or code. Codes change every 30 seconds, so try the latest one.
          </p>
        )}
        <button
          type="submit"
          className="bg-primary-600 text-surface-900 hover:bg-primary-500 rounded-lg px-3 py-2 text-sm font-medium transition-colors"
        >
          Sign in
        </button>
      </form>
    </main>
  )
}
