import mongoose, { Types } from 'mongoose'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { JSON_BODY_LIMIT } from '../src/app.js'
import { UserModel } from '../src/models/user.js'
import { GuardedWriteError } from '../src/models/workout-write-guard.js'
import { WorkoutRoutineModel } from '../src/models/workout-routine.js'
import { WorkoutSessionModel } from '../src/models/workout-session.js'
import { copyName, createRoutine, duplicateRoutine, replaceRoutine } from '../src/services/routine-service.js'
import { parseRoutine, parseRoutineReplacement, readRoutineId } from '../src/workouts/routine-validation.js'
import { WORKOUT_LIMITS } from '../src/workouts/rules.js'
import { createClient, validProfile, validRegistration, type TestClient } from './support/client.js'
import { startTestDatabase } from './support/mongo.js'
import { doneSet, sessionData, sessionExercise } from './support/workouts.js'
import { startTestApp, type RunningServer } from './helpers.js'

const generous = { windowMs: 60_000, limit: 10_000 }
const PATH = '/api/users/me/workout-routines'
const PASSWORD = 'correct horse battery staple'
const BODY_LIMIT_BYTES = Number.parseInt(JSON_BODY_LIMIT, 10) * 1024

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

interface PlannedSet {
  setId: string
  type: string
  reps?: number
  minReps?: number
  maxReps?: number
  weightKg?: number
}
interface Item {
  itemId: string
  source: string
  exerciseId: string
  name: string
  muscleGroup?: string
  equipment?: string
  loadType: string
  loading: string
  restSeconds: number
  notes?: string
  sets: PlannedSet[]
}
interface Routine {
  id: string
  name: string
  exercises: Item[]
  revision: number
  lastPerformedAt?: string
  createdAt: string
  updatedAt: string
}
interface Summary {
  id: string
  name: string
  exerciseCount: number
  revision: number
  lastPerformedAt?: string
  updatedAt: string
}
type ErrorBody = { error: { code: string; message: string; fields?: Record<string, string>; current?: Routine } }

const BENCH = 'chest.barbell-bench-press'
const DUMBBELL_PRESS = 'chest.flat-dumbbell-press'

let ids = 0
const id = (prefix: string) => `${prefix}-${(ids += 1)}`
const set = (overrides: Partial<PlannedSet> = {}) => ({ setId: id('s'), type: 'normal', reps: 10, weightKg: 60, ...overrides })
/** A pre-FIT-49 rep-range set, as an older client sends it. */
const rangeSet = (overrides: Partial<PlannedSet> = {}) => ({ setId: id('s'), type: 'normal', minReps: 8, maxReps: 12, weightKg: 60, ...overrides })
const item = (overrides: Record<string, unknown> = {}) => ({ itemId: id('i'), source: 'catalog', exerciseId: BENCH, restSeconds: 90, sets: [set()], ...overrides })
const routineBody = (overrides: Record<string, unknown> = {}) => ({ name: 'Push Day', exercises: [item()], ...overrides })
/** Request items from a response (what a client sends back: no server-built metadata). */
const requestSet = ({ reps, minReps, maxReps, ...rest }: PlannedSet) => (reps !== undefined ? { ...rest, reps } : { ...rest, minReps, maxReps })
const asRequest = (routine: Routine) =>
  routine.exercises.map(({ itemId, source, exerciseId, restSeconds, notes, sets }) => ({ itemId, source, exerciseId, restSeconds, ...(notes ? { notes } : {}), sets: sets.map(requestSet) }))

async function registered(email = 'alex@example.com'): Promise<TestClient> {
  const client = createClient(running.url)
  expect((await client.post('/api/auth/register', validRegistration({ email, profile: validProfile() }))).status).toBe(201)
  return client
}
const userIdOf = async (email = 'alex@example.com') => (await UserModel.findOne({ email }).lean())!._id

async function create(client: TestClient, body: Record<string, unknown> = routineBody()): Promise<Routine> {
  const response = await client.post<Routine>(PATH, body)
  expect(response.status, JSON.stringify(response.body)).toBe(201)
  return response.body
}

async function customExercise(client: TestClient, name = 'Cable Fly', extra: Record<string, unknown> = {}) {
  const response = await client.post<{ id: string; revision: number }>('/api/users/me/custom-exercises', {
    name,
    muscleGroup: 'chest',
    equipment: 'dumbbell',
    loadType: 'external',
    loading: 'paired',
    ...extra,
  })
  expect(response.status).toBe(201)
  return response.body
}

/** Stores `count` routines directly (one save each). */
async function seed(userId: Types.ObjectId, count: number) {
  for (let index = 0; index < count; index += 1) {
    await WorkoutRoutineModel.create({
      userId,
      name: `Seeded ${index}`,
      exercises: [{ itemId: `seed-${index}`, source: 'catalog', exerciseId: BENCH, name: 'Barbell Bench Press', loadType: 'external', loading: 'bilateral', restSeconds: 90, sets: [{ setId: `seed-s-${index}`, type: 'normal', minReps: 5, maxReps: 5 }] }],
    })
  }
}

/** Writes a routine directly, as older code or an older catalog would have stored it. */
async function insertRaw(userId: Types.ObjectId, exercises: Record<string, unknown>[], extra: Record<string, unknown> = {}) {
  const now = new Date()
  const { insertedId } = await WorkoutRoutineModel.collection.insertOne({ userId, name: 'Old Routine', exercises, createdAt: now, updatedAt: now, ...extra })
  return insertedId.toString()
}
const rawItem = (overrides: Record<string, unknown> = {}) => ({
  itemId: id('raw'),
  source: 'catalog',
  exerciseId: BENCH,
  name: 'Barbell Bench Press',
  muscleGroup: 'chest',
  equipment: 'barbell',
  loadType: 'external',
  loading: 'bilateral',
  restSeconds: 90,
  sets: [{ setId: id('raw-s'), type: 'normal', minReps: 5, maxReps: 8 }],
  ...overrides,
})

describe('request validation (units)', () => {
  it('normalises the name, keeps only what the client owns and drops empty notes and weights', () => {
    const parsed = parseRoutine({ name: '  Push   Day ', exercises: [item({ itemId: 'a', notes: '', sets: [set({ setId: 'b', weightKg: undefined })] })] })
    expect(parsed).toEqual({
      name: 'Push Day',
      exercises: [{ itemId: 'a', source: 'catalog', exerciseId: BENCH, restSeconds: 90, sets: [{ setId: 'b', type: 'normal', reps: 10 }] }],
    })
    expect(parseRoutine(routineBody({ exercises: [item({ notes: null, sets: [set({ weightKg: null as unknown as number })] })] })).exercises[0]!.sets[0]).not.toHaveProperty('weightKg')
  })

  it('refuses exercise metadata from the client (FIT-31) and every other unknown field', () => {
    for (const key of ['name', 'muscleGroup', 'equipment', 'loadType', 'loading', 'exerciseKey']) {
      expect(() => parseRoutine(routineBody({ exercises: [item({ [key]: 'x' })] }))).toThrow(expect.objectContaining({ status: 400, code: 'VALIDATION_FAILED' }))
    }
    for (const key of ['userId', 'revision', 'lastPerformedAt', '_id']) {
      expect(() => parseRoutine(routineBody({ [key]: 'x' }))).toThrow(expect.objectContaining({ status: 400 }))
    }
    expect(() => parseRoutine(routineBody({ exercises: [item({ sets: [{ ...set(), planned: 1 }] })] }))).toThrow(expect.objectContaining({ status: 400 }))
  })

  it.each([
    [{ name: '' }, 'name'],
    [{ name: 'x'.repeat(61) }, 'name'],
    [{ exercises: [] }, 'exercises'],
    [{ exercises: Array.from({ length: 31 }, () => item()) }, 'exercises'],
    [{ exercises: Array.from({ length: 8 }, () => item({ sets: Array.from({ length: 19 }, () => set()) })) }, 'exercises'],
    [{ exercises: [item({ itemId: 'has space' })] }, 'exercises.0.itemId'],
    [{ exercises: [item({ itemId: 'same' }), item({ itemId: 'same' })] }, 'exercises.1.itemId'],
    [{ exercises: [item({ source: 'library' })] }, 'exercises.0.source'],
    [{ exercises: [item({ exerciseId: 'Bench Press' })] }, 'exercises.0.exerciseId'],
    [{ exercises: [item({ source: 'custom', exerciseId: BENCH })] }, 'exercises.0.exerciseId'],
    [{ exercises: [item({ restSeconds: 7 })] }, 'exercises.0.restSeconds'],
    [{ exercises: [item({ notes: 'x'.repeat(301) })] }, 'exercises.0.notes'],
    [{ exercises: [item({ sets: [] })] }, 'exercises.0.sets'],
    [{ exercises: [item({ sets: Array.from({ length: 21 }, () => set()) })] }, 'exercises.0.sets'],
    [{ exercises: [item({ sets: [set({ setId: 'x' }), set({ setId: 'x' })] })] }, 'exercises.0.sets.1.setId'],
    [{ exercises: [item({ sets: [set({ type: 'drop' })] })] }, 'exercises.0.sets.0.type'],
    [{ exercises: [item({ sets: [set({ reps: 0 })] })] }, 'exercises.0.sets.0.reps'],
    [{ exercises: [item({ sets: [set({ reps: 10.5 })] })] }, 'exercises.0.sets.0.reps'],
    [{ exercises: [item({ sets: [set({ reps: undefined })] })] }, 'exercises.0.sets.0.reps'],
    [{ exercises: [item({ sets: [set({ minReps: 8, maxReps: 12 })] })] }, 'exercises.0.sets.0.reps'],
    [{ exercises: [item({ sets: [rangeSet({ minReps: 0 })] })] }, 'exercises.0.sets.0.minReps'],
    [{ exercises: [item({ sets: [rangeSet({ minReps: 10, maxReps: 8 })] })] }, 'exercises.0.sets.0.maxReps'],
    [{ exercises: [item({ sets: [rangeSet({ maxReps: undefined })] })] }, 'exercises.0.sets.0.maxReps'],
    [{ exercises: [item({ sets: [set({ weightKg: 60.1 })] })] }, 'exercises.0.sets.0.weightKg'],
  ])('rejects %j (%s)', (overrides, field) => {
    expect(() => parseRoutine(routineBody(overrides))).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED', fields: expect.objectContaining({ [field]: expect.any(String) }) }))
  })

  it('allows exactly the limits: 30 exercises, 20 sets each and 150 sets in total', () => {
    const full = Array.from({ length: 30 }, (_, e) => item({ sets: Array.from({ length: e < 7 ? 20 : 1 }, () => set()) }))
    expect(full.reduce((sum, entry) => sum + (entry.sets as unknown[]).length, 0)).toBe(163)
    const allowed = Array.from({ length: 30 }, (_, e) => item({ sets: Array.from({ length: e < 6 ? 20 : e === 6 ? 7 : 1 }, () => set()) }))
    expect(allowed.reduce((sum, entry) => sum + (entry.sets as unknown[]).length, 0)).toBe(WORKOUT_LIMITS.setsPerWorkout)
    expect(parseRoutine(routineBody({ exercises: allowed })).exercises).toHaveLength(30)
    expect(() => parseRoutine(routineBody({ exercises: full }))).toThrow(expect.objectContaining({ fields: { exercises: expect.stringContaining('150') } }))
  })

  it('replacements need a valid revision', () => {
    expect(parseRoutineReplacement({ ...routineBody(), revision: 4 }).revision).toBe(4)
    for (const revision of [undefined, -1, 1.5, '1', null]) {
      expect(() => parseRoutineReplacement({ ...routineBody(), revision })).toThrow(expect.objectContaining({ fields: expect.objectContaining({ revision: expect.any(String) }) }))
    }
  })

  it('reports anything that is not an ObjectId as not found', () => {
    for (const value of [undefined, '', '123', 'zzzzzzzzzzzzzzzzzzzzzzzz']) expect(() => readRoutineId(value)).toThrow(expect.objectContaining({ status: 404, code: 'ROUTINE_NOT_FOUND' }))
  })

  it('names copies "… (copy)" within the name limit, at a character boundary', () => {
    expect(copyName('Push Day')).toBe('Push Day (copy)')
    const long = copyName('x'.repeat(60))
    expect(long).toHaveLength(60)
    expect(long.endsWith(' (copy)')).toBe(true)
    const astral = copyName('💪'.repeat(30))
    expect(astral.length).toBeLessThanOrEqual(60)
    expect(astral).toBe(`${'💪'.repeat(26)} (copy)`)
    expect(copyName(`${'a'.repeat(52)} b`)).toBe(`${'a'.repeat(52)} (copy)`)
  })
})

describe('workout routines API', () => {
  it('creates with server-built metadata, lists summaries, reads, replaces and deletes', async () => {
    const alex = await registered()
    const fly = await customExercise(alex)
    const routine = await create(alex, routineBody({ exercises: [item({ notes: 'Pause at the bottom.' }), item({ source: 'custom', exerciseId: fly.id, sets: [set(), set({ type: 'warmup', weightKg: undefined })] })] }))
    expect(routine).toMatchObject({ name: 'Push Day', revision: 0 })
    expect(routine).not.toHaveProperty('lastPerformedAt')
    expect(routine.exercises[0]).toMatchObject({ name: 'Barbell Bench Press', muscleGroup: 'chest', equipment: 'barbell', loadType: 'external', loading: 'bilateral', notes: 'Pause at the bottom.' })
    expect(routine.exercises[1]).toMatchObject({ source: 'custom', exerciseId: fly.id, name: 'Cable Fly', equipment: 'dumbbell', loading: 'paired' })
    expect(routine.exercises[1]!.sets[1]).not.toHaveProperty('weightKg')
    expect(JSON.stringify(routine)).not.toContain('userId')

    await create(alex, routineBody({ name: 'Leg Day' }))
    const list = await alex.get<{ routines: Summary[] }>(PATH)
    expect(list.body.routines.map((summary) => [summary.name, summary.exerciseCount, summary.revision])).toEqual([
      ['Leg Day', 1, 0],
      ['Push Day', 2, 0],
    ])
    expect(Object.keys(list.body.routines[0]!).sort()).toEqual(['exerciseCount', 'id', 'name', 'revision', 'updatedAt'])

    expect((await alex.get<Routine>(`${PATH}/${routine.id}`)).body).toEqual(routine)

    const replaced = await alex.put<Routine>(`${PATH}/${routine.id}`, { revision: 0, name: 'Push Day A', exercises: asRequest(routine).slice(1) })
    expect(replaced.status).toBe(200)
    expect(replaced.body).toMatchObject({ name: 'Push Day A', revision: 1, exercises: [{ exerciseId: fly.id }] })

    expect((await alex.delete(`${PATH}/${routine.id}`)).status).toBe(204)
    expect((await alex.get<ErrorBody>(`${PATH}/${routine.id}`)).body.error.code).toBe('ROUTINE_NOT_FOUND')
    expect((await alex.delete(`${PATH}/${routine.id}`)).status).toBe(404)
  })

  it('needs a session and an allowed origin', async () => {
    const anonymous = createClient(running.url)
    expect((await anonymous.get(PATH)).status).toBe(401)
    expect((await anonymous.post(PATH, routineBody())).status).toBe(401)
    const alex = await registered()
    expect((await alex.post(PATH, routineBody(), { Origin: 'https://evil.example' })).status).toBe(403)
    expect(await WorkoutRoutineModel.countDocuments()).toBe(0)
  })

  it('refuses client-sent metadata, unknown catalog ids and custom exercises the user does not own', async () => {
    const alex = await registered()
    expect((await alex.post<ErrorBody>(PATH, routineBody({ exercises: [item({ name: 'Fake', loading: 'paired' })] }))).status).toBe(400)
    const unknown = await alex.post<ErrorBody>(PATH, routineBody({ exercises: [item({ exerciseId: 'chest.not-a-real-exercise' })] }))
    expect(unknown.body.error).toMatchObject({ code: 'VALIDATION_FAILED', fields: { 'exercises.0.exerciseId': expect.any(String) } })

    const sam = await registered('sam@example.com')
    const samsFly = await customExercise(sam)
    for (const exerciseId of [samsFly.id, new Types.ObjectId().toString()]) {
      const response = await alex.post<ErrorBody>(PATH, routineBody({ exercises: [item({ source: 'custom', exerciseId })] }))
      expect(response.status).toBe(400)
      expect(response.body.error.fields).toEqual({ 'exercises.0.exerciseId': expect.any(String) })
      expect(JSON.stringify(response.body)).not.toContain('Cable Fly')
    }
    expect(await WorkoutRoutineModel.countDocuments()).toBe(0)
  })

  it("reports another user's routine as not found and never changes it", async () => {
    const alex = await registered()
    const routine = await create(alex)
    const sam = await registered('sam@example.com')
    expect((await sam.get(`${PATH}/${routine.id}`)).status).toBe(404)
    expect((await sam.put(`${PATH}/${routine.id}`, { revision: 0, ...routineBody({ name: 'Mine' }) })).status).toBe(404)
    expect((await sam.post(`${PATH}/${routine.id}/duplicate`)).status).toBe(404)
    expect((await sam.delete(`${PATH}/${routine.id}`)).status).toBe(404)
    expect((await sam.get<{ routines: Summary[] }>(PATH)).body.routines).toEqual([])
    expect((await alex.get<Routine>(`${PATH}/${routine.id}`)).body).toEqual(routine)
    for (const path of ['123', new Types.ObjectId().toString()]) expect((await alex.get(`${PATH}/${path}`)).status).toBe(404)
  })

  it(`allows at most ${WORKOUT_LIMITS.routinesPerUser} routines; concurrent creates at ${WORKOUT_LIMITS.routinesPerUser - 1}: exactly one succeeds`, async () => {
    const alex = await registered()
    const alexId = await userIdOf()
    await seed(alexId, WORKOUT_LIMITS.routinesPerUser - 1)
    const results = await Promise.all(Array.from({ length: 4 }, (_, index) => alex.post<ErrorBody>(PATH, routineBody({ name: `Race ${index}` }))))
    expect(results.map((result) => result.status).sort()).toEqual([201, 409, 409, 409])
    expect(results.filter((result) => result.status === 409).every((result) => result.body.error.code === 'ROUTINE_LIMIT')).toBe(true)
    expect(await WorkoutRoutineModel.countDocuments({ userId: alexId })).toBe(WORKOUT_LIMITS.routinesPerUser)
    const [first] = (await alex.get<{ routines: Summary[] }>(PATH)).body.routines
    expect((await alex.post<ErrorBody>(`${PATH}/${first!.id}/duplicate`)).body.error.code).toBe('ROUTINE_LIMIT')
  })
})

describe('replacing (PUT)', () => {
  it('refuses a stale revision with 409 and the current routine in error.current', async () => {
    const alex = await registered()
    const routine = await create(alex)
    const updated = (await alex.put<Routine>(`${PATH}/${routine.id}`, { revision: 0, name: 'Push A', exercises: asRequest(routine) })).body
    const stale = await alex.put<ErrorBody>(`${PATH}/${routine.id}`, { revision: 0, name: 'Push B', exercises: asRequest(routine) })
    expect(stale.status).toBe(409)
    expect(stale.body.error.code).toBe('ROUTINE_REVISION_CONFLICT')
    expect(stale.body.error.current).toEqual(updated)
    expect((await alex.get<Routine>(`${PATH}/${routine.id}`)).body).toEqual(updated)
  })

  it('a replacement that changes nothing writes nothing and keeps the revision', async () => {
    const alex = await registered()
    const routine = await create(alex, routineBody({ exercises: [item({ notes: 'Slow' })] }))
    const same = await alex.put<Routine>(`${PATH}/${routine.id}`, { revision: 0, name: ' Push  Day ', exercises: asRequest(routine).map((entry) => ({ ...entry, notes: entry.notes })) })
    expect(same.status).toBe(200)
    expect(same.body).toEqual(routine)
    expect((await WorkoutRoutineModel.findById(routine.id).lean())!.updatedAt.toISOString()).toBe(routine.updatedAt)
  })

  it('concurrent replacements from the same revision: exactly one wins, the other gets 409', async () => {
    const alex = await registered()
    const routine = await create(alex)
    const results = await Promise.all(['Push A', 'Push B'].map((name) => alex.put<ErrorBody>(`${PATH}/${routine.id}`, { revision: 0, name, exercises: asRequest(routine) })))
    expect(results.map((result) => result.status).sort()).toEqual([200, 409])
    expect((await WorkoutRoutineModel.findById(routine.id).lean())!.revision).toBe(1)
  })

  it('reordered and replaced items keep their stored exercise; reusing an itemId for another exercise is refused', async () => {
    const alex = await registered()
    const fly = await customExercise(alex)
    const routine = await create(alex, routineBody({ exercises: [item(), item({ source: 'custom', exerciseId: fly.id }), item({ exerciseId: DUMBBELL_PRESS })] }))
    // The custom exercise changes after it was added: the stored item keeps its snapshot.
    expect((await alex.patch(`/api/users/me/custom-exercises/${fly.id}`, { revision: fly.revision, name: 'Renamed Fly', loading: 'bilateral' })).status).toBe(200)

    const [bench, custom, dumbbell] = asRequest(routine)
    const replacement = [custom!, item({ exerciseId: 'back.barbell-row' }), bench!]
    const replaced = await alex.put<Routine>(`${PATH}/${routine.id}`, { revision: 0, name: 'Push Day', exercises: replacement })
    expect(replaced.status, JSON.stringify(replaced.body)).toBe(200)
    expect(replaced.body.exercises.map((entry) => [entry.itemId, entry.name, entry.loading])).toEqual([
      [custom!.itemId, 'Cable Fly', 'paired'],
      [replacement[1]!.itemId, 'Barbell Row', expect.any(String)],
      [bench!.itemId, 'Barbell Bench Press', 'bilateral'],
    ])

    // An itemId seen before now pointing at another exercise.
    const reused = await alex.put<ErrorBody>(`${PATH}/${routine.id}`, { revision: 1, name: 'Push Day', exercises: [{ ...custom!, source: 'catalog', exerciseId: DUMBBELL_PRESS }] })
    expect(reused.status).toBe(400)
    expect(reused.body.error.fields).toEqual({ 'exercises.0.exerciseId': expect.stringContaining('new item') })
    // An itemId that is no longer stored (removed by the last replacement) is a new item again.
    const readded = await alex.put<Routine>(`${PATH}/${routine.id}`, { revision: 1, name: 'Push Day', exercises: [{ ...dumbbell!, itemId: dumbbell!.itemId }] })
    expect(readded.status).toBe(200)
    expect(readded.body.exercises[0]).toMatchObject({ itemId: dumbbell!.itemId, exerciseId: DUMBBELL_PRESS, name: 'Flat Dumbbell Press' })
  })

  it('works for routines stored without a revision (read as 0)', async () => {
    const alex = await registered()
    const routineId = await insertRaw(await userIdOf(), [rawItem()])
    expect((await alex.get<{ routines: Summary[] }>(PATH)).body.routines[0]).toMatchObject({ id: routineId, revision: 0 })
    const legacy = (await alex.get<Routine>(`${PATH}/${routineId}`)).body
    expect(legacy.revision).toBe(0)
    expect((await alex.put<ErrorBody>(`${PATH}/${routineId}`, { revision: 1, name: 'New', exercises: asRequest(legacy) })).status).toBe(409)
    const updated = await alex.put<Routine>(`${PATH}/${routineId}`, { revision: 0, name: 'New', exercises: asRequest(legacy) })
    expect(updated.status).toBe(200)
    expect(updated.body.revision).toBe(1)
    expect((await WorkoutRoutineModel.collection.findOne({ _id: new Types.ObjectId(routineId) }))!.revision).toBe(1)
  })
})

describe('duplicating', () => {
  it('creates an independent copy with fresh ids, "(copy)" name, revision 0 and no lastPerformedAt', async () => {
    const alex = await registered()
    const routine = await create(alex, routineBody({ exercises: [item({ notes: 'Slow' }), item({ exerciseId: DUMBBELL_PRESS, sets: [set(), set({ weightKg: undefined })] })] }))
    await WorkoutRoutineModel.updateOne({ _id: routine.id }, { $set: { lastPerformedAt: new Date() } })

    const response = await alex.post<Routine>(`${PATH}/${routine.id}/duplicate`)
    expect(response.status).toBe(201)
    const copy = response.body
    expect(copy).toMatchObject({ name: 'Push Day (copy)', revision: 0 })
    expect(copy.id).not.toBe(routine.id)
    expect(copy).not.toHaveProperty('lastPerformedAt')
    const sourceIds = new Set(routine.exercises.flatMap((entry) => [entry.itemId, ...entry.sets.map((planned) => planned.setId)]))
    for (const entry of copy.exercises) {
      expect(sourceIds.has(entry.itemId)).toBe(false)
      for (const planned of entry.sets) expect(sourceIds.has(planned.setId)).toBe(false)
    }
    const strip = (value: Routine) =>
      value.exercises.map((entry) => {
        const { itemId, sets, ...rest } = entry
        expect(itemId).toEqual(expect.any(String))
        return { ...rest, sets: sets.map((planned) => ({ type: planned.type, reps: planned.reps, minReps: planned.minReps, maxReps: planned.maxReps, weightKg: planned.weightKg })) }
      })
    expect(strip(copy)).toEqual(strip(routine))

    // Independent: changing or deleting the copy never touches the original.
    expect((await alex.put(`${PATH}/${copy.id}`, { revision: 0, name: 'Copy', exercises: asRequest(copy).slice(0, 1) })).status).toBe(200)
    expect((await alex.delete(`${PATH}/${copy.id}`)).status).toBe(204)
    expect((await alex.get<Routine>(`${PATH}/${routine.id}`)).body).toMatchObject({ name: 'Push Day', revision: 0, exercises: routine.exercises })
  })

  it('rebuilds catalog items from the current catalog and custom items from the current custom exercise', async () => {
    const alex = await registered()
    const alexId = await userIdOf()
    const fly = await customExercise(alex)
    const routineId = await insertRaw(alexId, [
      rawItem({ name: 'Bench Press (old catalog name)' }),
      rawItem({ source: 'custom', exerciseId: fly.id, name: 'Cable Fly', equipment: 'dumbbell', loading: 'paired' }),
    ])
    expect((await alex.patch(`/api/users/me/custom-exercises/${fly.id}`, { revision: fly.revision, name: 'Low Cable Fly', equipment: 'cable' })).status).toBe(200)

    const copy = await alex.post<Routine>(`${PATH}/${routineId}/duplicate`)
    expect(copy.status, JSON.stringify(copy.body)).toBe(201)
    expect(copy.body.exercises.map((entry) => [entry.name, entry.equipment])).toEqual([
      ['Barbell Bench Press', 'barbell'],
      ['Low Cable Fly', 'cable'],
    ])
  })

  it('keeps the stored snapshot of a deleted custom exercise, and the copy can be saved and edited', async () => {
    const alex = await registered()
    const fly = await customExercise(alex)
    const routine = await create(alex, routineBody({ exercises: [item({ source: 'custom', exerciseId: fly.id })] }))
    expect((await alex.delete(`/api/users/me/custom-exercises/${fly.id}`)).status).toBe(204)

    const copy = await alex.post<Routine>(`${PATH}/${routine.id}/duplicate`)
    expect(copy.status).toBe(201)
    expect(copy.body.exercises[0]).toMatchObject({ source: 'custom', exerciseId: fly.id, name: 'Cable Fly', equipment: 'dumbbell', loading: 'paired' })
    const edited = await alex.put<Routine>(`${PATH}/${copy.body.id}`, { revision: 0, name: 'Copy', exercises: asRequest(copy.body).map((entry) => ({ ...entry, restSeconds: 120 })) })
    expect(edited.status).toBe(200)
    expect(edited.body.exercises[0]).toMatchObject({ name: 'Cable Fly', restSeconds: 120 })
    // A new item for the deleted exercise is still refused: only existing snapshots are kept.
    expect((await alex.put(`${PATH}/${copy.body.id}`, { revision: 1, name: 'Copy', exercises: [item({ source: 'custom', exerciseId: fly.id })] })).status).toBe(400)
  })

  it('refuses with 409 ROUTINE_EXERCISE_UNAVAILABLE when the catalog no longer has an exercise (never drops it)', async () => {
    const alex = await registered()
    const routineId = await insertRaw(await userIdOf(), [rawItem(), rawItem({ exerciseId: 'chest.retired-press', name: 'Retired Press' })])
    const response = await alex.post<ErrorBody>(`${PATH}/${routineId}/duplicate`)
    expect(response.status).toBe(409)
    expect(response.body.error).toMatchObject({ code: 'ROUTINE_EXERCISE_UNAVAILABLE', fields: { 'exercises.1.exerciseId': expect.any(String) } })
    expect(await WorkoutRoutineModel.countDocuments()).toBe(1)
  })
})

describe('exact reps and pre-FIT-49 rep ranges (FIT-49, expand phase)', () => {
  /**
   * The previous release's planned-set rules (pre-FIT-49): what a rolled-back backend requires of
   * every stored set, and what a cached previous app requires of every set in a response.
   */
  const previousReleaseSet = (value: Record<string, unknown>) =>
    Number.isInteger(value.minReps) && Number.isInteger(value.maxReps) && (value.minReps as number) >= 1 && (value.maxReps as number) <= 100 && (value.maxReps as number) >= (value.minReps as number)
  const PreviousRelease = mongoose.model(
    'PreviousReleaseRoutineCheck',
    new mongoose.Schema(
      {
        exercises: [
          new mongoose.Schema(
            {
              sets: [
                new mongoose.Schema(
                  {
                    setId: { type: String, required: true },
                    type: { type: String, enum: ['normal', 'warmup'], required: true },
                    minReps: { type: Number, required: true, min: 1, max: 100, validate: Number.isInteger },
                    maxReps: { type: Number, required: true, min: 1, max: 100, validate: Number.isInteger },
                    weightKg: { type: Number },
                  },
                  { _id: false, strict: false },
                ),
              ],
            },
            { _id: false, strict: false },
          ),
        ],
      },
      { strict: false },
    ),
    'workoutroutines',
  )
  const storedSets = async (routineId: string) => {
    const raw = await WorkoutRoutineModel.collection.findOne({ _id: new Types.ObjectId(routineId) })
    return (raw!.exercises as { sets: Record<string, unknown>[] }[]).flatMap((entry) => entry.sets)
  }
  const stripKey = (value: object) => Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'setId'))

  it('stores exact reps with the mirrored range, and returns both (readable by the previous release)', async () => {
    const alex = await registered()
    const routine = await create(alex, routineBody({ exercises: [item({ sets: [set({ reps: 10, weightKg: 60 }), set({ type: 'warmup', reps: 12, weightKg: undefined })] })] }))
    expect(routine.exercises[0]!.sets.map(stripKey)).toEqual([
      { type: 'normal', reps: 10, minReps: 10, maxReps: 10, weightKg: 60 },
      { type: 'warmup', reps: 12, minReps: 12, maxReps: 12 },
    ])
    const sets = await storedSets(routine.id)
    expect(sets.map((entry) => [entry.reps, entry.minReps, entry.maxReps])).toEqual([
      [10, 10, 10],
      [12, 12, 12],
    ])
    // Rollback: the previous backend validates and serves these documents; a cached previous app reads every set.
    const hydrated = PreviousRelease.hydrate(await WorkoutRoutineModel.collection.findOne({ _id: new Types.ObjectId(routine.id) }))
    expect(hydrated.validateSync()).toBeUndefined()
    expect(routine.exercises.flatMap((entry) => entry.sets).every((entry) => previousReleaseSet(entry as unknown as Record<string, unknown>))).toBe(true)
  })

  it('keeps a stored rep range exactly as it is: read, saved back unchanged, duplicated; never converted', async () => {
    const alex = await registered()
    const rangeRaw = { setId: id('raw-s'), type: 'normal', minReps: 8, maxReps: 12, weightKg: 50 }
    const equalRaw = { setId: id('raw-s'), type: 'normal', minReps: 10, maxReps: 10 }
    const routineId = await insertRaw(await userIdOf(), [rawItem({ sets: [rangeRaw, equalRaw] })])

    const stored = (await alex.get<Routine>(`${PATH}/${routineId}`)).body
    expect(stored.exercises[0]!.sets).toEqual([
      { setId: rangeRaw.setId, type: 'normal', minReps: 8, maxReps: 12, weightKg: 50 },
      { setId: equalRaw.setId, type: 'normal', minReps: 10, maxReps: 10 },
    ])
    // Saved back unchanged (a range is sent as a range): still ranges, even 10–10.
    const saved = await alex.put<Routine>(`${PATH}/${routineId}`, { revision: 0, name: 'Renamed', exercises: asRequest(stored) })
    expect(saved.status).toBe(200)
    expect((await storedSets(routineId)).map((entry) => entry.reps)).toEqual([undefined, undefined])
    expect((await storedSets(routineId)).map((entry) => [entry.minReps, entry.maxReps])).toEqual([
      [8, 12],
      [10, 10],
    ])
    const copy = (await alex.post<Routine>(`${PATH}/${routineId}/duplicate`)).body
    expect(copy.exercises[0]!.sets.map(stripKey)).toEqual(stored.exercises[0]!.sets.map(stripKey))
  })

  it('converts a range only when the client sends exact reps for that set', async () => {
    const alex = await registered()
    const routineId = await insertRaw(await userIdOf(), [rawItem({ sets: [{ setId: 'range-a', type: 'normal', minReps: 8, maxReps: 12 }, { setId: 'range-b', type: 'normal', minReps: 6, maxReps: 8 }] })])
    const stored = (await alex.get<Routine>(`${PATH}/${routineId}`)).body
    const [a, b] = stored.exercises[0]!.sets
    const exercises = asRequest(stored)
    exercises[0]!.sets = [{ setId: a!.setId, type: a!.type, reps: 9 }, requestSet(b!)]
    const saved = await alex.put<Routine>(`${PATH}/${routineId}`, { revision: 0, name: 'Old Routine', exercises })
    expect(saved.body.exercises[0]!.sets.map(stripKey)).toEqual([
      { type: 'normal', reps: 9, minReps: 9, maxReps: 9 },
      { type: 'normal', minReps: 6, maxReps: 8 },
    ])
  })

  it('a cached previous app (ranges only) can still create and save without losing exact reps', async () => {
    const alex = await registered()
    // Created by the previous app: stored as ranges, even an equal one.
    const old = await create(alex, routineBody({ exercises: [item({ sets: [rangeSet({ minReps: 8, maxReps: 12 }), rangeSet({ minReps: 5, maxReps: 5 })] })] }))
    expect(old.exercises[0]!.sets.map((entry) => entry.reps)).toEqual([undefined, undefined])

    // Created by this app with exact reps; the previous app sends them back as their N–N mirror.
    const exact = await create(alex, routineBody({ exercises: [item({ sets: [set({ reps: 10 }), set({ reps: 6 })] })] }))
    const mirrored = asRequest(exact).map((entry) => ({ ...entry, sets: exact.exercises[0]!.sets.map((entry) => ({ setId: entry.setId, type: entry.type, minReps: entry.minReps, maxReps: entry.maxReps, weightKg: entry.weightKg })) }))
    mirrored[0]!.sets[1] = { ...mirrored[0]!.sets[1]!, minReps: 6, maxReps: 8 }
    const saved = await alex.put<Routine>(`${PATH}/${exact.id}`, { revision: 0, name: 'Push Day', exercises: mirrored })
    expect(saved.status).toBe(200)
    expect(saved.body.exercises[0]!.sets.map(stripKey)).toEqual([
      { type: 'normal', reps: 10, minReps: 10, maxReps: 10, weightKg: 60 },
      // Changed in the previous app to a real range: stored as that range (the user's own edit).
      { type: 'normal', minReps: 6, maxReps: 8, weightKg: 60 },
    ])
  })

  it('exact sets are compared like any other content: an unchanged replacement keeps the revision', async () => {
    const alex = await registered()
    const routine = await create(alex)
    const same = await alex.put<Routine>(`${PATH}/${routine.id}`, { revision: 0, name: routine.name, exercises: asRequest(routine) })
    expect(same.body).toEqual(routine)
  })

  it('the model refuses an exact set whose mirrored range disagrees, in routines and in session plans (FIT-39)', async () => {
    const alexId = new Types.ObjectId()
    const routine = new WorkoutRoutineModel({
      userId: alexId,
      name: 'Check',
      exercises: [rawItem({ sets: [{ setId: 'x', type: 'normal', reps: 10, minReps: 8, maxReps: 12 }] })],
    })
    await expect(routine.validate()).rejects.toMatchObject({ errors: { 'exercises.0.sets.0.reps': expect.anything() } })
    const outOfRange = new WorkoutRoutineModel({ userId: alexId, name: 'Check', exercises: [rawItem({ sets: [{ setId: 'y', type: 'normal', reps: 101, minReps: 100, maxReps: 100 }] })] })
    expect(Object.keys(outOfRange.validateSync()?.errors ?? {})).toContain('exercises.0.sets.0.reps')

    const plan = async (planned: { reps?: number; minReps: number; maxReps: number; weightKg?: number }) => {
      try {
        await new WorkoutSessionModel(sessionData(alexId, { exercises: [sessionExercise([doneSet(0, 2, { planned })])] })).validate()
        return []
      } catch (error) {
        return Object.keys((error as mongoose.Error.ValidationError).errors)
      }
    }
    expect(await plan({ reps: 10, minReps: 10, maxReps: 10, weightKg: 60 })).toEqual([])
    expect(await plan({ minReps: 8, maxReps: 12 })).toEqual([])
    expect(await plan({ reps: 10, minReps: 8, maxReps: 12 })).toContain('exercises.0.sets.0.planned.reps')
  })
})

describe('sessions, account deletion and server errors', () => {
  it('deleting a routine never changes a workout session', async () => {
    const alex = await registered()
    const alexId = await userIdOf()
    const routine = await create(alex)
    const session = await WorkoutSessionModel.create(
      sessionData(alexId, { routineId: new Types.ObjectId(routine.id), routineName: routine.name, exercises: [sessionExercise([doneSet(0, 2)], { itemId: routine.exercises[0]!.itemId })] }),
    )
    const before = await WorkoutSessionModel.findById(session._id).lean()
    expect((await alex.delete(`${PATH}/${routine.id}`)).status).toBe(204)
    expect(await WorkoutSessionModel.findById(session._id).lean()).toEqual(before)
  })

  it('creates, replacements and duplicates after the account was deleted are refused (401) and store nothing', async () => {
    const alex = await registered()
    const alexId = await userIdOf()
    const routine = await create(alex)
    expect((await alex.request('DELETE', '/api/users/me', { json: { password: PASSWORD } })).status).toBe(204)
    expect(await WorkoutRoutineModel.countDocuments({ userId: alexId })).toBe(0)
    const input = parseRoutine(routineBody())
    await expect(createRoutine(alexId, input)).rejects.toMatchObject({ status: 401 })
    await expect(replaceRoutine(alexId, routine.id, { ...input, revision: 0 })).rejects.toMatchObject({ status: 401 })
    await expect(duplicateRoutine(alexId, routine.id)).rejects.toMatchObject({ status: 401 })
    expect(await WorkoutRoutineModel.countDocuments({ userId: alexId })).toBe(0)
  })

  it('writes racing an account deletion leave no routine behind', async () => {
    const alex = await registered()
    const alexId = await userIdOf()
    const routine = await create(alex)
    const writes = [
      alex.post(PATH, routineBody({ name: 'Race' })),
      alex.put(`${PATH}/${routine.id}`, { revision: 0, name: 'Racing', exercises: asRequest(routine) }),
      alex.post(`${PATH}/${routine.id}/duplicate`),
    ]
    const deletion = alex.request('DELETE', '/api/users/me', { json: { password: PASSWORD } })
    await Promise.all(writes)
    expect((await deletion).status).toBe(204)
    expect(await WorkoutRoutineModel.countDocuments({ userId: alexId })).toBe(0)
  })

  it('a GuardedWriteError is a server bug: 500', async () => {
    const alex = await registered()
    const routine = await create(alex)
    vi.spyOn(WorkoutRoutineModel.prototype, 'save').mockRejectedValueOnce(new GuardedWriteError('Routine exercises'))
    const response = await alex.put<ErrorBody>(`${PATH}/${routine.id}`, { revision: 0, name: 'Changed', exercises: asRequest(routine) })
    expect(response.status).toBe(500)
    expect(response.body.error.code).toBe('INTERNAL_ERROR')
  })

  it("model validation errors are 400 VALIDATION_FAILED with the FIT-31 messages and no echoed values", async () => {
    const alex = await registered()
    const routine = await create(alex)
    const invalid = new mongoose.Error.ValidationError()
    invalid.addError('exercises.0.name', new mongoose.Error.ValidatorError({ path: 'exercises.0.name', message: 'exercises.0.name: cannot change once recorded' }))
    invalid.addError('exercises.0.notes', new mongoose.Error.ValidatorError({ path: 'exercises.0.notes', message: '`secret-value` is invalid' }))
    vi.spyOn(WorkoutRoutineModel.prototype, 'save').mockRejectedValueOnce(invalid)
    const response = await alex.put<ErrorBody>(`${PATH}/${routine.id}`, { revision: 0, name: 'Changed', exercises: asRequest(routine) })
    expect(response.status).toBe(400)
    expect(response.body.error.fields).toEqual({ 'exercises.0.name': expect.stringContaining('new item'), 'exercises.0.notes': 'Check this field.' })
    expect(JSON.stringify(response.body)).not.toContain('secret-value')
  })
})

describe('payload size', () => {
  const NOTE_CHARACTERS = ['一', '💪', '"', '\\', '\n', 'é'] as const

  /** The largest routine request the API accepts, with every string at its longest. */
  function largestRequest(note: string, customIds: string[]) {
    let setCount = 0
    return {
      name: '一'.repeat(WORKOUT_LIMITS.nameMaxLength),
      exercises: Array.from({ length: WORKOUT_LIMITS.exercisesPerWorkout }, (_, e) => {
        const sets = Math.min(WORKOUT_LIMITS.setsPerExercise, WORKOUT_LIMITS.setsPerWorkout - setCount - (WORKOUT_LIMITS.exercisesPerWorkout - e - 1))
        setCount += sets
        return {
          itemId: `${'i'.repeat(32)}${String(e).padStart(4, '0')}`,
          source: 'custom',
          exerciseId: customIds[e % customIds.length]!,
          restSeconds: 600,
          notes: note,
          sets: Array.from({ length: sets }, (_, s) => ({ setId: `${'s'.repeat(30)}${String(e).padStart(3, '0')}${String(s).padStart(3, '0')}`, type: 'warmup', reps: 100, weightKg: 999.75 })),
        }
      }),
    }
  }
  /** Every non-ASCII character as a \uXXXX escape: valid JSON, up to twice as many bytes. */
  const escapeAll = (json: string) => json.replace(/[\u0080-￿]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`)

  it.each(NOTE_CHARACTERS)('the largest routine fits the %j worst case, raw and fully \\u-escaped, and is accepted', async (character) => {
    const alex = await registered()
    const customIds = [(await customExercise(alex)).id]
    const note = character.repeat(WORKOUT_LIMITS.notesMaxLength / character.length)
    expect(note.length).toBe(WORKOUT_LIMITS.notesMaxLength)
    const request = largestRequest(note, customIds)
    expect(request.exercises.reduce((sum, entry) => sum + entry.sets.length, 0)).toBe(WORKOUT_LIMITS.setsPerWorkout)

    const raw = JSON.stringify(request)
    const escaped = escapeAll(raw)
    expect(JSON.parse(escaped)).toEqual(request)
    // eslint-disable-next-line no-console -- the measured sizes are reported on purpose (as in workout-sizes.test.ts)
    console.info(`[sizes] FIT-34 routine request (${JSON.stringify(character)} notes): ${Buffer.byteLength(raw)} B raw, ${Buffer.byteLength(escaped)} B escaped (limit ${BODY_LIMIT_BYTES} B)`)
    expect(Buffer.byteLength(escaped)).toBeLessThan(BODY_LIMIT_BYTES)
    expect(Buffer.byteLength(raw)).toBeLessThanOrEqual(Buffer.byteLength(escaped))

    const created = await alex.request<Routine>('POST', PATH, { rawBody: escaped, headers: { 'Content-Type': 'application/json' } })
    expect(created.status, JSON.stringify(created.body).slice(0, 300)).toBe(201)
    expect(created.body.exercises[0]!.notes).toBe(note)
    const replaced = await alex.request<Routine>('PUT', `${PATH}/${created.body.id}`, { rawBody: escapeAll(JSON.stringify({ ...request, revision: 0, name: 'x' })), headers: { 'Content-Type': 'application/json' } })
    expect(replaced.status).toBe(200)
  })

  it('a body over the limit is refused with 413 before any work', async () => {
    const alex = await registered()
    const oversized = JSON.stringify({ ...routineBody(), name: 'x'.repeat(BODY_LIMIT_BYTES) })
    const response = await alex.request<ErrorBody>('POST', PATH, { rawBody: oversized, headers: { 'Content-Type': 'application/json' } })
    expect(response.status).toBe(413)
    expect(response.body.error.code).toBe('PAYLOAD_TOO_LARGE')
    expect(await WorkoutRoutineModel.countDocuments()).toBe(0)
  })
})
