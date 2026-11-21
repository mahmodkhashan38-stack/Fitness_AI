import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { changePassword, endSession, fetchSessions, logoutEverywhere, parseSession, toPasswordChangeError, toSessionError } from '@/services/api/account-security'
import { ApiError } from '@/services/api/errors'
import { addWeightEntry, deleteWeightEntry, fetchWeightHistory, parseWeightEntry, toWeightEntryFormError, updateWeightEntry } from '@/services/api/weight-entries'
import { TEST_PROFILE } from '@/test/fitness-profile'

const json = (body: unknown, status = 200) => Response.json(body, { status })
const httpError = (status: number, body: unknown) => new ApiError({ kind: 'http', status, body, message: 'x' })
const ENTRY = { id: '64b7f0c2a1b2c3d4e5f60718', date: '2026-11-03', weightKg: 72.5, createdAt: '2026-11-03T08:00:00.000Z', updatedAt: '2026-11-03T08:00:00.000Z' }
const SESSION = { id: '64b7f0c2a1b2c3d4e5f60719', device: 'Chrome on Windows', createdAt: '2026-11-01T08:00:00.000Z', lastActiveAt: null, current: true }

let fetchMock: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.stubEnv('VITE_API_BASE_URL', '/api')
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const request = (index = 0) => {
  const [url, init] = fetchMock.mock.calls[index]! as [string, RequestInit]
  return { url, method: init.method, body: init.body ? (JSON.parse(init.body as string) as unknown) : undefined }
}

describe('weight entries API (FIT-16)', () => {
  it('uses the own-user paths and sends only date and weight', async () => {
    fetchMock.mockResolvedValueOnce(json({ entries: [ENTRY], total: 1 }))
    expect(await fetchWeightHistory()).toEqual({ entries: [ENTRY], total: 1 })
    expect(request()).toMatchObject({ url: '/api/users/me/weight-entries', method: 'GET' })

    fetchMock.mockResolvedValueOnce(json({ entry: ENTRY, profile: TEST_PROFILE }, 201))
    expect(await addWeightEntry({ date: ENTRY.date, weightKg: 72.5 })).toEqual({ entry: ENTRY, profile: TEST_PROFILE })
    expect(request(1)).toEqual({ url: '/api/users/me/weight-entries', method: 'POST', body: { date: ENTRY.date, weightKg: 72.5 } })

    fetchMock.mockResolvedValueOnce(json({ entry: ENTRY, profile: TEST_PROFILE }))
    await updateWeightEntry(ENTRY.id, { weightKg: 72.5 })
    expect(request(2)).toEqual({ url: `/api/users/me/weight-entries/${ENTRY.id}`, method: 'PATCH', body: { weightKg: 72.5 } })

    fetchMock.mockResolvedValueOnce(json({ profile: TEST_PROFILE }))
    expect(await deleteWeightEntry(ENTRY.id)).toEqual(TEST_PROFILE)
    expect(request(3)).toMatchObject({ url: `/api/users/me/weight-entries/${ENTRY.id}`, method: 'DELETE', body: undefined })
  })

  it('encodes ids in the path', async () => {
    fetchMock.mockResolvedValueOnce(json({ profile: TEST_PROFILE }))
    await deleteWeightEntry('a/../b')
    expect(request().url).toBe('/api/users/me/weight-entries/a%2F..%2Fb')
  })

  it.each([{ ...ENTRY, date: '3 Nov' }, { ...ENTRY, weightKg: '72' }, { ...ENTRY, id: 1 }, null])('rejects an unexpected entry %j', (value) => {
    expect(() => parseWeightEntry(value)).toThrow(TypeError)
  })

  it('maps errors to the form', () => {
    expect(toWeightEntryFormError(httpError(409, { error: { code: 'WEIGHT_ENTRY_EXISTS', message: 'x' } }))).toEqual({
      message: null,
      fields: { date: 'You already have an entry for this day. Edit that entry instead.' },
    })
    expect(toWeightEntryFormError(httpError(404, { error: { code: 'WEIGHT_ENTRY_NOT_FOUND', message: 'x' } }))?.message).toMatch(/no longer exists/)
    expect(
      toWeightEntryFormError(httpError(400, { error: { code: 'VALIDATION_FAILED', message: 'x', fields: { weightKg: 'Weight must be between 30 and 300 kg.', userId: 'x' } } })),
    ).toEqual({ message: null, fields: { weightKg: 'Weight must be between 30 and 300 kg.' } })
  })
})

describe('account security API (FIT-16)', () => {
  it('lists sessions, ends one, logs out everywhere and changes the password', async () => {
    fetchMock.mockResolvedValueOnce(json({ sessions: [SESSION] }))
    expect(await fetchSessions()).toEqual([SESSION])
    expect(request()).toMatchObject({ url: '/api/auth/sessions', method: 'GET' })

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await endSession(SESSION.id)
    expect(request(1)).toMatchObject({ url: `/api/auth/sessions/${SESSION.id}`, method: 'DELETE' })

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await logoutEverywhere()
    expect(request(2)).toMatchObject({ url: '/api/auth/logout-all', method: 'POST' })

    fetchMock.mockResolvedValueOnce(json({ endedSessions: 2 }))
    expect(await changePassword({ currentPassword: 'old one', newPassword: 'a new passphrase' })).toEqual({ endedSessions: 2 })
    expect(request(3)).toEqual({ url: '/api/auth/password', method: 'POST', body: { currentPassword: 'old one', newPassword: 'a new passphrase' } })
  })

  it.each([{ ...SESSION, current: 'yes' }, { ...SESSION, device: 3 }, { ...SESSION, lastActiveAt: undefined }])('rejects an unexpected session %j', (value) => {
    expect(() => parseSession(value)).toThrow(TypeError)
  })

  it('maps errors without leaking server text', () => {
    expect(
      toPasswordChangeError(httpError(400, { error: { code: 'VALIDATION_FAILED', message: 'x', fields: { currentPassword: 'Your current password is incorrect.' } } })),
    ).toEqual({ message: null, fields: { currentPassword: 'Your current password is incorrect.' } })
    expect(toPasswordChangeError(new ApiError({ kind: 'http', status: 429, body: { error: { code: 'RATE_LIMITED', message: 'x' } }, retryAfterSeconds: 600, message: 'x' }))?.message).toMatch(
      /Too many attempts.*10 minutes/,
    )
    expect(toSessionError(httpError(404, { error: { code: 'SESSION_NOT_FOUND', message: 'x' } }))).toBe('That session had already ended.')
  })
})
