import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/services/api/errors'
import {
  createRoutine,
  deleteRoutine,
  duplicateRoutine,
  fetchRoutine,
  fetchRoutines,
  parseRoutine,
  replaceRoutine,
  routineConflict,
  toRoutineFormError,
} from '@/services/api/workout-routines'

const json = (body: unknown, status = 200) => Response.json(body, { status })
const httpError = (status: number, body: unknown) => new ApiError({ kind: 'http', status, body, message: 'x' })

const ROUTINE = {
  id: '665f1c2b9d3e4a0012345678',
  name: 'Push Day',
  exercises: [
    {
      itemId: 'i-1',
      source: 'catalog',
      exerciseId: 'chest.barbell-bench-press',
      name: 'Barbell Bench Press',
      muscleGroup: 'chest',
      equipment: 'barbell',
      loadType: 'external',
      loading: 'bilateral',
      restSeconds: 90,
      notes: 'Pause',
      sets: [{ setId: 's-1', type: 'normal', reps: 8, minReps: 8, maxReps: 8, weightKg: 60 }, { setId: 's-2', type: 'warmup', minReps: 10, maxReps: 12 }],
    },
  ],
  revision: 3,
  createdAt: '2026-11-27T10:00:00.000Z',
  updatedAt: '2026-11-27T11:00:00.000Z',
}
const SUMMARY = { id: ROUTINE.id, name: 'Push Day', exerciseCount: 1, revision: 3, updatedAt: ROUTINE.updatedAt }
const INPUT = {
  name: 'Push Day',
  exercises: [{ itemId: 'i-1', source: 'catalog' as const, exerciseId: 'chest.barbell-bench-press', restSeconds: 90, sets: [{ setId: 's-1', type: 'normal' as const, reps: 8 }] }],
}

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

const call = (index: number) => {
  const [url, init] = fetchMock.mock.calls[index] as [string, RequestInit]
  return { url, method: init.method, body: init.body === undefined ? undefined : JSON.parse(init.body as string) }
}

describe('workout routines API', () => {
  it('lists, reads, creates, replaces (with the revision), duplicates and deletes under /users/me', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ routines: [SUMMARY] }))
      .mockResolvedValueOnce(json(ROUTINE))
      .mockResolvedValueOnce(json(ROUTINE, 201))
      .mockResolvedValueOnce(json({ ...ROUTINE, revision: 4 }))
      .mockResolvedValueOnce(json({ ...ROUTINE, id: 'copy', name: 'Push Day (copy)', revision: 0 }, 201))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))

    expect(await fetchRoutines()).toEqual([SUMMARY])
    expect(await fetchRoutine(ROUTINE.id)).toEqual(ROUTINE)
    expect(await createRoutine(INPUT)).toEqual(ROUTINE)
    expect((await replaceRoutine(ROUTINE.id, 3, INPUT)).revision).toBe(4)
    expect((await duplicateRoutine(ROUTINE.id)).name).toBe('Push Day (copy)')
    expect(await deleteRoutine(ROUTINE.id)).toBeUndefined()

    const base = '/api/users/me/workout-routines'
    expect([0, 1, 2, 3, 4, 5].map(call)).toEqual([
      { url: base, method: 'GET', body: undefined },
      { url: `${base}/${ROUTINE.id}`, method: 'GET', body: undefined },
      { url: base, method: 'POST', body: INPUT },
      { url: `${base}/${ROUTINE.id}`, method: 'PUT', body: { ...INPUT, revision: 3 } },
      { url: `${base}/${ROUTINE.id}/duplicate`, method: 'POST', body: undefined },
      { url: `${base}/${ROUTINE.id}`, method: 'DELETE', body: undefined },
    ])
  })

  it('sends only the fields the API accepts on replace (never metadata or the id)', async () => {
    fetchMock.mockResolvedValueOnce(json(ROUTINE))
    await replaceRoutine(ROUTINE.id, 3, { ...INPUT, id: 'x', userId: 'y' } as typeof INPUT)
    expect(Object.keys(call(0).body).sort()).toEqual(['exercises', 'name', 'revision'])
  })

  it('encodes the id in the path', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await deleteRoutine('a/b?c')
    expect(call(0).url).toBe('/api/users/me/workout-routines/a%2Fb%3Fc')
  })

  it.each([
    null,
    { ...ROUTINE, id: 1 },
    { ...ROUTINE, revision: -1 },
    { ...ROUTINE, revision: '3' },
    { ...ROUTINE, exercises: {} },
    { ...ROUTINE, exercises: [{ ...ROUTINE.exercises[0], source: 'library' }] },
    { ...ROUTINE, exercises: [{ ...ROUTINE.exercises[0], loading: 'alternating' }] },
    { ...ROUTINE, exercises: [{ ...ROUTINE.exercises[0], muscleGroup: 'glutes' }] },
    { ...ROUTINE, exercises: [{ ...ROUTINE.exercises[0], sets: [{ setId: 's', type: 'drop', minReps: 1, maxReps: 1 }] }] },
    { ...ROUTINE, exercises: [{ ...ROUTINE.exercises[0], sets: [{ setId: 's', type: 'normal', minReps: 1, maxReps: 1, weightKg: '60' }] }] },
    { ...ROUTINE, exercises: [{ ...ROUTINE.exercises[0], sets: [{ setId: 's', type: 'normal', reps: '8', minReps: 8, maxReps: 8 }] }] },
    { ...ROUTINE, exercises: [{ ...ROUTINE.exercises[0], sets: [{ setId: 's', type: 'normal', reps: 8.5, minReps: 8, maxReps: 8 }] }] },
    { ...ROUTINE, exercises: [{ ...ROUTINE.exercises[0], sets: [{ setId: 's', type: 'normal', reps: 8 }] }] },
    { ...ROUTINE, lastPerformedAt: 5 },
  ])('rejects an unexpected payload: %j', (payload) => {
    expect(() => parseRoutine(payload)).toThrow(TypeError)
  })

  it('rejects an unexpected list payload', async () => {
    fetchMock.mockResolvedValueOnce(json({ routines: [{ ...SUMMARY, exerciseCount: -1 }] }))
    await expect(fetchRoutines()).rejects.toThrow()
  })
})

describe('conflicts and form errors', () => {
  it('routineConflict returns the current routine only for a revision conflict with a valid routine', () => {
    expect(routineConflict(httpError(409, { error: { code: 'ROUTINE_REVISION_CONFLICT', message: 'x', current: ROUTINE } }))).toEqual(ROUTINE)
    expect(routineConflict(httpError(409, { error: { code: 'ROUTINE_REVISION_CONFLICT', message: 'x', current: { id: 1 } } }))).toBeNull()
    expect(routineConflict(httpError(409, { error: { code: 'ROUTINE_LIMIT', message: 'x', current: ROUTINE } }))).toBeNull()
    expect(routineConflict(new Error('x'))).toBeNull()
  })

  it('keeps every per-field path from a validation error', () => {
    const error = httpError(400, { error: { code: 'VALIDATION_FAILED', message: 'x', fields: { name: 'Enter a name', 'exercises.2.sets.0.maxReps': 'Too low', bad: 5 } } })
    expect(toRoutineFormError(error)).toEqual({ message: null, fields: { name: 'Enter a name', 'exercises.2.sets.0.maxReps': 'Too low' } })
  })

  it.each([
    ['ROUTINE_REVISION_CONFLICT', 409, 'changed somewhere else'],
    ['ROUTINE_EXERCISE_UNAVAILABLE', 409, 'no longer available'],
    ['ROUTINE_LIMIT', 409, 'limit'],
    ['ROUTINE_NOT_FOUND', 404, 'no longer exists'],
  ])('%s', (code, status, text) => {
    expect(toRoutineFormError(httpError(status, { error: { code, message: 'x' } }))?.message).toContain(text)
  })

  it('handles network errors and aborts like the other forms', () => {
    expect(toRoutineFormError(new ApiError({ kind: 'network', message: 'x' }))?.message).toContain('connection')
    expect(toRoutineFormError(new ApiError({ kind: 'aborted', message: 'x' }))).toBeNull()
  })
})
