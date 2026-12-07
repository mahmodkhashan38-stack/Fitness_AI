import { Types } from 'mongoose'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { CustomExerciseModel } from '../src/models/custom-exercise.js'
import { UserModel } from '../src/models/user.js'
import { WorkoutRoutineModel } from '../src/models/workout-routine.js'
import { WorkoutSessionModel } from '../src/models/workout-session.js'
import { parseAutosave, parseExerciseKeys, parseStart } from '../src/workouts/session-validation.js'
import { WORKOUT_LIMITS } from '../src/workouts/rules.js'
import { createClient, validProfile, validRegistration, type TestClient } from './support/client.js'
import { startTestDatabase } from './support/mongo.js'
import { at, sessionData, sessionExercise, T0 } from './support/workouts.js'
import { startTestApp, type RunningServer } from './helpers.js'

const generous = { windowMs: 60_000, limit: 10_000 }
const PATH = '/api/users/me/workout-sessions'
const ROUTINES = '/api/users/me/workout-routines'
const BENCH = 'chest.barbell-bench-press'
const CURL = 'biceps.dumbbell-curl'

let db: Awaited<ReturnType<typeof startTestDatabase>>
let running: RunningServer

beforeAll(async () => {
  db = await startTestDatabase()
  running = await startTestApp({
    authRateLimits: { register: generous, loginPerIp: generous, loginPerEmail: generous },
    rateLimit: generous,
    sessionWriteLimit: generous,
  })
})
afterAll(async () => {
  await running.close()
  await db.stop()
})
afterEach(async () => {
  await db.clear()
})

interface Set {
  setId: string
  type: string
  planned?: { reps?: number; minReps: number; maxReps: number; weightKg?: number }
  weightKg?: number
  reps?: number
  startedAt?: string
  endedAt?: string
  restTargetSeconds?: number
  corrected: boolean
}
interface Exercise {
  itemId: string
  source: string
  exerciseId: string
  exerciseKey: string
  name: string
  loadType: string
  loading: string
  restSeconds: number
  notes?: string
  sets: Set[]
  summary?: Record<string, number | null>
}
interface Session {
  id: string
  routineId: string | null
  routineName: string
  status: string
  revision: number
  startedAt: string
  finishedAt?: string
  exercises: Exercise[]
  restTimer?: Record<string, unknown>
  summary?: Record<string, number>
  updatedAt: string
}
interface Context {
  exerciseKey: string
  previous: { sessionId: string; startedAt: string; sets: { type: string; weightKg?: number; reps: number }[] } | null
  records: { recordKey: string; maxWeightKg: number | null; bestE1rmKg: number | null; maxReps: number | null }[]
}
interface Response {
  session: Session
  context: Context[]
  serverNow: string
}
type ErrorBody = { error: { code: string; fields?: Record<string, string>; current?: Session } }

let keys = 0
const startKey = () => `start-key-${(keys += 1)}-${new Types.ObjectId().toString()}`
let ids = 0
const id = (prefix: string) => `${prefix}-${(ids += 1)}`

async function registered(email = 'alex@example.com'): Promise<TestClient> {
  const client = createClient(running.url)
  expect((await client.post('/api/auth/register', validRegistration({ email, profile: validProfile() }))).status).toBe(201)
  return client
}
const userIdOf = async (email = 'alex@example.com') => (await UserModel.findOne({ email }).lean())!._id

async function routine(client: TestClient, exercises?: unknown[]) {
  const body = {
    name: 'Push Day',
    exercises: exercises ?? [
      {
        itemId: id('i'),
        source: 'catalog',
        exerciseId: BENCH,
        restSeconds: 90,
        notes: 'Pause on the chest',
        sets: [
          { setId: id('s'), type: 'warmup', reps: 12, weightKg: 40 },
          { setId: id('s'), type: 'normal', reps: 8, weightKg: 60 },
        ],
      },
      { itemId: id('i'), source: 'catalog', exerciseId: CURL, restSeconds: 60, sets: [{ setId: id('s'), type: 'normal', minReps: 8, maxReps: 12 }] },
    ],
  }
  const response = await client.post<{ id: string; revision: number; updatedAt: string; exercises: unknown[] }>(ROUTINES, body)
  expect(response.status, JSON.stringify(response.body)).toBe(201)
  return response.body
}

const startBody = (routineId: string | null, overrides: Record<string, unknown> = {}) => ({
  routineId,
  startKey: startKey(),
  clientStartedAt: new Date().toISOString(),
  timeZone: 'Asia/Jerusalem',
  ...overrides,
})

async function start(client: TestClient, routineId: string | null, overrides: Record<string, unknown> = {}) {
  const response = await client.post<Response>(PATH, startBody(routineId, overrides))
  expect(response.status, JSON.stringify(response.body)).toBe(201)
  return response.body
}

/** What the app sends back: no metadata, planned targets, corrected flags or summaries. */
const asAutosave = (session: Session, change: (exercises: Record<string, unknown>[]) => void = () => {}) => {
  const exercises = session.exercises.map(({ itemId, source, exerciseId, restSeconds, notes, sets }) => ({
    itemId,
    source,
    exerciseId,
    restSeconds,
    ...(notes ? { notes } : {}),
    sets: sets.map(({ setId, type, weightKg, reps, startedAt, endedAt, restTargetSeconds }) => ({ setId, type, weightKg, reps, startedAt, endedAt, restTargetSeconds })),
  }))
  change(exercises)
  return { revision: session.revision, exercises, restTimer: session.restTimer ?? null }
}
type SetRequest = { setId: string; type: string; weightKg?: number | null; reps?: number | null; startedAt?: string | null; endedAt?: string | null; restTargetSeconds?: number }
const setsOf = (exercises: Record<string, unknown>[], e: number) => exercises[e]!.sets as SetRequest[]

/** A session started six hours ago (so set times can lie in the past), stored directly. */
async function oldSession(userId: Types.ObjectId, overrides: Parameters<typeof sessionData>[1] = {}) {
  const doc = await WorkoutSessionModel.create(
    sessionData(userId, {
      exercises: [
        sessionExercise(
          [
            { setId: id('s'), type: 'normal', planned: { reps: 8, minReps: 8, maxReps: 8, weightKg: 60 }, corrected: false },
            { setId: id('s'), type: 'normal', planned: { minReps: 6, maxReps: 10 }, corrected: false },
          ],
          { itemId: id('i') },
        ),
      ],
      ...overrides,
    }),
  )
  return doc._id.toString()
}
const read = async (client: TestClient, sessionId: string) => (await client.get<Response>(`${PATH}/${sessionId}`)).body.session

describe('request validation (units)', () => {
  it('refuses metadata, planned targets, corrected flags and every other unknown field', () => {
    const base = { revision: 0, restTimer: null, exercises: [{ itemId: 'a', source: 'catalog', exerciseId: BENCH, restSeconds: 90, sets: [] as unknown[] }] }
    expect(parseAutosave(base).exercises).toHaveLength(1)
    for (const key of ['name', 'loadType', 'loading', 'muscleGroup', 'equipment', 'exerciseKey', 'summary']) {
      expect(() => parseAutosave({ ...base, exercises: [{ ...base.exercises[0], [key]: 'x' }] }), key).toThrow(/Unexpected field/)
    }
    for (const key of ['planned', 'corrected']) {
      expect(() => parseAutosave({ ...base, exercises: [{ ...base.exercises[0], sets: [{ setId: 's', type: 'normal', [key]: true }] }] }), key).toThrow(/Unexpected field/)
    }
    expect(() => parseAutosave({ ...base, summary: {} })).toThrow(/Unexpected field/)
  })

  it('needs a revision, valid times and allowed values', () => {
    const set = (overrides: Record<string, unknown>) => ({ revision: 0, restTimer: null, exercises: [{ itemId: 'a', source: 'catalog', exerciseId: BENCH, restSeconds: 90, sets: [{ setId: 's', type: 'normal', ...overrides }] }] })
    const fields = (body: unknown) => {
      try {
        parseAutosave(body)
        return {}
      } catch (error) {
        return (error as { fields?: Record<string, string> }).fields ?? {}
      }
    }
    expect(Object.keys(fields({ exercises: [], restTimer: null }))).toEqual(['revision'])
    expect(Object.keys(fields(set({ startedAt: 'yesterday' })))).toEqual(['exercises.0.sets.0.startedAt'])
    expect(Object.keys(fields(set({ endedAt: '2026-11-28T10:00:00' })))).toEqual(['exercises.0.sets.0.endedAt'])
    expect(Object.keys(fields(set({ reps: 101 })))).toEqual(['exercises.0.sets.0.reps'])
    expect(Object.keys(fields(set({ reps: 2.5 })))).toEqual(['exercises.0.sets.0.reps'])
    expect(Object.keys(fields(set({ weightKg: 60.1 })))).toEqual(['exercises.0.sets.0.weightKg'])
    expect(fields(set({ reps: 0, weightKg: null, startedAt: null }))).toEqual({})
    const timer = { afterSetId: 's', startedAt: new Date().toISOString(), targetSeconds: 90, adjustSeconds: 7, pausedMs: 0 }
    expect(Object.keys(fields({ revision: 0, exercises: [], restTimer: timer }))).toEqual(['restTimer.adjustSeconds'])
  })

  it('allows at most 30 exercises, 20 sets each and 150 sets in total', () => {
    const item = (sets: number, e: number) => ({ itemId: `i${e}`, source: 'catalog', exerciseId: BENCH, restSeconds: 90, sets: Array.from({ length: sets }, (_, s) => ({ setId: `s${e}-${s}`, type: 'normal' })) })
    expect(() => parseAutosave({ revision: 0, restTimer: null, exercises: Array.from({ length: 30 }, (_, e) => item(5, e)) })).not.toThrow()
    expect(() => parseAutosave({ revision: 0, restTimer: null, exercises: Array.from({ length: 31 }, (_, e) => item(0, e)) })).toThrow()
    expect(() => parseAutosave({ revision: 0, restTimer: null, exercises: [item(21, 0)] })).toThrow()
    expect(() => parseAutosave({ revision: 0, restTimer: null, exercises: Array.from({ length: 30 }, (_, e) => item(e === 0 ? 6 : 5, e)) })).toThrow()
  })

  it('checks the start body and exercise keys', () => {
    const body = { routineId: null, startKey: 'k'.repeat(16), clientStartedAt: new Date().toISOString(), timeZone: 'UTC' }
    expect(parseStart(body).routineId).toBeNull()
    expect(() => parseStart({ ...body, startKey: 'short' })).toThrow()
    expect(() => parseStart({ ...body, timeZone: 'Mars/Olympus' })).toThrow()
    expect(() => parseStart({ ...body, routineId: 'abc' })).toThrow()
    expect(() => parseStart({ ...body, userId: 'x' })).toThrow(/Unexpected field/)
    expect(parseExerciseKeys(`catalog:${BENCH},catalog:${BENCH}`)).toEqual([`catalog:${BENCH}`])
    expect(() => parseExerciseKeys('catalog:Bad Id')).toThrow()
    expect(() => parseExerciseKeys('other:x')).toThrow()
    expect(() => parseExerciseKeys(Array.from({ length: 31 }, (_, n) => `custom:${new Types.ObjectId().toString()}${n}`.slice(0, 31)).join(','))).toThrow()
  })
})

describe('starting a workout', () => {
  it('copies the routine (exact reps and legacy ranges as planned targets) and never changes it', async () => {
    const alex = await registered()
    const plan = await routine(alex)
    const before = await WorkoutRoutineModel.findById(plan.id).lean()
    const { session, context, serverNow } = await start(alex, plan.id)

    expect(session).toMatchObject({ routineId: plan.id, routineName: 'Push Day', status: 'active', revision: 0 })
    expect(Math.abs(Date.parse(serverNow) - Date.now())).toBeLessThan(5_000)
    expect(session.exercises.map((exercise) => [exercise.exerciseKey, exercise.name, exercise.loading, exercise.restSeconds, exercise.notes ?? null])).toEqual([
      [`catalog:${BENCH}`, 'Barbell Bench Press', 'bilateral', 90, 'Pause on the chest'],
      [`catalog:${CURL}`, 'Dumbbell Curl', 'paired', 60, null],
    ])
    expect(session.exercises.flatMap((exercise) => exercise.sets.map((set) => set.planned))).toEqual([
      { reps: 12, minReps: 12, maxReps: 12, weightKg: 40 },
      { reps: 8, minReps: 8, maxReps: 8, weightKg: 60 },
      { minReps: 8, maxReps: 12 },
    ])
    // Fresh ids: the workout is independent of the routine.
    const routineIds = new Set((plan.exercises as { itemId: string; sets: { setId: string }[] }[]).flatMap((item) => [item.itemId, ...item.sets.map((set) => set.setId)]))
    expect(session.exercises.flatMap((exercise) => [exercise.itemId, ...exercise.sets.map((set) => set.setId)]).some((value) => routineIds.has(value))).toBe(false)
    expect(context.map((entry) => [entry.exerciseKey, entry.previous, entry.records])).toEqual([
      [`catalog:${BENCH}`, null, []],
      [`catalog:${CURL}`, null, []],
    ])
    expect(await WorkoutRoutineModel.findById(plan.id).lean()).toEqual(before)
  })

  it('the same start key returns the same workout; another start while one is active is 409 with it', async () => {
    const alex = await registered()
    const plan = await routine(alex)
    const body = startBody(plan.id)
    const first = await alex.post<Response>(PATH, body)
    const again = await alex.post<Response>(PATH, body)
    expect([first.status, again.status]).toEqual([201, 200])
    expect(again.body.session.id).toBe(first.body.session.id)
    const other = await alex.post<ErrorBody>(PATH, startBody(plan.id))
    expect(other.status).toBe(409)
    expect(other.body.error.code).toBe('ACTIVE_SESSION_EXISTS')
    expect(other.body.error.current?.id).toBe(first.body.session.id)
  })

  it('20 simultaneous starts with different keys create exactly one workout; repeated keys share it', async () => {
    const alex = await registered()
    const plan = await routine(alex)
    const results = await Promise.all(Array.from({ length: 20 }, () => alex.post<Response & ErrorBody>(PATH, startBody(plan.id))))
    expect(results.filter((result) => result.status === 201)).toHaveLength(1)
    expect(results.filter((result) => result.status === 409).every((result) => result.body.error.code === 'ACTIVE_SESSION_EXISTS')).toBe(true)
    expect(await WorkoutSessionModel.countDocuments({})).toBe(1)

    await WorkoutSessionModel.deleteMany({})
    const body = startBody(plan.id)
    const repeated = await Promise.all(Array.from({ length: 10 }, () => alex.post<Response>(PATH, body)))
    expect(new Set(repeated.map((result) => result.body.session.id)).size).toBe(1)
    expect(repeated.every((result) => result.status === 201 || result.status === 200)).toBe(true)
    expect(await WorkoutSessionModel.countDocuments({})).toBe(1)
  })

  it('keeps the client start time within 2 minutes of the server, otherwise uses the server time', async () => {
    const alex = await registered()
    const close = new Date(Date.now() - 90_000).toISOString()
    const near = await start(alex, null, { clientStartedAt: close })
    expect(near.session.startedAt).toBe(close)
    await alex.delete(`${PATH}/${near.session.id}`)
    const skewed = await start(alex, null, { clientStartedAt: new Date(Date.now() - 10 * 60_000).toISOString() })
    expect(Math.abs(Date.parse(skewed.session.startedAt) - Date.parse(skewed.serverNow))).toBeLessThan(1_000)
  })

  it('starts an empty workout; another user’s or a missing routine is 404', async () => {
    const alex = await registered()
    const empty = await start(alex, null)
    expect(empty.session).toMatchObject({ routineId: null, routineName: 'Workout', exercises: [] })
    await alex.delete(`${PATH}/${empty.session.id}`)
    const sam = await registered('sam@example.com')
    const samsPlan = await routine(sam)
    const foreign = await alex.post<ErrorBody>(PATH, startBody(samsPlan.id))
    expect([foreign.status, foreign.body.error.code]).toEqual([404, 'ROUTINE_NOT_FOUND'])
    expect((await alex.post<ErrorBody>(PATH, startBody(new Types.ObjectId().toString()))).status).toBe(404)
  })

  it('custom exercises use their current metadata, or the routine snapshot (the routine’s copy) once deleted; a vanished catalog exercise is 409', async () => {
    const alex = await registered()
    const custom = (await alex.post<{ id: string }>('/api/users/me/custom-exercises', { name: 'Cable Fly', muscleGroup: 'chest', equipment: 'cable', loadType: 'external', loading: 'paired' })).body
    const plan = await routine(alex, [{ itemId: id('i'), source: 'custom', exerciseId: custom.id, restSeconds: 60, sets: [{ setId: id('s'), type: 'normal', reps: 12 }] }])
    await CustomExerciseModel.findById(custom.id).then((doc) => doc!.set('name', 'Low Cable Fly').save())
    const renamed = await start(alex, plan.id)
    expect(renamed.session.exercises[0]!.name).toBe('Low Cable Fly')
    await alex.delete(`${PATH}/${renamed.session.id}`)
    await CustomExerciseModel.deleteOne({ _id: custom.id })
    const deleted = await start(alex, plan.id)
    expect(deleted.session.exercises[0]).toMatchObject({ name: 'Cable Fly', source: 'custom', exerciseId: custom.id })
    await alex.delete(`${PATH}/${deleted.session.id}`)

    const userId = await userIdOf()
    const now = new Date()
    const { insertedId } = await WorkoutRoutineModel.collection.insertOne({
      userId,
      name: 'Old',
      revision: 0,
      exercises: [{ itemId: 'gone', source: 'catalog', exerciseId: 'chest.retired-press', name: 'Retired Press', loadType: 'external', loading: 'bilateral', restSeconds: 90, sets: [{ setId: 's', type: 'normal', minReps: 5, maxReps: 5 }] }],
      createdAt: now,
      updatedAt: now,
    })
    const gone = await alex.post<ErrorBody>(PATH, startBody(insertedId.toString()))
    expect([gone.status, gone.body.error.code]).toEqual([409, 'ROUTINE_EXERCISE_UNAVAILABLE'])
    expect(await WorkoutSessionModel.countDocuments({ status: 'active' })).toBe(0)
  })
})

describe('reading', () => {
  it('GET /active is 204 without a workout and the workout with its context otherwise', async () => {
    const alex = await registered()
    expect((await alex.get(`${PATH}/active`)).status).toBe(204)
    const started = await start(alex, null)
    const active = await alex.get<Response>(`${PATH}/active`)
    expect(active.status).toBe(200)
    expect(active.body.session.id).toBe(started.session.id)
  })

  it('needs a session; another user’s workout is 404 for every operation and is never changed', async () => {
    expect((await createClient(running.url).get(`${PATH}/active`)).status).toBe(401)
    const alex = await registered()
    const started = await start(alex, null)
    const sam = await registered('sam@example.com')
    const path = `${PATH}/${started.session.id}`
    expect((await sam.get(path)).status).toBe(404)
    expect((await sam.put(path, { revision: 0, exercises: [], restTimer: null })).status).toBe(404)
    expect((await sam.post(`${path}/complete`, { revision: 0, finishedAt: new Date().toISOString() })).status).toBe(404)
    expect((await sam.delete(path)).status).toBe(404)
    expect((await sam.get(`${PATH}/not-an-id`)).status).toBe(404)
    expect((await read(alex, started.session.id)).revision).toBe(0)
  })
})

describe('autosave', () => {
  it('records sets and the rest countdown, keeps planned targets, and a save without changes keeps the revision', async () => {
    const alex = await registered()
    const sessionId = await oldSession(await userIdOf())
    const session = await read(alex, sessionId)
    const body = asAutosave(session, (exercises) => {
      const sets = setsOf(exercises, 0)
      Object.assign(sets[0]!, { weightKg: 60, reps: 8, startedAt: at(1).toISOString(), endedAt: at(2).toISOString(), restTargetSeconds: 90 })
      Object.assign(sets[1]!, { weightKg: 60, startedAt: at(4).toISOString() })
    })
    body.restTimer = { afterSetId: session.exercises[0]!.sets[0]!.setId, startedAt: at(2).toISOString(), targetSeconds: 90, adjustSeconds: 15, pausedMs: 0, dismissedAt: at(4).toISOString() }
    const saved = await alex.put<{ revision: number; serverNow: string }>(`${PATH}/${sessionId}`, body)
    expect(saved.status, JSON.stringify(saved.body)).toBe(200)
    expect(saved.body.revision).toBe(1)

    const stored = await read(alex, sessionId)
    expect(stored.exercises[0]!.sets.map((set) => [set.planned, set.reps ?? null, set.endedAt ?? null, set.corrected])).toEqual([
      [{ reps: 8, minReps: 8, maxReps: 8, weightKg: 60 }, 8, at(2).toISOString(), false],
      [{ minReps: 6, maxReps: 10 }, null, null, false],
    ])
    expect(stored.restTimer).toMatchObject({ adjustSeconds: 15, dismissedAt: at(4).toISOString() })
    const unchanged = await alex.put<{ revision: number }>(`${PATH}/${sessionId}`, { ...asAutosave(stored) })
    expect(unchanged.body.revision).toBe(1)
  })

  it('a stale revision is 409 with the server copy; two saves from one revision: exactly one wins', async () => {
    const alex = await registered()
    const sessionId = await oldSession(await userIdOf())
    const session = await read(alex, sessionId)
    const results = await Promise.all(
      [1, 2].map((n) => alex.put<ErrorBody>(`${PATH}/${sessionId}`, asAutosave(session, (exercises) => Object.assign(setsOf(exercises, 0)[0]!, { reps: n, endedAt: at(n).toISOString() })))),
    )
    expect(results.map((result) => result.status).sort()).toEqual([200, 409])
    const lost = results.find((result) => result.status === 409)!
    expect(lost.body.error.code).toBe('SESSION_REVISION_CONFLICT')
    expect(lost.body.error.current?.revision).toBe(1)
  })

  it('marks a corrected recorded set (values, type or times, FIT-52); a running set can be cancelled but not moved', async () => {
    const alex = await registered()
    const sessionId = await oldSession(await userIdOf())
    let session = await read(alex, sessionId)
    const save = async (change: (exercises: Record<string, unknown>[]) => void) => alex.put<ErrorBody & { revision: number }>(`${PATH}/${sessionId}`, asAutosave(session, change))
    expect((await save((exercises) => Object.assign(setsOf(exercises, 0)[0]!, { weightKg: 60, reps: 8, startedAt: at(1).toISOString(), endedAt: at(2).toISOString() }))).status).toBe(200)
    session = await read(alex, sessionId)
    // Recording a set during the workout is not a correction.
    expect(session.exercises[0]!.sets[0]!.corrected).toBe(false)

    // A recorded set's time can be corrected; the timeline rules still apply to the new time.
    expect((await save((exercises) => Object.assign(setsOf(exercises, 0)[0]!, { endedAt: at(3).toISOString() }))).status).toBe(200)
    session = await read(alex, sessionId)
    expect(session.exercises[0]!.sets[0]).toMatchObject({ endedAt: at(3).toISOString(), corrected: true })
    const backwards = await save((exercises) => Object.assign(setsOf(exercises, 0)[0]!, { endedAt: at(0.5).toISOString() }))
    expect([backwards.status, Object.keys(backwards.body.error.fields ?? {})]).toEqual([400, ['exercises.0.sets.0.endedAt']])
    const future = await save((exercises) => Object.assign(setsOf(exercises, 0)[0]!, { endedAt: new Date(Date.now() + 60 * 60_000).toISOString() }))
    expect([future.status, Object.keys(future.body.error.fields ?? {})]).toEqual([400, ['exercises.0.sets.0.endedAt', 'exercises.0.sets.0']])

    expect((await save((exercises) => Object.assign(setsOf(exercises, 0)[0]!, { reps: 7, type: 'warmup' }))).status).toBe(200)
    session = await read(alex, sessionId)
    expect(session.exercises[0]!.sets[0]).toMatchObject({ reps: 7, type: 'warmup', corrected: true })

    expect((await save((exercises) => Object.assign(setsOf(exercises, 0)[1]!, { startedAt: at(5).toISOString() }))).status).toBe(200)
    session = await read(alex, sessionId)
    const shifted = await save((exercises) => Object.assign(setsOf(exercises, 0)[1]!, { startedAt: at(6).toISOString() }))
    expect(Object.keys(shifted.body.error.fields ?? {})).toEqual(['exercises.0.sets.1.startedAt'])
    expect((await save((exercises) => Object.assign(setsOf(exercises, 0)[1]!, { startedAt: null }))).status).toBe(200)
    session = await read(alex, sessionId)
    expect(session.exercises[0]!.sets[1]).toMatchObject({ corrected: false })
    expect(session.exercises[0]!.sets[1]!.startedAt).toBeUndefined()
  })

  it('applies the timeline rules: one running set, no overlaps, at most 60 minutes, nothing in the future', async () => {
    const alex = await registered()
    const sessionId = await oldSession(await userIdOf())
    const session = await read(alex, sessionId)
    const attempt = async (first: Partial<SetRequest>, second: Partial<SetRequest>) => {
      const response = await alex.put<ErrorBody>(
        `${PATH}/${sessionId}`,
        asAutosave(session, (exercises) => {
          Object.assign(setsOf(exercises, 0)[0]!, first)
          Object.assign(setsOf(exercises, 0)[1]!, second)
        }),
      )
      return [response.status, response.body.error?.fields ?? {}] as const
    }
    const [twoRunning, twoFields] = await attempt({ startedAt: at(1).toISOString() }, { startedAt: at(2).toISOString() })
    expect([twoRunning, twoFields]).toEqual([400, { 'exercises.0.sets.1': 'Another set is already running.' }])
    const [overlap] = await attempt({ startedAt: at(1).toISOString(), endedAt: at(3).toISOString(), reps: 5 }, { startedAt: at(2).toISOString(), endedAt: at(4).toISOString(), reps: 5 })
    expect(overlap).toBe(400)
    const [long, longFields] = await attempt({ startedAt: at(1).toISOString(), endedAt: at(62).toISOString(), reps: 5 }, {})
    expect([long, longFields]).toEqual([400, { 'exercises.0.sets.0': 'The set is longer than 60 minutes.' }])
    const [future] = await attempt({ endedAt: new Date(Date.now() + 5 * 60_000).toISOString(), reps: 5 }, {})
    expect(future).toBe(400)
    const [noReps, noRepsFields] = await attempt({ endedAt: at(2).toISOString() }, {})
    expect([noReps, noRepsFields]).toEqual([400, { 'exercises.0.sets.0.reps': 'Is required for a completed set.' }])
    expect((await read(alex, sessionId)).revision).toBe(0)
  })

  it('adds exercises with server-built metadata, keeps reordered items and refuses reusing an itemId for another exercise', async () => {
    const alex = await registered()
    const sessionId = await oldSession(await userIdOf())
    let session = await read(alex, sessionId)
    const added = await alex.put<ErrorBody>(
      `${PATH}/${sessionId}`,
      asAutosave(session, (exercises) => exercises.unshift({ itemId: 'added', source: 'catalog', exerciseId: CURL, restSeconds: 60, sets: [{ setId: 'new-set', type: 'normal' }] })),
    )
    expect(added.status, JSON.stringify(added.body)).toBe(200)
    session = await read(alex, sessionId)
    expect(session.exercises.map((exercise) => [exercise.itemId, exercise.name, exercise.loading])).toEqual([
      ['added', 'Dumbbell Curl', 'paired'],
      [session.exercises[1]!.itemId, 'Barbell Bench Press', 'bilateral'],
    ])
    expect(session.exercises[0]!.sets[0]!.planned).toBeUndefined()

    const reused = await alex.put<ErrorBody>(`${PATH}/${sessionId}`, asAutosave(session, (exercises) => Object.assign(exercises[0]!, { exerciseId: BENCH })))
    expect([reused.status, reused.body.error.fields]).toEqual([400, { 'exercises.0.exerciseId': 'This item already holds another exercise. Add it as a new item.' }])

    // Replacing: a new item for another exercise; its unfinished sets keep their ids (and planned targets).
    const replaced = await alex.put<ErrorBody>(
      `${PATH}/${sessionId}`,
      asAutosave(session, (exercises) => exercises.splice(1, 1, { ...exercises[1]!, itemId: 'replacement', exerciseId: 'chest.flat-dumbbell-press' })),
    )
    expect(replaced.status, JSON.stringify(replaced.body)).toBe(200)
    session = await read(alex, sessionId)
    expect(session.exercises[1]).toMatchObject({ itemId: 'replacement', name: 'Flat Dumbbell Press', loading: 'paired' })
    expect(session.exercises[1]!.sets[0]!.planned).toEqual({ reps: 8, minReps: 8, maxReps: 8, weightKg: 60 })

    const sam = await registered('sam@example.com')
    const samsExercise = (await sam.post<{ id: string }>('/api/users/me/custom-exercises', { name: 'Secret Lift', loadType: 'external', loading: 'bilateral' })).body
    const foreign = await alex.put<ErrorBody>(
      `${PATH}/${sessionId}`,
      asAutosave(session, (exercises) => exercises.push({ itemId: 'foreign', source: 'custom', exerciseId: samsExercise.id, restSeconds: 60, sets: [] })),
    )
    expect(foreign.status).toBe(400)
  })

  it('a finished workout can’t be autosaved (409 SESSION_COMPLETED)', async () => {
    const alex = await registered()
    const started = await start(alex, null)
    expect((await alex.post(`${PATH}/${started.session.id}/complete`, { revision: 0, finishedAt: new Date().toISOString() })).status).toBe(200)
    const late = await alex.put<ErrorBody>(`${PATH}/${started.session.id}`, asAutosave(started.session))
    expect([late.status, late.body.error.code, late.body.error.current?.status]).toEqual([409, 'SESSION_COMPLETED', 'completed'])
  })
})

describe('completing and discarding', () => {
  async function doneWorkout(alex: TestClient) {
    const plan = await routine(alex)
    const userId = await userIdOf()
    const routineDoc = await WorkoutRoutineModel.findById(plan.id).lean()
    const sessionId = await oldSession(userId, {
      routineId: new Types.ObjectId(plan.id),
      routineName: 'Push Day',
      exercises: [
        sessionExercise(
          [
            { setId: id('s'), type: 'warmup', weightKg: 40, reps: 12, startedAt: at(1), endedAt: at(2), corrected: false },
            { setId: id('s'), type: 'normal', weightKg: 60, reps: 8, startedAt: at(4), endedAt: at(5), corrected: false },
            { setId: id('s'), type: 'normal', weightKg: 62.5, reps: 6, endedAt: at(8), corrected: false },
          ],
          { itemId: id('i') },
        ),
        sessionExercise([{ setId: id('s'), type: 'normal', weightKg: 12, reps: 10, startedAt: at(10), endedAt: at(11), corrected: false }], {
          itemId: id('i'),
          exerciseId: CURL,
          name: 'Dumbbell Curl',
          loading: 'paired',
        }),
      ],
    })
    return { plan, routineDoc, sessionId }
  }

  it('calculates the summary on the server, clears the rest countdown and records only the routine’s last performed date', async () => {
    const alex = await registered()
    const { plan, routineDoc, sessionId } = await doneWorkout(alex)
    await WorkoutSessionModel.findById(sessionId).then((doc) => doc!.set('restTimer', { afterSetId: doc!.exercises[1]!.sets[0]!.setId, startedAt: at(11), targetSeconds: 60, adjustSeconds: 0, pausedMs: 0 }).save())
    const finishedAt = at(20).toISOString()
    const done = await alex.post<Response>(`${PATH}/${sessionId}/complete`, { revision: 0, finishedAt })
    expect(done.status, JSON.stringify(done.body)).toBe(200)
    const { session } = done.body
    expect(session).toMatchObject({ status: 'completed', finishedAt, revision: 1 })
    expect(session.restTimer).toBeUndefined()
    expect(session.summary).toEqual({
      durationMs: 20 * 60_000,
      activeSetMs: 3 * 60_000,
      restMs: 2 * 60_000,
      transitionMs: (1 + 2 + 9) * 60_000,
      unattributedMs: 3 * 60_000,
      completedSets: 3,
      warmupSets: 1,
      totalReps: 24,
      volumeKg: 60 * 8 + 62.5 * 6 + 12 * 10 * 2,
      untimedSets: 1,
    })
    const { activeSetMs, restMs, transitionMs, unattributedMs, durationMs } = session.summary!
    expect(activeSetMs! + restMs! + transitionMs! + unattributedMs!).toBe(durationMs)
    expect(session.exercises[1]!.summary).toMatchObject({ completedSets: 1, reps: 10, totalReps: 10, volumeKg: 240 })

    const after = await WorkoutRoutineModel.findById(plan.id).lean()
    expect(after!.lastPerformedAt?.toISOString()).toBe(T0.toISOString())
    expect({ ...after, lastPerformedAt: undefined }).toEqual({ ...routineDoc, lastPerformedAt: undefined })
  })

  it('completing again returns the same workout (also concurrently); a stale revision is 409', async () => {
    const alex = await registered()
    const { sessionId } = await doneWorkout(alex)
    expect((await alex.post<ErrorBody>(`${PATH}/${sessionId}/complete`, { revision: 7, finishedAt: at(20).toISOString() })).body.error.code).toBe('SESSION_REVISION_CONFLICT')
    const results = await Promise.all([1, 2, 3].map(() => alex.post<Response>(`${PATH}/${sessionId}/complete`, { revision: 0, finishedAt: at(20).toISOString() })))
    expect(results.map((result) => result.status)).toEqual([200, 200, 200])
    expect(new Set(results.map((result) => JSON.stringify(result.body.session))).size).toBe(1)
    expect(await WorkoutSessionModel.countDocuments({ status: 'completed' })).toBe(1)
  })

  it('refuses finishing with a running set, before the last set or in the future', async () => {
    const alex = await registered()
    const { sessionId } = await doneWorkout(alex)
    const finish = (finishedAt: Date) => alex.post<ErrorBody>(`${PATH}/${sessionId}/complete`, { revision: 0, finishedAt: finishedAt.toISOString() })
    expect((await finish(at(9))).body.error.fields).toEqual({ 'exercises.1.sets.0.endedAt': 'Is after the workout finished.' })
    expect((await finish(new Date(Date.now() + 10 * 60_000))).body.error.fields).toEqual({ finishedAt: 'Is outside the workout.' })
    await WorkoutSessionModel.findById(sessionId).then((doc) => {
      doc!.exercises[1]!.sets.push({ setId: 'running', type: 'normal', startedAt: at(12), corrected: false })
      return doc!.save()
    })
    const runningSet = await alex.post<ErrorBody>(`${PATH}/${sessionId}/complete`, { revision: 0, finishedAt: at(20).toISOString() })
    expect(runningSet.body.error.fields).toEqual({ 'exercises.1.sets.1': "A completed workout can't have a running set." })
  })

  it('discards an active workout once (then 404); a finished one is 409', async () => {
    const alex = await registered()
    const started = await start(alex, null)
    expect((await alex.delete(`${PATH}/${started.session.id}`)).status).toBe(204)
    expect((await alex.delete(`${PATH}/${started.session.id}`)).status).toBe(404)
    const again = await start(alex, null)
    await alex.post(`${PATH}/${again.session.id}/complete`, { revision: 0, finishedAt: new Date().toISOString() })
    expect((await alex.delete<ErrorBody>(`${PATH}/${again.session.id}`)).body.error.code).toBe('SESSION_COMPLETED')
  })
})

describe('previous performance and records', () => {
  it('returns the latest completed workout’s done sets and records over the whole history', async () => {
    const alex = await registered()
    const userId = await userIdOf()
    const completed = async (startedAt: Date, sets: { weightKg: number; reps: number }[]) => {
      const doc = await WorkoutSessionModel.create(
        sessionData(userId, {
          status: 'completed',
          startedAt,
          finishedAt: new Date(startedAt.getTime() + 30 * 60_000),
          exercises: [
            sessionExercise(
              [
                ...sets.map((set, n) => ({ setId: id('s'), type: 'normal' as const, ...set, endedAt: new Date(startedAt.getTime() + (n + 1) * 60_000), corrected: false })),
                { setId: id('s'), type: 'normal' as const, corrected: false },
              ],
              { itemId: id('i') },
            ),
          ],
        }),
      )
      return doc._id.toString()
    }
    await completed(new Date(T0.getTime() - 7 * 24 * 3600_000), [{ weightKg: 100, reps: 3 }])
    const latest = await completed(new Date(T0.getTime() - 2 * 24 * 3600_000), [
      { weightKg: 80, reps: 8 },
      { weightKg: 80, reps: 7 },
    ])
    const started = await start(alex, null)
    expect(started.context).toEqual([])
    const response = await alex.get<{ context: Context[] }>(`${PATH}/exercise-context?keys=catalog:${BENCH},catalog:${CURL}`)
    expect(response.status).toBe(200)
    const [bench, curl] = response.body.context
    expect(bench!.previous).toMatchObject({ sessionId: latest, sets: [{ type: 'normal', weightKg: 80, reps: 8 }, { type: 'normal', weightKg: 80, reps: 7 }] })
    expect(bench!.records).toEqual([
      { recordKey: `catalog:${BENCH}#external/bilateral`, exerciseKey: `catalog:${BENCH}`, loadType: 'external', loading: 'bilateral', maxWeightKg: 100, bestE1rmKg: 110, maxReps: 8, maxVolumeKg: 1200, maxTotalReps: 15 },
    ])
    expect(curl).toEqual({ exerciseKey: `catalog:${CURL}`, previous: null, records: [] })
    expect((await alex.get(`${PATH}/exercise-context?keys=nope`)).status).toBe(400)
    // Another user's history never shows.
    const sam = await registered('sam@example.com')
    expect((await sam.get<{ context: Context[] }>(`${PATH}/exercise-context?keys=catalog:${BENCH}`)).body.context[0]!.previous).toBeNull()
  })
})

describe('limits and payload size', () => {
  it('limits writes per user; reads are not limited', async () => {
    const limited = await startTestApp({ authRateLimits: { register: generous, loginPerIp: generous, loginPerEmail: generous }, rateLimit: generous, sessionWriteLimit: { windowMs: 60_000, limit: 3 } })
    try {
      const alex = createClient(limited.url)
      await alex.post('/api/auth/register', validRegistration({ profile: validProfile() }))
      const started = (await alex.post<Response>(PATH, startBody(null))).body
      const statuses: number[] = []
      for (let n = 0; n < 4; n += 1) statuses.push((await alex.put(`${PATH}/${started.session.id}`, asAutosave(started.session))).status)
      expect(statuses).toEqual([200, 200, 429, 429])
      expect((await alex.get(`${PATH}/active`)).status).toBe(200)
    } finally {
      await limited.close()
    }
  })

  it('accepts the largest autosave the app can send (150 done sets, longest notes and values) under the 100 KB body limit', async () => {
    const alex = await registered()
    const userId = await userIdOf()
    const notes = '€'.repeat(WORKOUT_LIMITS.notesMaxLength)
    const exercises = Array.from({ length: WORKOUT_LIMITS.exercisesPerWorkout }, (_, e) =>
      sessionExercise(
        Array.from({ length: 5 }, (_, s) => ({ setId: `set-${e}-${s}-${'x'.repeat(24)}`.slice(0, 36), type: 'normal' as const, planned: { reps: 100, minReps: 100, maxReps: 100, weightKg: 999.75 }, corrected: false })),
        { itemId: `item-${e}-${'y'.repeat(30)}`.slice(0, 36), notes, restSeconds: 600 },
      ),
    )
    const sessionId = (await WorkoutSessionModel.create(sessionData(userId, { startedAt: new Date(Date.now() - 11 * 3600_000), exercises })))._id.toString()
    const session = await read(alex, sessionId)
    let minute = 0
    const base = Date.parse(session.startedAt)
    const body = asAutosave(session, (items) => {
      for (const item of items) {
        for (const set of item.sets as SetRequest[]) {
          Object.assign(set, {
            weightKg: 999.75,
            reps: 100,
            startedAt: new Date(base + (minute += 1) * 60_000 + 123).toISOString(),
            endedAt: new Date(base + (minute += 1) * 60_000 + 456).toISOString(),
            restTargetSeconds: 600,
          })
        }
      }
    })
    const last = (body.exercises.at(-1)!.sets as SetRequest[]).at(-1)!
    body.restTimer = { afterSetId: last.setId, startedAt: last.endedAt!, targetSeconds: 600, adjustSeconds: -600, pausedAt: last.endedAt!, pausedMs: 999_999, dismissedAt: last.endedAt! }
    const bytes = Buffer.byteLength(JSON.stringify(body))
    expect(bytes).toBeLessThan(102_400)
    const saved = await alex.put(`${PATH}/${sessionId}`, body)
    expect(saved.status, JSON.stringify(saved.body).slice(0, 300)).toBe(200)
    // A realistic worst case (docs/workout-architecture.md, section 7), not a trivially small body.
    expect(bytes).toBeGreaterThan(55_000)
  })
})
