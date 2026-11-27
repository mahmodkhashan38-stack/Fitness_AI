import mongoose, { Types } from 'mongoose'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { CustomExerciseModel } from '../src/models/custom-exercise.js'
import { UserModel } from '../src/models/user.js'
import { GuardedWriteError } from '../src/models/workout-write-guard.js'
import { WorkoutRoutineModel } from '../src/models/workout-routine.js'
import { WorkoutSessionModel } from '../src/models/workout-session.js'
import { createCustomExercise, updateCustomExercise } from '../src/services/custom-exercise-service.js'
import { customExerciseIdentity } from '../src/workouts/exercise-snapshot.js'
import { parseCustomExercise, parseCustomExerciseUpdate, readCustomExerciseId } from '../src/workouts/custom-exercise-validation.js'
import { exerciseKey, recordKey, WORKOUT_LIMITS } from '../src/workouts/rules.js'
import { createClient, validProfile, validRegistration, type TestClient } from './support/client.js'
import { startTestDatabase } from './support/mongo.js'
import { doneSet, routineData, routineExercise, sessionData, sessionExercise } from './support/workouts.js'
import { startTestApp, type RunningServer } from './helpers.js'

const generous = { windowMs: 60_000, limit: 10_000 }
const PATH = '/api/users/me/custom-exercises'
const PASSWORD = 'correct horse battery staple'

let db: Awaited<ReturnType<typeof startTestDatabase>>
let running: RunningServer

beforeAll(async () => {
  db = await startTestDatabase()
  running = await startTestApp({
    authRateLimits: { register: generous, loginPerIp: generous, loginPerEmail: generous },
    rateLimit: generous,
  })
})
afterAll(async () => {
  await running.close()
  await db.stop()
})
afterEach(async () => {
  vi.restoreAllMocks()
  await db.clear()
})

interface Exercise {
  id: string
  name: string
  muscleGroup?: string
  equipment?: string
  loadType: string
  loading: string
  revision: number
  createdAt: string
  updatedAt: string
}
type ErrorBody = { error: { code: string; message: string; fields?: Record<string, string> } }

const cableFly = { name: 'Cable Fly', muscleGroup: 'chest', equipment: 'cable', loadType: 'external', loading: 'bilateral' }

async function registered(email = 'alex@example.com'): Promise<TestClient> {
  const client = createClient(running.url)
  expect((await client.post('/api/auth/register', validRegistration({ email, profile: validProfile() }))).status).toBe(201)
  return client
}
const userIdOf = async (email = 'alex@example.com') => (await UserModel.findOne({ email }).lean())!._id

async function create(client: TestClient, body: Record<string, unknown> = cableFly): Promise<Exercise> {
  const response = await client.post<Exercise>(PATH, body)
  expect(response.status).toBe(201)
  return response.body
}

/** Stores `count` exercises directly (one save each; the model refuses insertMany). */
async function seed(userId: Types.ObjectId, count: number) {
  await CustomExerciseModel.create(
    Array.from({ length: count }, (_, index) => ({ userId, name: `Seeded ${index}`, loadType: 'external' as const, loading: 'bilateral' as const })),
  )
}

describe('request validation (units)', () => {
  it('normalises the name and keeps only the fields that are set', () => {
    expect(parseCustomExercise({ name: '  Cable   Fly ', loadType: 'external', loading: 'bilateral' })).toEqual({
      name: 'Cable Fly',
      loadType: 'external',
      loading: 'bilateral',
    })
    expect(parseCustomExercise({ ...cableFly, muscleGroup: null, equipment: null })).toEqual({ name: 'Cable Fly', loadType: 'external', loading: 'bilateral' })
  })

  it.each([
    [{ ...cableFly, name: '' }, 'name'],
    [{ ...cableFly, name: '   ' }, 'name'],
    [{ ...cableFly, name: 'x'.repeat(WORKOUT_LIMITS.nameMaxLength + 1) }, 'name'],
    [{ ...cableFly, name: 'Fly\u0007' }, 'name'],
    [{ ...cableFly, name: 42 }, 'name'],
    [{ ...cableFly, name: null }, 'name'],
    [{ ...cableFly, muscleGroup: 'glutes' }, 'muscleGroup'],
    [{ ...cableFly, equipment: ['cable'] }, 'equipment'],
    [{ ...cableFly, loadType: undefined }, 'loadType'],
    [{ ...cableFly, loadType: null }, 'loadType'],
    [{ ...cableFly, loading: 'alternating' }, 'loading'],
    [{ ...cableFly, loading: undefined }, 'loading'],
  ])('rejects %j (%s)', (body, field) => {
    expect(() => parseCustomExercise(body)).toThrow(expect.objectContaining({ status: 400, code: 'VALIDATION_FAILED', fields: expect.objectContaining({ [field]: expect.any(String) }) }))
  })

  it('checks the loading combination: paired needs an external load and paired equipment when set', () => {
    expect(parseCustomExercise({ ...cableFly, loading: 'paired' }).loading).toBe('paired')
    expect(parseCustomExercise({ name: 'Farmer Carry', loadType: 'external', loading: 'paired' }).loading).toBe('paired')
    expect(() => parseCustomExercise({ ...cableFly, equipment: 'barbell', loading: 'paired' })).toThrow(
      expect.objectContaining({ fields: { loading: 'Paired loading needs dumbbells, cables, kettlebells or bands.' } }),
    )
    expect(() => parseCustomExercise({ name: 'Dips', equipment: 'bodyweight', loadType: 'bodyweight', loading: 'paired' })).toThrow(
      expect.objectContaining({ fields: { loading: expect.stringContaining('external weight') } }),
    )
  })

  it('refuses unknown or server-owned fields instead of ignoring them', () => {
    for (const key of ['userId', '_id', 'id', 'nameKey', 'revision', 'createdAt']) {
      expect(() => parseCustomExercise({ ...cableFly, [key]: 'x' })).toThrow(expect.objectContaining({ status: 400, code: 'VALIDATION_FAILED' }))
    }
    expect(() => parseCustomExercise([cableFly])).toThrow(expect.objectContaining({ status: 400 }))
  })

  it('updates: needs the revision and at least one field; null clears only optional fields', () => {
    expect(parseCustomExerciseUpdate({ revision: 3, muscleGroup: null, equipment: null })).toEqual({ revision: 3, changes: { muscleGroup: null, equipment: null } })
    expect(parseCustomExerciseUpdate({ revision: 0, name: ' Fly ' })).toEqual({ revision: 0, changes: { name: 'Fly' } })
    expect(() => parseCustomExerciseUpdate({ revision: 0 })).toThrow(expect.objectContaining({ message: 'Provide at least one field to update.' }))
    expect(() => parseCustomExerciseUpdate({})).toThrow(expect.objectContaining({ fields: { revision: expect.any(String) } }))
    for (const revision of [undefined, -1, 1.5, '1', null]) {
      expect(() => parseCustomExerciseUpdate({ revision, name: 'Fly' })).toThrow(expect.objectContaining({ fields: { revision: expect.any(String) } }))
    }
    for (const field of ['name', 'loadType', 'loading']) {
      expect(() => parseCustomExerciseUpdate({ revision: 0, [field]: null })).toThrow(expect.objectContaining({ fields: { [field]: expect.any(String) } }))
    }
    expect(() => parseCustomExerciseUpdate({ revision: 0, userId: 'x', name: 'Fly' })).toThrow(expect.objectContaining({ status: 400 }))
  })

  it('reports anything that is not an ObjectId as not found', () => {
    for (const id of [undefined, '', '123', 'zzzzzzzzzzzzzzzzzzzzzzzz', `${new Types.ObjectId().toString()}x`]) {
      expect(() => readCustomExerciseId(id)).toThrow(expect.objectContaining({ status: 404, code: 'CUSTOM_EXERCISE_NOT_FOUND' }))
    }
  })
})

describe('custom exercises API', () => {
  it('creates, lists (by name), updates and deletes the signed-in user’s exercises', async () => {
    const alex = await registered()
    const fly = await create(alex)
    expect(fly).toEqual({ id: expect.any(String), ...cableFly, revision: 0, createdAt: expect.any(String), updatedAt: expect.any(String) })
    expect(Object.keys(fly)).not.toContain('userId')
    expect(Object.keys(fly)).not.toContain('nameKey')
    await create(alex, { name: 'arnold press', loadType: 'external', loading: 'bilateral' })

    const list = await alex.get<{ exercises: Exercise[] }>(PATH)
    expect(list.status).toBe(200)
    expect(list.body.exercises.map((exercise) => exercise.name)).toEqual(['arnold press', 'Cable Fly'])

    const renamed = await alex.patch<Exercise>(`${PATH}/${fly.id}`, { revision: 0, name: 'Low Cable Fly', loading: 'paired' })
    expect(renamed.status).toBe(200)
    expect(renamed.body).toMatchObject({ id: fly.id, name: 'Low Cable Fly', loading: 'paired', revision: 1 })

    const deleted = await alex.delete(`${PATH}/${fly.id}`)
    expect(deleted.status).toBe(204)
    expect(deleted.body).toBeUndefined()
    expect((await alex.delete<ErrorBody>(`${PATH}/${fly.id}`)).status).toBe(404)
    expect((await alex.get<{ exercises: Exercise[] }>(PATH)).body.exercises).toHaveLength(1)
  })

  it('needs a session and an allowed origin', async () => {
    const anonymous = createClient(running.url)
    expect((await anonymous.get(PATH)).status).toBe(401)
    expect((await anonymous.post(PATH, cableFly)).status).toBe(401)
    const alex = await registered()
    expect((await alex.post(PATH, cableFly, { Origin: 'https://evil.example' })).status).toBe(403)
    expect(await CustomExerciseModel.countDocuments()).toBe(0)
  })

  it('returns VALIDATION_FAILED with per-field messages and stores nothing', async () => {
    const alex = await registered()
    const response = await alex.post<ErrorBody>(PATH, { name: '', muscleGroup: 'glutes', loadType: 'heavy', loading: 'paired' })
    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe('VALIDATION_FAILED')
    expect(Object.keys(response.body.error.fields ?? {}).sort()).toEqual(['loadType', 'muscleGroup', 'name'])
    expect(JSON.stringify(response.body)).not.toContain('glutes')
    expect((await alex.post<ErrorBody>(PATH, { ...cableFly, userId: new Types.ObjectId().toString() })).status).toBe(400)
    expect(await CustomExerciseModel.countDocuments()).toBe(0)
  })

  it('refuses a duplicate name for the same user (case- and compatibility-insensitive), not for another user', async () => {
    const alex = await registered()
    await create(alex)
    for (const name of ['Cable Fly', 'cable   fly', 'CABLE FLY', 'Ｃａｂｌｅ Ｆｌｙ']) {
      const response = await alex.post<ErrorBody>(PATH, { ...cableFly, name })
      expect(response.status).toBe(409)
      expect(response.body.error).toMatchObject({ code: 'CUSTOM_EXERCISE_EXISTS', fields: { name: expect.any(String) } })
    }
    const sam = await registered('sam@example.com')
    await create(sam)
  })

  it('refuses a duplicate name even when two creates race', async () => {
    const alex = await registered()
    const results = await Promise.all([alex.post(PATH, cableFly), alex.post(PATH, { ...cableFly, name: 'cable fly' })])
    expect(results.map((result) => result.status).sort()).toEqual([201, 409])
    expect(await CustomExerciseModel.countDocuments()).toBe(1)
  })

  it(`allows at most ${WORKOUT_LIMITS.customExercisesPerUser} exercises per user`, async () => {
    const alex = await registered()
    await seed(await userIdOf(), WORKOUT_LIMITS.customExercisesPerUser - 1)
    await create(alex)
    const over = await alex.post<ErrorBody>(PATH, { ...cableFly, name: 'One Too Many' })
    expect(over.status).toBe(409)
    expect(over.body.error.code).toBe('CUSTOM_EXERCISE_LIMIT')
    expect(await CustomExerciseModel.countDocuments()).toBe(WORKOUT_LIMITS.customExercisesPerUser)
    // Another user's library is separate.
    expect((await (await registered('sam@example.com')).post(PATH, cableFly)).status).toBe(201)
  })

  it(`concurrent creates at ${WORKOUT_LIMITS.customExercisesPerUser - 1} exercises: exactly one succeeds`, async () => {
    const alex = await registered()
    const alexId = await userIdOf()
    await seed(alexId, WORKOUT_LIMITS.customExercisesPerUser - 1)
    const results = await Promise.all(Array.from({ length: 5 }, (_, index) => alex.post<ErrorBody>(PATH, { ...cableFly, name: `Race ${index}` })))
    const statuses = results.map((result) => result.status).sort()
    expect(statuses).toEqual([201, 409, 409, 409, 409])
    expect(results.filter((result) => result.status === 409).every((result) => result.body.error.code === 'CUSTOM_EXERCISE_LIMIT')).toBe(true)
    expect(await CustomExerciseModel.countDocuments({ userId: alexId })).toBe(WORKOUT_LIMITS.customExercisesPerUser)
  })

  it("reports another user's exercise as not found and never changes it", async () => {
    const alex = await registered()
    const fly = await create(alex)
    const sam = await registered('sam@example.com')
    expect((await sam.patch<ErrorBody>(`${PATH}/${fly.id}`, { revision: 0, name: 'Mine now' })).body.error.code).toBe('CUSTOM_EXERCISE_NOT_FOUND')
    expect((await sam.delete<ErrorBody>(`${PATH}/${fly.id}`)).status).toBe(404)
    expect((await sam.get<{ exercises: Exercise[] }>(PATH)).body.exercises).toEqual([])
    expect((await CustomExerciseModel.findById(fly.id).lean())!.name).toBe('Cable Fly')
    for (const id of ['123', new Types.ObjectId().toString()]) {
      expect((await alex.patch(`${PATH}/${id}`, { revision: 0, name: 'Fly' })).status).toBe(404)
      expect((await alex.delete(`${PATH}/${id}`)).status).toBe(404)
    }
  })
})

describe('updates', () => {
  it('clears optional fields with null and refuses an update with nothing to change', async () => {
    const alex = await registered()
    const fly = await create(alex)
    const cleared = await alex.patch<Exercise>(`${PATH}/${fly.id}`, { revision: 0, muscleGroup: null, equipment: null })
    expect(cleared.status).toBe(200)
    expect(cleared.body).not.toHaveProperty('muscleGroup')
    expect(cleared.body).not.toHaveProperty('equipment')
    const stored = await CustomExerciseModel.findById(fly.id).lean()
    expect(stored).not.toHaveProperty('muscleGroup')
    expect(stored).not.toHaveProperty('equipment')

    expect((await alex.patch<ErrorBody>(`${PATH}/${fly.id}`, { revision: 1 })).status).toBe(400)
    expect((await alex.patch<ErrorBody>(`${PATH}/${fly.id}`, { revision: 1, name: null })).body.error.fields).toHaveProperty('name')
  })

  it('a change that sets the same values writes nothing and keeps the revision', async () => {
    const alex = await registered()
    const fly = await create(alex)
    const same = await alex.patch<Exercise>(`${PATH}/${fly.id}`, { revision: 0, name: ' Cable  Fly ', loading: 'bilateral' })
    expect(same.status).toBe(200)
    expect(same.body).toEqual(fly)
  })

  it('refuses a stale revision with 409 (no lost updates)', async () => {
    const alex = await registered()
    const fly = await create(alex)
    expect((await alex.patch(`${PATH}/${fly.id}`, { revision: 0, name: 'Fly A' })).status).toBe(200)
    const stale = await alex.patch<ErrorBody>(`${PATH}/${fly.id}`, { revision: 0, name: 'Fly B' })
    expect(stale.status).toBe(409)
    expect(stale.body.error.code).toBe('CUSTOM_EXERCISE_CONFLICT')
    expect((await CustomExerciseModel.findById(fly.id).lean())!).toMatchObject({ name: 'Fly A', revision: 1 })
  })

  it('concurrent updates from the same revision: exactly one wins, the other gets 409', async () => {
    const alex = await registered()
    const fly = await create(alex)
    const results = await Promise.all([
      alex.patch<ErrorBody>(`${PATH}/${fly.id}`, { revision: 0, name: 'Fly A' }),
      alex.patch<ErrorBody>(`${PATH}/${fly.id}`, { revision: 0, muscleGroup: 'shoulders' }),
    ])
    expect(results.map((result) => result.status).sort()).toEqual([200, 409])
    const stored = (await CustomExerciseModel.findById(fly.id).lean())!
    expect(stored.revision).toBe(1)
    expect(stored.name === 'Fly A' ? stored.muscleGroup : stored.name).toBe(stored.name === 'Fly A' ? 'chest' : 'Cable Fly')
  })

  it('concurrent updates can never combine into an invalid loading', async () => {
    const alex = await registered()
    const fly = await create(alex, { ...cableFly, equipment: 'dumbbell' })
    const results = await Promise.all([
      alex.patch(`${PATH}/${fly.id}`, { revision: 0, loading: 'paired' }),
      alex.patch(`${PATH}/${fly.id}`, { revision: 0, equipment: 'barbell' }),
    ])
    expect(results.map((result) => result.status).sort()).toEqual([200, 409])
    const stored = (await CustomExerciseModel.findById(fly.id).lean())!
    expect(stored.loading === 'paired' && stored.equipment === 'barbell').toBe(false)
  })

  it('checks the loading combination against the stored exercise with the changes applied', async () => {
    const alex = await registered()
    const fly = await create(alex, { ...cableFly, equipment: 'dumbbell', loading: 'paired' })
    for (const changes of [{ equipment: 'barbell' }, { loadType: 'bodyweight' }]) {
      const response = await alex.patch<ErrorBody>(`${PATH}/${fly.id}`, { revision: 0, ...changes })
      expect(response.status).toBe(400)
      expect(response.body.error.fields).toEqual({ loading: expect.any(String) })
    }
    const barbell = await create(alex, { name: 'Press', equipment: 'barbell', loadType: 'external', loading: 'bilateral' })
    expect((await alex.patch(`${PATH}/${barbell.id}`, { revision: 0, loading: 'paired' })).status).toBe(400)
    // Clearing the equipment makes paired loading possible again.
    expect((await alex.patch(`${PATH}/${barbell.id}`, { revision: 0, equipment: null, loading: 'paired' })).status).toBe(200)
    expect((await CustomExerciseModel.findById(fly.id).lean())!).toMatchObject({ equipment: 'dumbbell', loading: 'paired', revision: 0 })
  })

  it('refuses a rename to a name the user already has', async () => {
    const alex = await registered()
    await create(alex)
    const press = await create(alex, { name: 'Press', loadType: 'external', loading: 'bilateral' })
    const response = await alex.patch<ErrorBody>(`${PATH}/${press.id}`, { revision: 0, name: 'CABLE FLY' })
    expect(response.status).toBe(409)
    expect(response.body.error.code).toBe('CUSTOM_EXERCISE_EXISTS')
  })

  it('changing the loading or deleting the exercise never changes routines or history; records restart', async () => {
    const alex = await registered()
    const alexId = await userIdOf()
    const fly = await create(alex, { ...cableFly, equipment: 'dumbbell', loading: 'paired' })
    const stored = (await CustomExerciseModel.findById(fly.id))!
    const item = routineExercise({ ...customExerciseIdentity(stored) })
    const routine = await WorkoutRoutineModel.create(routineData(alexId, { exercises: [item] }))
    const session = await WorkoutSessionModel.create(sessionData(alexId, { exercises: [sessionExercise([doneSet(0, 2)], customExerciseIdentity(stored))] }))
    const before = [await WorkoutRoutineModel.findById(routine._id).lean(), await WorkoutSessionModel.findById(session._id).lean()]

    expect((await alex.patch(`${PATH}/${fly.id}`, { revision: 0, name: 'Renamed', loading: 'bilateral' })).status).toBe(200)
    expect([await WorkoutRoutineModel.findById(routine._id).lean(), await WorkoutSessionModel.findById(session._id).lean()]).toEqual(before)
    const key = exerciseKey('custom', fly.id)
    expect(recordKey(key, 'external', 'bilateral')).not.toBe(recordKey(key, 'external', 'paired'))

    expect((await alex.delete(`${PATH}/${fly.id}`)).status).toBe(204)
    expect([await WorkoutRoutineModel.findById(routine._id).lean(), await WorkoutSessionModel.findById(session._id).lean()]).toEqual(before)
  })
})

describe('documents stored before revisions existed', () => {
  it('read as revision 0 in the list and accept an update based on revision 0', async () => {
    const alex = await registered()
    const alexId = await userIdOf()
    const now = new Date()
    // Written directly, as before FIT-33: no revision field.
    const { insertedId } = await CustomExerciseModel.collection.insertOne({
      userId: alexId,
      name: 'Legacy Fly',
      nameKey: 'legacy fly',
      loadType: 'external',
      loading: 'bilateral',
      createdAt: now,
      updatedAt: now,
    })
    const id = insertedId.toString()

    const list = await alex.get<{ exercises: Exercise[] }>(PATH)
    expect(list.body.exercises).toEqual([expect.objectContaining({ id, name: 'Legacy Fly', revision: 0 })])

    expect((await alex.patch<ErrorBody>(`${PATH}/${id}`, { revision: 1, name: 'Stale' })).body.error.code).toBe('CUSTOM_EXERCISE_CONFLICT')
    const updated = await alex.patch<Exercise>(`${PATH}/${id}`, { revision: 0, name: 'Legacy Cable Fly' })
    expect(updated.status).toBe(200)
    expect(updated.body).toMatchObject({ id, name: 'Legacy Cable Fly', revision: 1 })
    expect(await CustomExerciseModel.collection.findOne({ _id: insertedId })).toMatchObject({ name: 'Legacy Cable Fly', revision: 1 })
    expect((await alex.get<{ exercises: Exercise[] }>(PATH)).body.exercises[0]!.revision).toBe(1)
  })
})

describe('account deletion and server errors', () => {
  it('creates and updates after the account was deleted are refused (401) and store nothing', async () => {
    const alex = await registered()
    const alexId = await userIdOf()
    const fly = await create(alex)
    expect((await alex.request('DELETE', '/api/users/me', { json: { password: PASSWORD } })).status).toBe(204)
    expect(await CustomExerciseModel.countDocuments({ userId: alexId })).toBe(0)

    // A request authenticated just before the deletion reaches the service afterwards.
    await expect(createCustomExercise(alexId, { name: 'Late', loadType: 'external', loading: 'bilateral' })).rejects.toMatchObject({ status: 401 })
    await expect(updateCustomExercise(alexId, fly.id, { revision: 0, changes: { name: 'Late' } })).rejects.toMatchObject({ status: 401 })
    expect(await CustomExerciseModel.countDocuments({ userId: alexId })).toBe(0)
  })

  it('creates and updates racing an account deletion leave no exercise behind', async () => {
    const alex = await registered()
    const alexId = await userIdOf()
    const fly = await create(alex)
    const writes = [
      ...Array.from({ length: 3 }, (_, index) => alex.post(PATH, { ...cableFly, name: `Race ${index}` })),
      alex.patch(`${PATH}/${fly.id}`, { revision: 0, name: 'Racing' }),
    ]
    const deletion = alex.request('DELETE', '/api/users/me', { json: { password: PASSWORD } })
    await Promise.all(writes)
    expect((await deletion).status).toBe(204)
    expect(await CustomExerciseModel.countDocuments({ userId: alexId })).toBe(0)
  })

  it('a GuardedWriteError is a server bug: 500, not a client error', async () => {
    const alex = await registered()
    const fly = await create(alex)
    vi.spyOn(CustomExerciseModel.prototype, 'save').mockRejectedValueOnce(new GuardedWriteError('Custom exercise loading'))
    const response = await alex.patch<ErrorBody>(`${PATH}/${fly.id}`, { revision: 0, name: 'Fly B' })
    expect(response.status).toBe(500)
    expect(response.body.error.code).toBe('INTERNAL_ERROR')
  })

  it('a model validation error is 400 VALIDATION_FAILED without echoing stored values', async () => {
    const alex = await registered()
    const fly = await create(alex)
    const invalid = new mongoose.Error.ValidationError()
    invalid.addError('equipment', new mongoose.Error.ValidatorError({ path: 'equipment', message: '`secret-value` is not valid', value: 'secret-value' }))
    vi.spyOn(CustomExerciseModel.prototype, 'save').mockRejectedValueOnce(invalid)
    const response = await alex.patch<ErrorBody>(`${PATH}/${fly.id}`, { revision: 0, name: 'Fly B' })
    expect(response.status).toBe(400)
    expect(response.body.error).toMatchObject({ code: 'VALIDATION_FAILED', fields: { equipment: 'Check this field.' } })
    expect(JSON.stringify(response.body)).not.toContain('secret-value')
  })
})
