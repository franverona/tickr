// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SessionExpiredBanner from '../components/SessionExpiredBanner'

const fetchMock = vi.fn()
const LOGIN_PAGE = { type: 'basic', ok: true }
const REDIRECT = { type: 'opaqueredirect', ok: false }

const returnToTab = () =>
  act(async () => void document.dispatchEvent(new Event('visibilitychange')))

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  fetchMock.mockReset()
})

describe('SessionExpiredBanner', () => {
  it('appears on returning to the tab after the session expired, and clears after login', async () => {
    fetchMock.mockResolvedValue(LOGIN_PAGE)
    render(<SessionExpiredBanner failure={null} />)
    expect(fetchMock).not.toHaveBeenCalled()
    await returnToTab()
    expect(screen.getByRole('alert')).toHaveTextContent('Your session has expired')

    fetchMock.mockResolvedValue(REDIRECT)
    await returnToTab()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('checks after a failure', async () => {
    fetchMock.mockResolvedValue(LOGIN_PAGE)
    const { rerender } = render(<SessionExpiredBanner failure={null} />)
    await act(async () => rerender(<SessionExpiredBanner failure={{}} />))
    expect(screen.getByRole('alert')).toBeInTheDocument()
  })

  it('checks every 5 minutes', async () => {
    vi.useFakeTimers()
    fetchMock.mockResolvedValue(LOGIN_PAGE)
    render(<SessionExpiredBanner failure={null} />)
    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000))
    expect(screen.getByRole('alert')).toBeInTheDocument()
  })

  it.each([
    ['signed in', () => fetchMock.mockResolvedValue(REDIRECT)],
    ['offline', () => fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))],
    ['on a server error', () => fetchMock.mockResolvedValue({ type: 'basic', ok: false })],
  ])('stays hidden %s', async (_name, mock) => {
    mock()
    render(<SessionExpiredBanner failure={{}} />)
    await returnToTab()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
