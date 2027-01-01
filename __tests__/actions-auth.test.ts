import { afterEach, expect, it, vi } from 'vitest'
import * as actions from '../app/actions'
import { getRepository } from '../lib/db'

vi.mock('../lib/db', () => ({ getRepository: vi.fn() }))
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: 'localhost' }),
  cookies: async () => ({ get: () => undefined }),
}))

afterEach(() => {
  vi.unstubAllEnvs()
})

// Every export is a public endpoint, so a new action is covered without adding it here
it.each(Object.entries(actions))('%s needs a session', async (_name, action) => {
  vi.stubEnv('SESSION_SECRET', 's'.repeat(32))
  vi.stubEnv('AUTH_PASSKEYS', '[{"id":"mac","publicKey":"AAAA"}]')
  await expect((action as (...args: unknown[]) => Promise<unknown>)([], [], [])).rejects.toThrow(
    'Unauthorized',
  )
  expect(getRepository).not.toHaveBeenCalled()
})
