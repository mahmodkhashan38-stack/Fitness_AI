import { act, render, screen } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AuthProvider from '@/app/providers/AuthProvider'
import { RETRY_DELAYS_MS, SLOW_THRESHOLD_MS } from '@/constants/auth'
import { useAuth, type AuthContextValue } from '@/hooks/useAuth'
import { resetWakeThrottle } from '@/services/api/wake'
import { TEST_PROFILE_INPUT } from '@/test/fitness-profile'

const user = { id: 'u1', email: 'alex@example.com', name: 'Alex', createdAt: '2026-11-20T10:00:00.000Z', onboardingCompleted: true }
const ok = () => Response.json({ user })
const unauthenticated = () => Response.json({ error: { code: 'UNAUTHENTICATED' } }, { status: 401 })
const unavailable = () => Response.json({ error: { code: 'SERVICE_UNAVAILABLE' } }, { status: 503 })

/** Latest context value, captured after each render (not during it). */
const latest: { current?: AuthContextValue } = {}
function Probe() {
  const value = useAuth()
  useEffect(() => {
    latest.current = value
  })
  return <p data-testid="status">{`${value.status}:${value.user?.email ?? '-'}:${value.slow ? 'slow' : 'fast'}`}</p>
}
const auth = new Proxy({} as AuthContextValue, { get: (_target, key: keyof AuthContextValue) => latest.current![key] })
const status = () => screen.getByTestId('status').textContent
const renderProvider = () =>
  render(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  )

let fetchMock: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.stubEnv('VITE_API_BASE_URL', '/api')
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const settle = () => act(async () => {})

describe('AuthProvider', () => {
  it('starts in loading and resolves to the signed-in user (session restored after a page reload)', async () => {
    fetchMock.mockImplementation(async () => ok())
    renderProvider()
    expect(status()).toBe('loading:-:fast')
    await settle()
    expect(status()).toBe('authenticated:alex@example.com:fast')
  })

  it('is unauthenticated when the server has no session for this browser', async () => {
    fetchMock.mockImplementation(async () => unauthenticated())
    renderProvider()
    await settle()
    expect(status()).toBe('unauthenticated:-:fast')
  })

  it('a fresh mount (page refresh) asks the server again instead of trusting local state', async () => {
    fetchMock.mockImplementation(async () => ok())
    const first = renderProvider()
    await settle()
    first.unmount()
    fetchMock.mockImplementation(async () => unauthenticated()) // e.g. logged out on another device
    renderProvider()
    await settle()
    expect(status()).toBe('unauthenticated:-:fast')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('treats server outages as unavailable (not logged out) and retries with back-off', async () => {
    vi.useFakeTimers()
    fetchMock.mockResolvedValueOnce(unavailable()).mockRejectedValueOnce(new TypeError('Failed to fetch')).mockImplementation(async () => ok())
    renderProvider()
    await settle()
    expect(status()).toBe('unavailable:-:fast')

    await act(async () => vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]))
    expect(status()).toBe('unavailable:-:fast')
    await act(async () => vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[1]))
    expect(status()).toBe('authenticated:alex@example.com:fast')
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('reconnects immediately when the browser comes back online (installed PWA opened offline)', async () => {
    vi.useFakeTimers()
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockImplementation(async () => ok())
    renderProvider()
    await settle()
    expect(status()).toBe('unavailable:-:fast')
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(status()).toBe('authenticated:alex@example.com:fast')
  })

  it('shows the cold-start hint while a check is slow', async () => {
    vi.useFakeTimers()
    let resolve: (response: Response) => void = () => {}
    fetchMock.mockReturnValue(new Promise<Response>((r) => (resolve = r)))
    renderProvider()
    await act(async () => vi.advanceTimersByTimeAsync(SLOW_THRESHOLD_MS))
    expect(status()).toBe('loading:-:slow')
    await act(async () => resolve(ok()))
    expect(status()).toBe('authenticated:alex@example.com:fast')
  })

  it('fails closed on a malformed response', async () => {
    fetchMock.mockImplementation(async () => Response.json({ user: { id: 1 } }))
    renderProvider()
    await settle()
    expect(status()).toBe('unauthenticated:-:fast')
  })

  it('login, register and logout update the state', async () => {
    fetchMock.mockResolvedValueOnce(unauthenticated())
    renderProvider()
    await settle()

    fetchMock.mockResolvedValueOnce(ok())
    await act(async () => void (await auth.login({ email: 'alex@example.com', password: 'pw pw pw pw pw' })))
    expect(status()).toBe('authenticated:alex@example.com:fast')

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await act(async () => auth.logout())
    expect(status()).toBe('unauthenticated:-:fast')

    fetchMock.mockResolvedValueOnce(Response.json({ user }, { status: 201 }))
    await act(async () => void (await auth.register({ email: 'alex@example.com', password: 'pw pw pw pw pw', name: 'Alex', profile: TEST_PROFILE_INPUT })))
    expect(status()).toBe('authenticated:alex@example.com:fast')
  })

  it('keeps the user signed in when logout fails (the server session still exists)', async () => {
    fetchMock.mockResolvedValueOnce(ok())
    renderProvider()
    await settle()
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await act(async () => {
      await expect(auth.logout()).rejects.toMatchObject({ kind: 'network' })
    })
    expect(status()).toBe('authenticated:alex@example.com:fast')
  })

  it('never writes tokens or user data to web storage', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    fetchMock.mockImplementation(async () => ok())
    renderProvider()
    await settle()
    await act(async () => void (await auth.login({ email: 'alex@example.com', password: 'pw pw pw pw pw' })))
    // Only the FIT-51 record of who the server confirmed (an account id and two times): no token, no
    // email, name or profile data.
    expect(new Set(setItem.mock.calls.map(([key]) => key))).toEqual(new Set(['fitness-ai:verified-session:v1']))
    for (const [, value] of setItem.mock.calls) {
      expect(Object.keys(JSON.parse(value) as object).sort()).toEqual(['expiresAt', 'userId', 'verifiedAt'])
      expect(value).not.toMatch(/alex|token|pw pw/i)
    }
    expect(document.cookie).toBe('') // the session cookie is HttpOnly: never visible to scripts
  })

  it('completeOnboarding saves the profile and marks onboarding complete without a reload', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ user: { ...user, onboardingCompleted: false } }))
    renderProvider()
    await settle()
    expect(latest.current!.user!.onboardingCompleted).toBe(false)

    fetchMock.mockResolvedValueOnce(Response.json({ profile: { ...TEST_PROFILE_INPUT, age: 29, onboardingCompleted: true, onboardingCompletedAt: 'x', updatedAt: 'x' } }, { status: 201 }))
    await act(async () => auth.completeOnboarding(TEST_PROFILE_INPUT))
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit]
    expect([url, init.method, JSON.parse(init.body as string)]).toEqual(['/api/users/me/fitness-profile', 'POST', TEST_PROFILE_INPUT])
    expect(latest.current!.user!.onboardingCompleted).toBe(true)
    expect(status()).toBe('authenticated:alex@example.com:fast')
  })

  it('completeOnboarding treats "already completed" (another tab) as done', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ user: { ...user, onboardingCompleted: false } }))
    renderProvider()
    await settle()
    fetchMock.mockResolvedValueOnce(Response.json({ error: { code: 'ONBOARDING_ALREADY_COMPLETED' } }, { status: 409 }))
    await act(async () => auth.completeOnboarding(TEST_PROFILE_INPUT))
    expect(latest.current!.user!.onboardingCompleted).toBe(true)
  })

  it('completeOnboarding rethrows other failures and leaves onboarding pending', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ user: { ...user, onboardingCompleted: false } }))
    renderProvider()
    await settle()
    fetchMock.mockResolvedValueOnce(Response.json({ error: { code: 'VALIDATION_FAILED', fields: { birthYear: 'x' } } }, { status: 400 }))
    await act(async () => {
      await expect(auth.completeOnboarding(TEST_PROFILE_INPUT)).rejects.toMatchObject({ kind: 'http', status: 400 })
    })
    expect(latest.current!.user!.onboardingCompleted).toBe(false)
  })

  it('updateName replaces the signed-in user, so every view shows the new name', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ user }))
    renderProvider()
    await settle()
    fetchMock.mockResolvedValueOnce(Response.json({ user: { ...user, name: 'Alex Rivera' } }))
    await act(async () => {
      await auth.updateName('Alex Rivera')
    })
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit]
    expect([url, init.method]).toEqual(['/api/users/me', 'PATCH'])
    expect(latest.current!.user!.name).toBe('Alex Rivera')
  })

  it('updateName failures are thrown and leave the user unchanged', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ user }))
    renderProvider()
    await settle()
    fetchMock.mockResolvedValueOnce(Response.json({ error: { code: 'VALIDATION_FAILED', fields: { name: 'x' } } }, { status: 400 }))
    await act(async () => {
      await expect(auth.updateName('')).rejects.toMatchObject({ kind: 'http', status: 400 })
    })
    expect(latest.current!.user!.name).toBe('Alex')
  })

  it('showUpdatedUser shows a user the API returned (e.g. a new photo) only for the same account', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ user }))
    renderProvider()
    await settle()
    const avatarUrl = '/api/users/me/images/avatar?v=0123456789abcdef01234567'
    await act(async () => auth.showUpdatedUser({ ...user, avatarUrl, coverUrl: null }))
    expect(latest.current!.user!.avatarUrl).toBe(avatarUrl)
    await act(async () => auth.showUpdatedUser({ ...user, id: 'someone-else', avatarUrl: null, coverUrl: null }))
    expect(latest.current!.user!.avatarUrl).toBe(avatarUrl)
  })

  it('deleteAccount signs out and marks the account as deleted; a failure changes nothing', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ user }))
    renderProvider()
    await settle()
    fetchMock.mockResolvedValueOnce(Response.json({ error: { code: 'VALIDATION_FAILED', fields: { password: 'x' } } }, { status: 400 }))
    await act(async () => {
      await expect(auth.deleteAccount('wrong')).rejects.toMatchObject({ status: 400 })
    })
    expect(status()).toBe('authenticated:alex@example.com:fast')
    expect(latest.current!.accountDeleted).toBe(false)

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await act(async () => {
      await auth.deleteAccount('right')
    })
    const [url, init] = fetchMock.mock.calls[2] as [string, RequestInit]
    expect([url, init.method, init.body]).toEqual(['/api/users/me', 'DELETE', JSON.stringify({ password: 'right' })])
    expect(status()).toBe('unauthenticated:-:fast')
    expect(latest.current!.accountDeleted).toBe(true)
  })

  describe('the workout kept on this device and the confirmed session (FIT-51)', () => {
    const copy = (userId: string) =>
      JSON.stringify({
        version: 1,
        userId,
        session: { id: `w-${userId}`, routineId: null, routineName: 'Push', status: 'active', revision: 1, startedAt: '2026-12-24T10:00:00.000Z', timeZone: 'UTC', localStartDate: '2026-12-24', exercises: [], createdAt: '2026-12-24T10:00:00.000Z', updatedAt: '2026-12-24T10:00:00.000Z' },
        dirty: true,
        changeId: 1,
        context: [],
        clockOffsetMs: 0,
      })
    const LEASE = 'fitness-ai:verified-session:v1'
    const key = (userId: string) => `fitness-ai:workout:v1:${userId}`
    afterEach(() => localStorage.clear())

    it('records who the server confirmed and when the session ends', async () => {
      fetchMock.mockResolvedValueOnce(Response.json({ user, session: { expiresAt: '2027-01-07T10:00:00.000Z' } }))
      renderProvider()
      await settle()
      expect(JSON.parse(localStorage.getItem(LEASE)!)).toMatchObject({ userId: 'u1', expiresAt: Date.parse('2027-01-07T10:00:00.000Z') })
    })

    it('an expired session (401): the confirmation ends, the unsent workout stays for its user', async () => {
      localStorage.setItem(key('u1'), copy('u1'))
      localStorage.setItem(LEASE, JSON.stringify({ userId: 'u1', verifiedAt: Date.now(), expiresAt: null }))
      fetchMock.mockResolvedValueOnce(unauthenticated())
      renderProvider()
      await settle()
      expect(status()).toBe('unauthenticated:-:fast')
      expect(localStorage.getItem(LEASE)).toBeNull()
      expect(localStorage.getItem(key('u1'))).toBe(copy('u1'))
    })

    it('signing out or deleting the account removes only that user’s copy; another account’s stays', async () => {
      localStorage.setItem(key('u1'), copy('u1'))
      localStorage.setItem(key('other'), copy('other'))
      fetchMock.mockResolvedValueOnce(ok())
      renderProvider()
      await settle()
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
      await act(async () => auth.logout())
      expect(localStorage.getItem(key('u1'))).toBeNull()
      expect(localStorage.getItem(key('other'))).toBe(copy('other'))
      expect(localStorage.getItem(LEASE)).toBeNull()

      localStorage.setItem(key('u1'), copy('u1'))
      fetchMock.mockResolvedValueOnce(ok())
      await act(async () => void (await auth.login({ email: 'alex@example.com', password: 'pw pw pw pw pw' })))
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
      await act(async () => auth.deleteAccount('right'))
      expect(localStorage.getItem(key('u1'))).toBeNull()
      expect(localStorage.getItem(key('other'))).toBe(copy('other'))
    })

    it('another tab signs in as someone else or signs out: this tab checks the session again at once', async () => {
      fetchMock.mockResolvedValue(ok())
      renderProvider()
      await settle()
      const before = fetchMock.mock.calls.length
      // The same user confirmed again elsewhere: nothing to do.
      localStorage.setItem(LEASE, JSON.stringify({ userId: 'u1', verifiedAt: Date.now(), expiresAt: null }))
      await act(async () => void window.dispatchEvent(new StorageEvent('storage', { key: LEASE })))
      expect(fetchMock.mock.calls.length).toBe(before)
      localStorage.setItem(LEASE, JSON.stringify({ userId: 'someone-else', verifiedAt: Date.now(), expiresAt: null }))
      fetchMock.mockResolvedValueOnce(Response.json({ user: { ...user, id: 'someone-else', email: 'sam@example.com' } }))
      await act(async () => void window.dispatchEvent(new StorageEvent('storage', { key: LEASE })))
      await settle()
      expect(status()).toBe('authenticated:sam@example.com:fast')
    })
  })

  describe('rate limited or upstream unavailable (FIT-11 hotfix)', () => {
    const rateLimited = (retryAfter?: string, body: unknown = { error: { code: 'RATE_LIMITED', message: 'x' } }) =>
      typeof body === 'string'
        ? new Response(body, { status: 429, headers: { 'Content-Type': 'text/html', ...(retryAfter ? { 'Retry-After': retryAfter } : {}) } })
        : Response.json(body, { status: 429, headers: retryAfter ? { 'Retry-After': retryAfter } : {} })
    const upstreamUnavailable = () =>
      Response.json({ error: { code: 'UPSTREAM_UNAVAILABLE', message: 'x' } }, { status: 503, headers: { 'Retry-After': '30' } })

    it('a 429 on the session check is neither signed in nor signed out, and exposes no user', async () => {
      fetchMock.mockResolvedValueOnce(rateLimited('60'))
      renderProvider()
      await settle()
      expect(status()).toBe('unavailable:-:fast')
      expect(latest.current!.user).toBeNull()
      expect(latest.current!.unavailable).toEqual({ reason: 'rate-limited', notBefore: expect.any(Number), nextCheckAt: expect.any(Number), since: expect.any(Number) })
    })

    it('an HTML 429 (edge challenge passed through by an older Worker) is also only "unavailable"', async () => {
      fetchMock.mockResolvedValueOnce(rateLimited(undefined, '<!DOCTYPE html><title>Just a moment...</title>'))
      renderProvider()
      await settle()
      expect(status()).toBe('unavailable:-:fast')
      expect(latest.current!.unavailable).toMatchObject({ reason: 'rate-limited', notBefore: null })
    })

    it('a signed-in user is not logged out by a 429 or 503 re-check, but the session is no longer exposed until verified', async () => {
      vi.useFakeTimers()
      fetchMock.mockResolvedValueOnce(ok())
      renderProvider()
      await settle()
      expect(status()).toBe('authenticated:alex@example.com:fast')

      fetchMock.mockResolvedValueOnce(upstreamUnavailable())
      await act(async () => auth.refresh())
      await settle()
      expect(status()).toBe('unavailable:-:fast')
      expect(latest.current!.user).toBeNull()
      expect(latest.current!.unavailable).toMatchObject({ reason: 'starting', notBefore: expect.any(Number) })
      // No logout request was made; the session cookie is untouched.
      expect(fetchMock.mock.calls.every(([, init]) => (init as RequestInit | undefined)?.method !== 'POST')).toBe(true)

      fetchMock.mockResolvedValueOnce(ok())
      await act(async () => vi.advanceTimersByTimeAsync(30_000))
      expect(status()).toBe('authenticated:alex@example.com:fast')
    })

    it('never re-checks before Retry-After, and not because the app regains focus or goes online', async () => {
      vi.useFakeTimers()
      fetchMock.mockResolvedValueOnce(rateLimited('60')).mockImplementation(async () => ok())
      renderProvider()
      await settle()
      expect(fetchMock).toHaveBeenCalledTimes(1)

      await act(async () => {
        window.dispatchEvent(new Event('online'))
        window.dispatchEvent(new Event('focus'))
        window.dispatchEvent(new Event('pageshow'))
        document.dispatchEvent(new Event('visibilitychange'))
        await vi.advanceTimersByTimeAsync(59_000)
      })
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(status()).toBe('unavailable:-:fast')

      await act(async () => vi.advanceTimersByTimeAsync(1_000))
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(status()).toBe('authenticated:alex@example.com:fast')
    })

    it('bounds the wait: an enormous Retry-After is capped at five minutes', async () => {
      vi.useFakeTimers()
      fetchMock.mockResolvedValueOnce(rateLimited('86400')).mockImplementation(async () => ok())
      renderProvider()
      await settle()
      await act(async () => vi.advanceTimersByTimeAsync(5 * 60_000 - 1))
      expect(fetchMock).toHaveBeenCalledTimes(1)
      await act(async () => vi.advanceTimersByTimeAsync(1))
      expect(status()).toBe('authenticated:alex@example.com:fast')
    })

    it('backs off exponentially while the limit persists', async () => {
      vi.useFakeTimers()
      fetchMock.mockImplementation(async () => rateLimited())
      renderProvider()
      await settle()
      const callsAfter = async (ms: number) => {
        await act(async () => vi.advanceTimersByTimeAsync(ms))
        return fetchMock.mock.calls.length
      }
      expect(await callsAfter(2_000)).toBe(2)
      expect(await callsAfter(4_000)).toBe(3)
      expect(await callsAfter(7_999)).toBe(3)
      expect(await callsAfter(1)).toBe(4)
    })

    it('still signs out on a definite answer: 401 after an outage', async () => {
      vi.useFakeTimers()
      fetchMock.mockResolvedValueOnce(rateLimited('5')).mockImplementation(async () => unauthenticated())
      renderProvider()
      await settle()
      await act(async () => vi.advanceTimersByTimeAsync(5_000))
      expect(status()).toBe('unauthenticated:-:fast')
      expect(latest.current!.unavailable).toBeNull()
    })

    it('a 429 on login leaves the auth state unchanged (no sign-in, no sign-out)', async () => {
      fetchMock.mockResolvedValueOnce(unauthenticated())
      renderProvider()
      await settle()
      fetchMock.mockResolvedValueOnce(rateLimited('600'))
      await act(async () => {
        await expect(auth.login({ email: 'alex@example.com', password: 'pw pw pw pw pw' })).rejects.toMatchObject({
          status: 429,
          retryAfterSeconds: 600,
        })
      })
      expect(status()).toBe('unauthenticated:-:fast')
    })
  })

  describe('recovery: cold starts, outages and network changes (iOS PWA)', () => {
    /** What the Worker answers while Render serves its "waking up" page instead of the API. */
    const waking = () =>
      Response.json({ error: { code: 'UPSTREAM_UNAVAILABLE', message: 'x' } }, { status: 503, headers: { 'Retry-After': '30' } })
    const offline = () => Promise.reject(new TypeError('Load failed'))
    /** A request that never answers until it is aborted (iOS froze it in the background). */
    const hanging = (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      })
    const setVisibility = (value: 'visible' | 'hidden') => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    afterEach(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    })
    const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms))

    it('cold start: reports "starting" while the server wakes and signs in by itself once it answers', async () => {
      vi.useFakeTimers()
      fetchMock.mockImplementationOnce(async () => waking()).mockImplementationOnce(async () => waking()).mockImplementation(async () => ok())
      renderProvider()
      await settle()
      expect(status()).toBe('unavailable:-:fast')
      expect(latest.current!.unavailable).toMatchObject({ reason: 'starting' })
      expect(latest.current!.user).toBeNull()
      const since = latest.current!.unavailable!.since

      await advance(30_000)
      expect(latest.current!.unavailable).toMatchObject({ reason: 'starting', since }) // the same outage
      await advance(30_000)
      expect(status()).toBe('authenticated:alex@example.com:fast')
      expect(fetchMock).toHaveBeenCalledTimes(3)
    })

    it('Try again works during a cold start without waiting for the Worker\'s Retry-After', async () => {
      vi.useFakeTimers()
      fetchMock.mockImplementationOnce(async () => waking()).mockImplementation(async () => ok())
      renderProvider()
      await settle()
      expect(latest.current!.checking).toBe(false)

      await advance(5_000)
      act(() => auth.retry())
      expect(latest.current!.checking).toBe(true)
      await settle()
      expect(status()).toBe('authenticated:alex@example.com:fast')
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it('Try again never runs two checks at once and keeps a short gap between checks', async () => {
      vi.useFakeTimers()
      fetchMock.mockImplementation(async () => waking())
      renderProvider()
      await settle()
      act(() => {
        auth.retry()
        auth.retry()
        auth.retry()
      })
      expect(fetchMock).toHaveBeenCalledTimes(1) // still within the minimum gap
      await advance(2_000)
      expect(fetchMock).toHaveBeenCalledTimes(2)
      await advance(1_000)
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it('Try again respects the API\'s own rate limit (429 Retry-After)', async () => {
      vi.useFakeTimers()
      fetchMock
        .mockImplementationOnce(async () => Response.json({ error: { code: 'RATE_LIMITED' } }, { status: 429, headers: { 'Retry-After': '60' } }))
        .mockImplementation(async () => ok())
      renderProvider()
      await settle()
      act(() => auth.retry())
      await advance(10_000)
      expect(fetchMock).toHaveBeenCalledTimes(1)
      await advance(50_000)
      expect(status()).toBe('authenticated:alex@example.com:fast')
    })

    it('a temporary outage never grants access and never logs out: a later 401 still signs out', async () => {
      vi.useFakeTimers()
      fetchMock.mockImplementationOnce(async () => ok())
      renderProvider()
      await settle()
      fetchMock.mockImplementationOnce(async () => waking()).mockImplementationOnce(offline).mockImplementation(async () => unauthenticated())
      act(() => auth.refresh())
      await settle()
      expect(latest.current!.user).toBeNull()
      expect(latest.current!.unavailable).toMatchObject({ reason: 'starting' })
      act(() => auth.retry())
      await advance(2_000)
      expect(latest.current!.unavailable).toMatchObject({ reason: 'network' })
      expect(latest.current!.user).toBeNull()
      act(() => auth.retry())
      await advance(2_000)
      expect(status()).toBe('unauthenticated:-:fast')
      expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'POST')).toBe(false)
    })

    it('network recovery: switching networks (online) re-checks at once, even right after a failure', async () => {
      vi.useFakeTimers()
      fetchMock.mockImplementationOnce(offline).mockImplementation(async () => ok())
      renderProvider()
      await settle()
      expect(latest.current!.unavailable).toMatchObject({ reason: 'network', notBefore: null })
      await act(async () => {
        window.dispatchEvent(new Event('online'))
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(status()).toBe('authenticated:alex@example.com:fast')
    })

    it('returning to the foreground (pageshow, focus, visibilitychange) re-checks once, not once per event', async () => {
      vi.useFakeTimers()
      fetchMock.mockImplementation(offline)
      renderProvider()
      await settle()
      await advance(RETRY_DELAYS_MS[0]) // second automatic check
      expect(fetchMock).toHaveBeenCalledTimes(2)
      await advance(3_000)
      await act(async () => {
        window.dispatchEvent(new Event('pageshow'))
        window.dispatchEvent(new Event('focus'))
        setVisibility('visible')
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(fetchMock).toHaveBeenCalledTimes(3)
    })

    it('makes no automatic checks in the background and catches up when the app returns', async () => {
      vi.useFakeTimers()
      fetchMock.mockImplementation(offline)
      renderProvider()
      await settle()
      act(() => setVisibility('hidden'))
      await advance(10 * 60_000)
      expect(fetchMock).toHaveBeenCalledTimes(1)

      fetchMock.mockImplementation(async () => ok())
      await act(async () => {
        setVisibility('visible')
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(status()).toBe('authenticated:alex@example.com:fast')
    })

    it('a check frozen in the background is restarted on resume instead of waiting for its timeout', async () => {
      vi.useFakeTimers()
      fetchMock.mockImplementationOnce(hanging).mockImplementation(async () => ok())
      renderProvider()
      await advance(5_000)
      act(() => setVisibility('visible')) // too early to call it stuck
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(status()).toBe('loading:-:slow')

      await advance(5_000)
      await act(async () => {
        setVisibility('visible')
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect((fetchMock.mock.calls[0]![1] as RequestInit).signal!.aborted).toBe(true)
      expect(status()).toBe('authenticated:alex@example.com:fast')
    })

    it('never stops trying while the app is open: checks continue every 30 seconds at most', async () => {
      vi.useFakeTimers()
      fetchMock.mockImplementation(async () => waking())
      renderProvider()
      await settle()
      for (let i = 0; i < 20; i++) await advance(30_000)
      // 1 initial check, then one per 30 s (the Worker's Retry-After): bounded, but never stuck.
      expect(fetchMock.mock.calls.length).toBe(21)
      expect(status()).toBe('unavailable:-:fast')
    })
  })
})

describe('AuthProvider: waking a sleeping API host', () => {
  const WAKE_URL = 'https://api-host.example/api/health'
  const waking = () =>
    Response.json({ error: { code: 'UPSTREAM_UNAVAILABLE', message: 'x' } }, { status: 503, headers: { 'Retry-After': '10' } })
  const wakeCalls = () => fetchMock.mock.calls.filter(([url]) => url === WAKE_URL)

  beforeEach(() => {
    resetWakeThrottle()
    vi.stubEnv('VITE_API_WAKE_URL', WAKE_URL)
  })

  it('cold start: asks the API host directly to wake up (once per 30 s), never with credentials, and recovers', async () => {
    vi.useFakeTimers()
    let awake = false
    fetchMock.mockImplementation(async (url: string) => {
      if (url === WAKE_URL) {
        awake = true
        return new Response(null)
      }
      return awake ? ok() : waking()
    })
    renderProvider()
    await settle()
    expect(wakeCalls()).toHaveLength(1)
    expect(wakeCalls()[0]![1]).toEqual({ mode: 'no-cors', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' })
    await act(async () => vi.advanceTimersByTimeAsync(10_000))
    expect(status()).toBe('authenticated:alex@example.com:fast')
    expect(wakeCalls()).toHaveLength(1)
  })

  it('does not ping the API host for other failures (offline, 429, API errors)', async () => {
    vi.useFakeTimers()
    fetchMock
      .mockImplementationOnce(async () => Promise.reject(new TypeError('Load failed')))
      .mockImplementationOnce(async () => Response.json({ error: { code: 'RATE_LIMITED' } }, { status: 429, headers: { 'Retry-After': '5' } }))
      .mockImplementationOnce(async () => unavailable())
      .mockImplementation(async () => ok())
    renderProvider()
    await settle()
    for (let i = 0; i < 4; i++) await act(async () => vi.advanceTimersByTimeAsync(10_000))
    expect(status()).toBe('authenticated:alex@example.com:fast')
    expect(wakeCalls()).toHaveLength(0)
  })
})
