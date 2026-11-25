import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/services/api/errors'
import { isUpstreamUnavailable, parseWakeUrl, resetWakeThrottle, WAKE_PING_MIN_INTERVAL_MS, wakeApiHost } from '@/services/api/wake'

const URL_OK = 'https://fitness-ai-api.onrender.com/api/health'

afterEach(() => resetWakeThrottle())

describe('parseWakeUrl', () => {
  it('accepts only the https health check of a host', () => {
    expect(parseWakeUrl(URL_OK)).toBe(URL_OK)
    expect(parseWakeUrl(`  ${URL_OK}  `)).toBe(URL_OK)
  })

  it.each([
    undefined,
    '',
    'not a url',
    'http://fitness-ai-api.onrender.com/api/health',
    'https://fitness-ai-api.onrender.com/api/auth/me',
    'https://fitness-ai-api.onrender.com/api/health?x=1',
    'https://fitness-ai-api.onrender.com/api/health#x',
    'https://user:pass@fitness-ai-api.onrender.com/api/health',
    'javascript:alert(1)',
  ])('rejects %j', (value) => {
    expect(parseWakeUrl(value)).toBeNull()
  })
})

describe('wakeApiHost', () => {
  it('sends one inert request: no-cors, no credentials, no referrer, response unread', () => {
    const fetch = vi.fn(async () => new Response(null))
    expect(wakeApiHost({ url: URL_OK, fetch, now: 0 })).toBe(true)
    expect(fetch).toHaveBeenCalledWith(URL_OK, { mode: 'no-cors', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' })
  })

  it(`sends at most one request per ${WAKE_PING_MIN_INTERVAL_MS / 1000} seconds`, () => {
    const fetch = vi.fn(async () => new Response(null))
    expect(wakeApiHost({ url: URL_OK, fetch, now: 1_000 })).toBe(true)
    expect(wakeApiHost({ url: URL_OK, fetch, now: 1_000 + WAKE_PING_MIN_INTERVAL_MS - 1 })).toBe(false)
    expect(wakeApiHost({ url: URL_OK, fetch, now: 1_000 + WAKE_PING_MIN_INTERVAL_MS })).toBe(true)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('does nothing without a configured URL', () => {
    const fetch = vi.fn()
    expect(wakeApiHost({ url: null, fetch })).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('never throws, even when the request fails or fetch itself throws', async () => {
    expect(wakeApiHost({ url: URL_OK, fetch: vi.fn(async () => Promise.reject(new TypeError('Load failed'))), now: 0 })).toBe(true)
    resetWakeThrottle()
    const throwing = vi.fn(() => {
      throw new TypeError('blocked by CSP')
    })
    expect(() => wakeApiHost({ url: URL_OK, fetch: throwing, now: 0 })).not.toThrow()
    await Promise.resolve()
  })
})

describe('isUpstreamUnavailable', () => {
  const http = (status: number, body: unknown) => new ApiError({ kind: 'http', status, body, message: 'x' })

  it('recognises only the Worker\'s UPSTREAM_UNAVAILABLE (502/503)', () => {
    expect(isUpstreamUnavailable(http(503, { error: { code: 'UPSTREAM_UNAVAILABLE' } }))).toBe(true)
    expect(isUpstreamUnavailable(http(502, { error: { code: 'UPSTREAM_UNAVAILABLE' } }))).toBe(true)
    expect(isUpstreamUnavailable(http(503, { error: { code: 'SERVICE_UNAVAILABLE' } }))).toBe(false)
    expect(isUpstreamUnavailable(http(429, { error: { code: 'UPSTREAM_UNAVAILABLE' } }))).toBe(false)
    expect(isUpstreamUnavailable(http(503, '<html>'))).toBe(false)
    expect(isUpstreamUnavailable(http(503, { error: null }))).toBe(false)
    expect(isUpstreamUnavailable(new ApiError({ kind: 'network', message: 'x' }))).toBe(false)
    expect(isUpstreamUnavailable(new Error('x'))).toBe(false)
  })
})
