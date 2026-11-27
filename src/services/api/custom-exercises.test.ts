import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createCustomExercise,
  deleteCustomExercise,
  fetchCustomExercises,
  parseCustomExercise,
  toCustomExerciseFormError,
  updateCustomExercise,
} from '@/services/api/custom-exercises'
import { ApiError } from '@/services/api/errors'

const json = (body: unknown, status = 200) => Response.json(body, { status })
const httpError = (status: number, body: unknown) => new ApiError({ kind: 'http', status, body, message: 'x' })

const FLY = {
  id: '665f1c2b9d3e4a0012345678',
  name: 'Cable Fly',
  muscleGroup: 'chest',
  equipment: 'cable',
  loadType: 'external',
  loading: 'bilateral',
  revision: 2,
  createdAt: '2026-11-27T10:00:00.000Z',
  updatedAt: '2026-11-27T11:00:00.000Z',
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

describe('custom exercises API', () => {
  it('lists, creates, updates (with the revision) and deletes under /users/me (never a user id)', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ exercises: [FLY] }))
      .mockResolvedValueOnce(json(FLY, 201))
      .mockResolvedValueOnce(json({ ...FLY, revision: 3, muscleGroup: undefined }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))

    expect(await fetchCustomExercises()).toEqual([FLY])
    const input = { name: 'Cable Fly', loadType: 'external', loading: 'bilateral' } as const
    expect(await createCustomExercise(input)).toEqual(FLY)
    const updated = await updateCustomExercise(FLY.id, 2, { muscleGroup: null })
    expect(updated).not.toHaveProperty('muscleGroup')
    expect(await deleteCustomExercise(FLY.id)).toBeUndefined()

    expect([0, 1, 2, 3].map(call)).toEqual([
      { url: '/api/users/me/custom-exercises', method: 'GET', body: undefined },
      { url: '/api/users/me/custom-exercises', method: 'POST', body: input },
      { url: `/api/users/me/custom-exercises/${FLY.id}`, method: 'PATCH', body: { muscleGroup: null, revision: 2 } },
      { url: `/api/users/me/custom-exercises/${FLY.id}`, method: 'DELETE', body: undefined },
    ])
  })

  it('encodes the id in the path', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await deleteCustomExercise('a/b?c')
    expect(call(0).url).toBe('/api/users/me/custom-exercises/a%2Fb%3Fc')
  })

  it('keeps optional fields absent instead of undefined', () => {
    const minimal: Record<string, unknown> = { ...FLY }
    delete minimal.muscleGroup
    delete minimal.equipment
    expect(Object.keys(parseCustomExercise(minimal))).not.toContain('muscleGroup')
    expect(Object.keys(parseCustomExercise(minimal))).not.toContain('equipment')
  })

  it.each([
    null,
    [],
    { ...FLY, id: 1 },
    { ...FLY, name: undefined },
    { ...FLY, muscleGroup: 'glutes' },
    { ...FLY, equipment: null },
    { ...FLY, loadType: 'heavy' },
    { ...FLY, loading: 'alternating' },
    { ...FLY, revision: -1 },
    { ...FLY, revision: 1.5 },
    { ...FLY, revision: '2' },
    { ...FLY, createdAt: 0 },
  ])('rejects an unexpected payload: %j', (payload) => {
    expect(() => parseCustomExercise(payload)).toThrow(TypeError)
  })

  it('rejects an unexpected list payload', async () => {
    fetchMock.mockResolvedValueOnce(json({ items: [FLY] }))
    await expect(fetchCustomExercises()).rejects.toThrow()
  })
})

describe('form errors', () => {
  it.each([
    ['CUSTOM_EXERCISE_EXISTS', 409, { message: null, fields: { name: expect.any(String) } }],
    ['CUSTOM_EXERCISE_LIMIT', 409, { message: expect.stringContaining('limit'), fields: {} }],
    ['CUSTOM_EXERCISE_CONFLICT', 409, { message: expect.stringContaining('Reload'), fields: {} }],
    ['CUSTOM_EXERCISE_NOT_FOUND', 404, { message: expect.stringContaining('no longer exists'), fields: {} }],
  ])('%s', (code, status, expected) => {
    expect(toCustomExerciseFormError(httpError(status, { error: { code, message: 'x' } }))).toEqual(expected)
  })

  it('maps per-field validation messages and ignores unknown fields', () => {
    const error = httpError(400, { error: { code: 'VALIDATION_FAILED', message: 'x', fields: { loading: 'Paired loading needs …', revision: 'Reload' } } })
    expect(toCustomExerciseFormError(error)).toEqual({ message: null, fields: { loading: 'Paired loading needs …' } })
  })

  it('handles network errors and aborts like the other forms', () => {
    expect(toCustomExerciseFormError(new ApiError({ kind: 'network', message: 'x' }))?.message).toContain('connection')
    expect(toCustomExerciseFormError(new ApiError({ kind: 'aborted', message: 'x' }))).toBeNull()
  })
})
