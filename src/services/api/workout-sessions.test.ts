import { afterEach, describe, expect, it, vi } from 'vitest'
import { autosaveSession, fetchActiveSession, parseSessionResponse, sessionConflict, startSession } from '@/services/api/workout-sessions'
import { ApiError } from '@/services/api/errors'

const session = {
  id: 'w1',
  routineId: 'r1',
  routineName: 'Push Day',
  status: 'active',
  revision: 0,
  startedAt: '2026-11-28T10:00:00.000Z',
  timeZone: 'UTC',
  localStartDate: '2026-11-28',
  exercises: [
    {
      itemId: 'i1',
      source: 'catalog',
      exerciseId: 'chest.barbell-bench-press',
      exerciseKey: 'catalog:chest.barbell-bench-press',
      name: 'Barbell Bench Press',
      loadType: 'external',
      loading: 'bilateral',
      restSeconds: 90,
      sets: [
        { setId: 's1', type: 'normal', planned: { reps: 8, minReps: 8, maxReps: 8, weightKg: 60 }, corrected: false },
        { setId: 's2', type: 'normal', planned: { minReps: 6, maxReps: 10 }, weightKg: 60, reps: 7, startedAt: '2026-11-28T10:01:00.000Z', endedAt: '2026-11-28T10:02:00.000Z', corrected: true },
      ],
    },
  ],
  createdAt: '2026-11-28T10:00:00.000Z',
  updatedAt: '2026-11-28T10:00:00.000Z',
}
const response = { session, context: [{ exerciseKey: 'catalog:chest.barbell-bench-press', previous: null, records: [] }], serverNow: '2026-11-28T10:00:01.000Z' }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

function stubFetch(handler: (method: string, url: string, init: RequestInit) => Response) {
  vi.stubEnv('VITE_API_BASE_URL', '/api')
  const fetch = vi.fn(async (input: string, init: RequestInit = {}) => handler(init.method ?? 'GET', String(input), init))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

describe('workout sessions API client (FIT-39)', () => {
  it('parses sessions with exact and legacy planned targets, and drops unknown fields', () => {
    const parsed = parseSessionResponse({ ...response, extra: 1, session: { ...session, userId: 'x' } })
    expect(parsed.session.exercises[0]!.sets.map((set) => set.planned)).toEqual([{ reps: 8, minReps: 8, maxReps: 8, weightKg: 60 }, { minReps: 6, maxReps: 10 }])
    expect(parsed.session).not.toHaveProperty('userId')
    expect(() => parseSessionResponse({ ...response, session: { ...session, status: 'paused' } })).toThrow()
    expect(() => parseSessionResponse({ ...response, serverNow: 'later' })).toThrow()
  })

  it('reads 204 from /active as "no workout"', async () => {
    stubFetch(() => new Response(null, { status: 204 }))
    expect(await fetchActiveSession()).toBeNull()
  })

  it('sends the start key and autosaves with keepalive only when asked', async () => {
    const fetch = stubFetch((method) => (method === 'POST' ? Response.json(response, { status: 201 }) : Response.json({ revision: 1, updatedAt: session.updatedAt, serverNow: session.updatedAt })))
    await startSession({ routineId: 'r1', startKey: 'k'.repeat(32), clientStartedAt: session.startedAt, timeZone: 'UTC' })
    expect(JSON.parse(fetch.mock.calls[0]![1]!.body as string)).toEqual({ routineId: 'r1', startKey: 'k'.repeat(32), clientStartedAt: session.startedAt, timeZone: 'UTC' })
    await autosaveSession('w1', { revision: 0, exercises: [], restTimer: null }, { keepalive: true })
    expect(fetch.mock.calls[1]![1]!).toMatchObject({ method: 'PUT', keepalive: true })
    await autosaveSession('w1', { revision: 1, exercises: [], restTimer: null })
    expect(fetch.mock.calls[2]![1]!).not.toHaveProperty('keepalive')
  })

  it('reads the server copy from conflicts', () => {
    const error = new ApiError({ kind: 'http', method: 'PUT', path: '/x', status: 409, body: { error: { code: 'SESSION_REVISION_CONFLICT', current: session } }, message: 'x' })
    expect(sessionConflict(error)).toMatchObject({ code: 'SESSION_REVISION_CONFLICT', current: { id: 'w1' } })
    expect(sessionConflict(new ApiError({ kind: 'http', method: 'PUT', path: '/x', status: 409, body: { error: { code: 'ROUTINE_LIMIT' } }, message: 'x' }))).toBeNull()
  })
})
