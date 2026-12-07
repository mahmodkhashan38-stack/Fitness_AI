import { Types } from 'mongoose'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { UserModel } from '../src/models/user.js'
import { WorkoutRoutineModel } from '../src/models/workout-routine.js'
import { WorkoutSessionModel, type SessionSet } from '../src/models/workout-session.js'
import { parseCompletedEdit } from '../src/workouts/session-validation.js'
import { createClient, validProfile, validRegistration, type TestClient } from './support/client.js'
import { startTestDatabase } from './support/mongo.js'
import { routineData, sessionData, sessionExercise } from './support/workouts.js'
import { startTestApp, type RunningServer } from './helpers.js'

/**
 * FIT-52: correcting workouts. A finished workout is changed with PUT …/:id?status=completed; the
 * summaries are recalculated on save, and history, records, progress, previous performance and
 * weekly analytics (read from them) follow. Over the HTTP API and a real database (replica set,
 * transactions).
 */
const generous = { windowMs: 60_000, limit: 10_000 }
const SESSIONS = '/api/users/me/workout-sessions'
const BENCH = 'chest.barbell-bench-press'
const BENCH_KEY = `catalog:${BENCH}`
const PUSH_UP = 'chest.push-up'
const ROW = 'back.one-arm-dumbbell-row'
const MIN = 60_000

let db: Awaited<ReturnType<typeof startTestDatabase>>
let running: RunningServer

beforeAll(async () => {
  db = await startTestDatabase()
  running = await startTestApp({ authRateLimits: { register: generous, loginPerIp: generous, loginPerEmail: generous }, rateLimit: generous, sessionWriteLimit: generous })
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
  type: 'normal' | 'warmup'
  planned?: Record<string, number>
  weightKg?: number
  reps?: number
  startedAt?: string
  endedAt?: string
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
  timeZone: string
  localStartDate: string
  exercises: Exercise[]
  summary?: Record<string, number>
}
type ErrorBody = { error: { code: string; fields?: Record<string, string>; current?: Session } }
type SessionResponse = { session: Session; context: { exerciseKey: string; previous: { sessionId: string; sets: { type: string; weightKg?: number; reps: number }[] } | null; records: { maxWeightKg: number | null; bestE1rmKg: number | null; maxReps: number | null }[] }[] }

async function registered(email = 'alex@example.com'): Promise<{ client: TestClient; userId: Types.ObjectId }> {
  const client = createClient(running.url)
  expect((await client.post('/api/auth/register', validRegistration({ email, profile: validProfile() }))).status).toBe(201)
  return { client, userId: (await UserModel.findOne({ email }).lean())!._id }
}

let counter = 0
const sid = (prefix = 'set') => `${prefix}-${(counter += 1)}`

/** A whole-minute start in the past (3 h + `hoursAgo`), so every set time is before "now". */
const startOf = (hoursAgo = 0) => new Date(Math.floor((Date.now() - (3 + hoursAgo) * 3_600_000) / MIN) * MIN)
const atMin = (start: Date, minutes: number) => new Date(start.getTime() + minutes * MIN)

type Spec = { type?: 'normal' | 'warmup'; weightKg?: number; reps?: number; from?: number | null; to?: number | null }
const set = (start: Date, spec: Spec): SessionSet => ({
  setId: sid(),
  type: spec.type ?? 'normal',
  ...(spec.weightKg !== undefined ? { weightKg: spec.weightKg } : {}),
  ...(spec.reps !== undefined ? { reps: spec.reps } : {}),
  ...(spec.from !== undefined && spec.from !== null ? { startedAt: atMin(start, spec.from) } : {}),
  ...(spec.to !== undefined && spec.to !== null ? { endedAt: atMin(start, spec.to) } : {}),
  corrected: false,
})

/**
 * A finished 60-minute workout: bench (warm-up 40 × 12 at 1–2, 100 × 5 at 4–5, 90 × 5 at 7–8, a
 * planned set not done) and push-ups (+10 kg × 15, untimed at 12).
 */
async function finished(userId: Types.ObjectId, overrides: { hoursAgo?: number; bench?: Spec[]; routineId?: Types.ObjectId; withPushUps?: boolean } = {}) {
  const start = startOf(overrides.hoursAgo ?? 0)
  const bench = (overrides.bench ?? [
    { type: 'warmup', weightKg: 40, reps: 12, from: 1, to: 2 },
    { weightKg: 100, reps: 5, from: 4, to: 5 },
    { weightKg: 90, reps: 5, from: 7, to: 8 },
  ]).map((spec) => set(start, spec))
  const planned: SessionSet = { setId: sid(), type: 'normal', planned: { reps: 5, minReps: 5, maxReps: 5, weightKg: 90 }, corrected: false }
  const exercises = [
    sessionExercise([...bench, planned], { itemId: sid('item'), notes: 'Pause on the chest' }),
    ...(overrides.withPushUps === false
      ? []
      : [sessionExercise([set(start, { weightKg: 10, reps: 15, to: 12 })], { itemId: sid('item'), exerciseId: PUSH_UP, name: 'Push-up', loadType: 'bodyweight', loading: 'bilateral' })]),
  ]
  const doc = await WorkoutSessionModel.create(
    sessionData(userId, {
      status: 'completed',
      routineName: 'Push Day',
      ...(overrides.routineId ? { routineId: overrides.routineId } : {}),
      startedAt: start,
      finishedAt: atMin(start, 60),
      timeZone: 'UTC',
      exercises,
    }),
  )
  return { id: doc._id.toString(), start }
}

const read = async (client: TestClient, id: string) => (await client.get<SessionResponse>(`${SESSIONS}/${id}`)).body.session

/** What the app sends for an edit: the client's own fields only. */
function asEdit(session: Session, change: (exercises: Record<string, unknown>[]) => void = () => {}) {
  const exercises = session.exercises.map(({ itemId, source, exerciseId, restSeconds, notes, sets }) => ({
    itemId,
    source,
    exerciseId,
    restSeconds,
    ...(notes ? { notes } : {}),
    sets: sets.map(({ setId, type, weightKg, reps, startedAt, endedAt }) => ({ setId, type, weightKg: weightKg ?? null, reps: reps ?? null, startedAt: startedAt ?? null, endedAt: endedAt ?? null })),
  }))
  change(exercises)
  return { revision: session.revision, exercises }
}
type SetBody = { setId: string; type: string; weightKg: number | null; reps: number | null; startedAt: string | null; endedAt: string | null }
const setsOf = (exercises: Record<string, unknown>[], e: number) => exercises[e]!.sets as SetBody[]
const edit = (client: TestClient, id: string, body: unknown) => client.put<SessionResponse & ErrorBody>(`${SESSIONS}/${id}?status=completed`, body)
const iso = (start: Date, minutes: number) => atMin(start, minutes).toISOString()

describe('request validation (units)', () => {
  it('accepts only the revision and the exercises: never start, finish, status, time zone, routine, rest timer or summaries', () => {
    const base = { revision: 0, exercises: [] }
    expect(parseCompletedEdit(base)).toEqual({ revision: 0, exercises: [] })
    for (const key of ['startedAt', 'finishedAt', 'status', 'timeZone', 'routineId', 'routineName', 'restTimer', 'summary', 'localStartDate']) {
      expect(() => parseCompletedEdit({ ...base, [key]: null }), key).toThrow(/Unexpected field/)
    }
    expect(() => parseCompletedEdit({ revision: 0, exercises: [{ itemId: 'a', source: 'catalog', exerciseId: BENCH, restSeconds: 90, sets: [{ setId: 'x', type: 'normal', corrected: false }] }] })).toThrow(/Unexpected field/)
    expect(() => parseCompletedEdit({ revision: 0, exercises: [{ itemId: 'a', source: 'catalog', exerciseId: BENCH, restSeconds: 90, summary: {}, sets: [] }] })).toThrow(/Unexpected field/)
    expect(() => parseCompletedEdit({ revision: -1, exercises: [] })).toThrow()
  })
})

describe('editing a finished workout (FIT-52)', () => {
  it('corrects values, set types, times, notes, sets and exercises; keeps the workout’s identity; recalculates every total', async () => {
    const { client, userId } = await registered()
    const routine = await WorkoutRoutineModel.create(routineData(userId, { lastPerformedAt: new Date(Date.now() - 1_000_000) }))
    const routineBefore = await WorkoutRoutineModel.findById(routine._id).lean()
    const { id, start } = await finished(userId, { routineId: routine._id })
    const before = await read(client, id)
    expect(before.summary).toMatchObject({ durationMs: 60 * MIN, activeSetMs: 3 * MIN, completedSets: 3, warmupSets: 1, volumeKg: 1100 })

    const response = await edit(
      client,
      id,
      asEdit(before, (exercises) => {
        const bench = setsOf(exercises, 0)
        Object.assign(bench[1]!, { weightKg: 105 }) // value
        Object.assign(bench[2]!, { type: 'warmup' }) // set type
        Object.assign(bench[0]!, { startedAt: iso(start, 0.5), endedAt: iso(start, 2.5) }) // times
        bench.splice(3, 1) // the planned set that wasn't done
        bench.push({ setId: 'added-1', type: 'normal', weightKg: 80, reps: 8, startedAt: iso(start, 20), endedAt: iso(start, 21) })
        exercises[0]!.notes = 'Pause longer'
        exercises.splice(1, 1) // push-ups removed
        exercises.push({ itemId: 'added-item', source: 'catalog', exerciseId: ROW, restSeconds: 60, sets: [{ setId: 'added-2', type: 'normal', weightKg: 30, reps: 10, startedAt: null, endedAt: iso(start, 60) }] })
      }),
    )
    expect(response.status, JSON.stringify(response.body)).toBe(200)
    const after = response.body.session
    expect(after).toMatchObject({ id, status: 'completed', revision: before.revision + 1, startedAt: before.startedAt, finishedAt: before.finishedAt, timeZone: 'UTC', localStartDate: before.localStartDate, routineId: routine._id.toString(), routineName: 'Push Day' })
    const [bench, row] = after.exercises
    expect(bench!.notes).toBe('Pause longer')
    expect(bench!.sets.map((s) => [s.type, s.weightKg, s.reps, s.corrected])).toEqual([
      ['warmup', 40, 12, true],
      ['normal', 105, 5, true],
      ['warmup', 90, 5, true],
      ['normal', 80, 8, true],
    ])
    // A new exercise gets a server-built snapshot; its set added afterwards is marked.
    expect(row).toMatchObject({ exerciseKey: `catalog:${ROW}`, name: 'One-Arm Dumbbell Row', loadType: 'external', loading: 'unilateral' })
    expect(row!.sets[0]).toMatchObject({ reps: 10, corrected: true, endedAt: iso(start, 60) })

    // Server-calculated: bench working 105×5 + 80×8 = 1165; row 30×10×2 = 600 (per side, both sides).
    expect(bench!.summary).toMatchObject({ completedSets: 2, warmupSets: 2, reps: 13, volumeKg: 1165, maxWeightKg: 105, activeSetMs: 5 * MIN })
    expect(row!.summary).toMatchObject({ completedSets: 1, reps: 10, totalReps: 20, volumeKg: 600, untimedSets: 1 })
    // Time split: sets 0.5–2.5, 4–5, 7–8 and 20–21 (bench), then the untimed row set at 60.
    expect(after.summary).toEqual({
      durationMs: 60 * MIN,
      activeSetMs: 5 * MIN,
      restMs: (1.5 + 2 + 12) * MIN,
      transitionMs: 0.5 * MIN,
      unattributedMs: 39 * MIN,
      completedSets: 3,
      warmupSets: 2,
      totalReps: 33,
      volumeKg: 1765,
      untimedSets: 1,
    })
    expect(after.summary!.activeSetMs! + after.summary!.restMs! + after.summary!.transitionMs! + after.summary!.unattributedMs!).toBe(after.summary!.durationMs)

    // The routine is untouched, including its "last performed" date.
    const routineAfter = await WorkoutRoutineModel.findById(routine._id).lean()
    expect([routineAfter!.revision, routineAfter!.lastPerformedAt?.getTime(), routineAfter!.updatedAt.getTime()]).toEqual([routineBefore!.revision, routineBefore!.lastPerformedAt?.getTime(), routineBefore!.updatedAt.getTime()])
    // Still one workout.
    expect(await WorkoutSessionModel.countDocuments({ userId })).toBe(1)
  })

  it('changes nothing for an edit that changes nothing (same revision, no corrected marks)', async () => {
    const { client, userId } = await registered()
    const { id } = await finished(userId)
    const before = await read(client, id)
    const stored = await WorkoutSessionModel.findById(id).lean()
    const response = await edit(client, id, asEdit(before))
    expect(response.status).toBe(200)
    expect(response.body.session.revision).toBe(before.revision)
    expect(response.body.session.exercises.flatMap((e) => e.sets).some((s) => s.corrected)).toBe(false)
    expect((await WorkoutSessionModel.findById(id).lean())!.updatedAt.getTime()).toBe(stored!.updatedAt.getTime())
  })

  it('refuses an edit made to an older revision (409 with the current version) and two edits racing each other', async () => {
    const { client, userId } = await registered()
    const { id } = await finished(userId)
    const before = await read(client, id)
    const first = await edit(client, id, asEdit(before, (exercises) => Object.assign(setsOf(exercises, 0)[1]!, { reps: 6 })))
    expect(first.status).toBe(200)
    const stale = await edit(client, id, asEdit(before, (exercises) => Object.assign(setsOf(exercises, 0)[1]!, { reps: 4 })))
    expect([stale.status, stale.body.error.code, stale.body.error.current?.revision, stale.body.error.current?.exercises[0]!.sets[1]!.reps]).toEqual([409, 'SESSION_REVISION_CONFLICT', before.revision + 1, 6])

    const current = await read(client, id)
    const results = await Promise.all([3, 2].map((reps) => edit(client, id, asEdit(current, (exercises) => Object.assign(setsOf(exercises, 0)[1]!, { reps })))))
    expect(results.map((r) => r.status).sort()).toEqual([200, 409])
    expect((await read(client, id)).revision).toBe(current.revision + 1)
  })

  it('keeps the old rules without ?status=completed, and refuses an active workout with it', async () => {
    const { client, userId } = await registered()
    const { id } = await finished(userId)
    const session = await read(client, id)
    // Older apps (and stale devices) still can't change a finished workout.
    const autosave = await client.put<ErrorBody>(`${SESSIONS}/${id}`, { ...asEdit(session), restTimer: null })
    expect([autosave.status, autosave.body.error.code]).toEqual([409, 'SESSION_COMPLETED'])
    const other = await client.put<ErrorBody>(`${SESSIONS}/${id}?status=active`, asEdit(session))
    expect([other.status, Object.keys(other.body.error.fields ?? {})]).toEqual([400, ['status']])

    const active = await WorkoutSessionModel.create(sessionData(userId, { startedAt: new Date(Date.now() - 30 * MIN), exercises: [] }))
    const activeEdit = await edit(client, active._id.toString(), { revision: 0, exercises: [] })
    expect([activeEdit.status, activeEdit.body.error.code]).toEqual([409, 'SESSION_NOT_COMPLETED'])
  })

  it('reports another user’s workout like a missing one and changes nothing', async () => {
    const { userId } = await registered()
    const { id } = await finished(userId)
    const sam = await registered('sam@example.com')
    const stored = await WorkoutSessionModel.findById(id).lean()
    const response = await edit(sam.client, id, { revision: stored!.revision, exercises: [] })
    expect([response.status, response.body.error.code]).toEqual([404, 'SESSION_NOT_FOUND'])
    expect((await edit(sam.client, 'not-an-id', { revision: 0, exercises: [] })).status).toBe(404)
    expect((await WorkoutSessionModel.findById(id).lean())!.exercises).toHaveLength(2)
    // Signed out: 401.
    expect((await createClient(running.url).put(`${SESSIONS}/${id}?status=completed`, { revision: 0, exercises: [] })).status).toBe(401)
  })

  it('applies the timeline rules to corrected and added sets, and rejects the whole edit when one rule fails', async () => {
    const { client, userId } = await registered()
    const { id, start } = await finished(userId)
    const before = await read(client, id)
    const stored = await WorkoutSessionModel.findById(id).lean()
    const attempt = async (change: (exercises: Record<string, unknown>[]) => void) => {
      const response = await edit(
        client,
        id,
        asEdit(before, (exercises) => {
          Object.assign(setsOf(exercises, 0)[1]!, { reps: 1 }) // a valid change alongside the invalid one
          change(exercises)
        }),
      )
      return [response.status, Object.keys(response.body.error?.fields ?? {})] as const
    }
    expect(await attempt((x) => Object.assign(setsOf(x, 1)[0]!, { endedAt: iso(start, 61) }))).toEqual([400, ['exercises.1.sets.0.endedAt']])
    expect(await attempt((x) => Object.assign(setsOf(x, 0)[0]!, { startedAt: iso(start, -1) }))).toEqual([400, ['exercises.0.sets.0.startedAt']])
    expect(await attempt((x) => Object.assign(setsOf(x, 0)[0]!, { startedAt: iso(start, 3), endedAt: iso(start, 2.5) }))).toEqual([400, ['exercises.0.sets.0.endedAt']])
    expect(await attempt((x) => Object.assign(setsOf(x, 0)[0]!, { startedAt: iso(start, 3), endedAt: iso(start, 4.5) }))).toEqual([400, ['exercises.0.sets.1']])
    // The same correction without the overlap is accepted.
    expect((await attempt((x) => Object.assign(setsOf(x, 0)[0]!, { startedAt: iso(start, 0), endedAt: iso(start, 3) })))[0]).toBe(200)
    // Untimed end inside a timed set, a recorded set without reps, more than 60 minutes.
    const fresh = await read(client, id)
    const freshAttempt = async (change: (exercises: Record<string, unknown>[]) => void) => {
      const response = await edit(client, id, asEdit(fresh, change))
      return [response.status, Object.keys(response.body.error?.fields ?? {})] as const
    }
    expect(await freshAttempt((x) => setsOf(x, 0).push({ setId: 'inside', type: 'normal', weightKg: 50, reps: 5, startedAt: null, endedAt: iso(start, 4.5) }))).toEqual([400, ['exercises.0.sets.4']])
    expect(await freshAttempt((x) => setsOf(x, 0).push({ setId: 'no-reps', type: 'normal', weightKg: 50, reps: null, startedAt: null, endedAt: iso(start, 30) }))).toEqual([400, ['exercises.0.sets.4.reps']])
    expect((await freshAttempt((x) => setsOf(x, 0).push({ setId: 'long', type: 'normal', weightKg: 50, reps: 5, startedAt: iso(start, 13), endedAt: iso(start, 74) })))[0]).toBe(400)

    // Nothing of the failed attempts was stored (one transaction, rejected as a whole).
    const after = await WorkoutSessionModel.findById(id).lean()
    expect(after!.revision).toBe(stored!.revision + 1) // only the valid attempt above
    expect(after!.exercises[0]!.sets.map((s) => s.setId)).toEqual(stored!.exercises[0]!.sets.map((s) => s.setId))
  })

  it('keeps each exercise’s snapshot (also of a deleted custom exercise) and checks new exercises', async () => {
    const { client, userId } = await registered()
    const custom = (await client.post<{ id: string }>('/api/users/me/custom-exercises', { name: 'Cable Fly', loadType: 'external', loading: 'paired', equipment: 'cable' })).body
    const start = startOf()
    const doc = await WorkoutSessionModel.create(
      sessionData(userId, {
        status: 'completed',
        startedAt: start,
        finishedAt: atMin(start, 30),
        exercises: [sessionExercise([set(start, { weightKg: 15, reps: 12, from: 1, to: 2 })], { itemId: 'fly', source: 'custom', exerciseId: custom.id, name: 'Cable Fly', loadType: 'external', loading: 'paired', equipment: 'cable' })],
      }),
    )
    const id = doc._id.toString()
    expect((await client.delete(`/api/users/me/custom-exercises/${custom.id}`)).status).toBe(204)

    const session = await read(client, id)
    const response = await edit(client, id, asEdit(session, (x) => Object.assign(setsOf(x, 0)[0]!, { reps: 10 })))
    expect(response.status, JSON.stringify(response.body)).toBe(200)
    expect(response.body.session.exercises[0]).toMatchObject({ name: 'Cable Fly', loadType: 'external', loading: 'paired', exerciseKey: `custom:${custom.id}` })
    expect(response.body.session.exercises[0]!.summary).toMatchObject({ reps: 10, volumeKg: 300 })

    // A deleted custom exercise can't be added again; someone else's never; the identity of a kept item can't change.
    const sam = await registered('sam@example.com')
    const samsExercise = (await sam.client.post<{ id: string }>('/api/users/me/custom-exercises', { name: 'Secret Lift', loadType: 'external', loading: 'bilateral' })).body
    const current = response.body.session
    for (const exerciseId of [custom.id, samsExercise.id]) {
      const added = await edit(client, id, asEdit(current, (x) => x.push({ itemId: sid('item'), source: 'custom', exerciseId, restSeconds: 60, sets: [] })))
      expect([added.status, Object.keys(added.body.error.fields ?? {})]).toEqual([400, ['exercises.1.exerciseId']])
    }
    const swapped = await edit(client, id, asEdit(current, (x) => Object.assign(x[0]!, { source: 'catalog', exerciseId: BENCH })))
    expect([swapped.status, Object.keys(swapped.body.error.fields ?? {})]).toEqual([400, ['exercises.0.exerciseId']])
  })
})

describe('everything read from finished workouts follows a correction (FIT-52)', () => {
  it('moves a record to the next-best workout when the record set is reduced or removed; previous performance and progress follow', async () => {
    const { client, userId } = await registered()
    // Older workout: 100 × 5 (the record). Newer: 95 × 3 and 90 × 6.
    const older = await finished(userId, { hoursAgo: 48, withPushUps: false, bench: [{ weightKg: 100, reps: 5, from: 1, to: 2 }] })
    const newer = await finished(userId, { withPushUps: false, bench: [{ weightKg: 95, reps: 3, from: 1, to: 2 }, { weightKg: 90, reps: 6, from: 4, to: 5 }] })
    const records = async () => (await client.get<{ records: { exerciseKey: string; maxWeightKg: number; maxReps: number; bestE1rmKg: number }[] }>('/api/users/me/personal-records')).body.records.find((r) => r.exerciseKey === BENCH_KEY)!
    const progress = async () => (await client.get<{ series: { records: { maxWeightKg: number }; points: { sessionId: string; maxWeightKg?: number }[] }[]; previous: { sessionId: string; sets: { weightKg?: number; reps: number }[] } }>(`/api/users/me/exercise-progress/${encodeURIComponent(BENCH_KEY)}`)).body
    expect((await records()).maxWeightKg).toBe(100)

    // Reduce the record set: the record moves to the newer workout's 95 kg.
    let session = await read(client, older.id)
    expect((await edit(client, older.id, asEdit(session, (x) => Object.assign(setsOf(x, 0)[0]!, { weightKg: 85 })))).status).toBe(200)
    expect(await records()).toMatchObject({ maxWeightKg: 95, maxReps: 6 })
    expect((await progress()).series[0]!.records.maxWeightKg).toBe(95)

    // Remove the 95 kg set: 90 is next best. Previous performance (the newer workout) shows the edit.
    session = await read(client, newer.id)
    const removed = await edit(client, newer.id, asEdit(session, (x) => setsOf(x, 0).splice(0, 1)))
    expect(removed.status).toBe(200)
    expect((await records()).maxWeightKg).toBe(90)
    expect((await progress()).previous).toMatchObject({ sessionId: newer.id, sets: [{ weightKg: 90, reps: 6 }] })
    // The start/resume context (previous performance while training) reads the same.
    const context = await client.get<{ context: SessionResponse['context'] }>(`${SESSIONS}/exercise-context?keys=${encodeURIComponent(BENCH_KEY)}`)
    expect(context.body.context[0]).toMatchObject({ previous: { sessionId: newer.id, sets: [{ weightKg: 90, reps: 6 }] }, records: [{ maxWeightKg: 90 }] })
    // An edit's response carries the same context.
    expect(removed.body.context[0]!.records[0]!.maxWeightKg).toBe(90)

    // A better set added afterwards becomes the record.
    session = await read(client, older.id)
    const better = await edit(client, older.id, asEdit(session, (x) => setsOf(x, 0).push({ setId: 'pr', type: 'normal', weightKg: 110, reps: 2, startedAt: null, endedAt: iso(new Date(session.startedAt), 60) })))
    expect(better.status).toBe(200)
    expect((await records()).maxWeightKg).toBe(110)
  })

  it('updates the history list, weekly and all-time analytics, including the time split', async () => {
    const { client, userId } = await registered()
    const { id, start } = await finished(userId)
    const tz = 'UTC'
    const weekly = async (range: string) => (await client.get<{ weeks: { workouts: number; volumeKg: number; completedSets: number; warmupSets: number; activeSetMs: number; restMs: number; transitionMs: number; unattributedMs: number; totalReps: number }[] }>(`/api/users/me/workout-analytics/weekly?range=${range}&timeZone=${tz}`)).body.weeks
    const total = (weeks: Awaited<ReturnType<typeof weekly>>, key: keyof (typeof weeks)[number]) => weeks.reduce((sum, week) => sum + (week[key] as number), 0)
    const history = async () => (await client.get<{ sessions: { id: string; summary: Record<string, number> }[] }>(`${SESSIONS}?status=completed`)).body.sessions.find((s) => s.id === id)!

    const allBefore = await weekly('all')
    expect(total(allBefore, 'volumeKg')).toBe(1100)
    const session = await read(client, id)
    const response = await edit(
      client,
      id,
      asEdit(session, (x) => {
        Object.assign(setsOf(x, 0)[2]!, { reps: 10 }) // 90 × 10
        Object.assign(setsOf(x, 0)[1]!, { startedAt: iso(start, 3), endedAt: iso(start, 6) }) // 3 min set, rest before it 1 min
        Object.assign(setsOf(x, 1)[0]!, { startedAt: iso(start, 11), endedAt: iso(start, 12) }) // untimed → timed
      }),
    )
    expect(response.status).toBe(200)
    const summary = response.body.session.summary!
    // Sets: 1–2, 3–6, 7–8 (bench), 11–12 (push-ups): active 6, rest 1 + 1, transition 1 + 3 + 48.
    expect(summary).toMatchObject({ activeSetMs: 6 * MIN, restMs: 2 * MIN, transitionMs: 52 * MIN, unattributedMs: 0, untimedSets: 0, volumeKg: 500 + 900 + 150 })

    expect((await history()).summary).toEqual(summary)
    for (const range of ['4', 'all']) {
      const weeks = await weekly(range)
      expect(total(weeks, 'workouts')).toBe(1)
      expect([total(weeks, 'volumeKg'), total(weeks, 'activeSetMs'), total(weeks, 'restMs'), total(weeks, 'transitionMs'), total(weeks, 'unattributedMs')]).toEqual([1550, 6 * MIN, 2 * MIN, 52 * MIN, 0])
    }
  })

  it('counts a set changed to a warm-up out of working sets, records and volume (bodyweight: added load only)', async () => {
    const { client, userId } = await registered()
    const { id } = await finished(userId)
    const session = await read(client, id)
    const response = await edit(
      client,
      id,
      asEdit(session, (x) => {
        Object.assign(setsOf(x, 0)[1]!, { type: 'warmup' }) // 100 × 5 no longer a working set
        Object.assign(setsOf(x, 1)[0]!, { weightKg: 20 }) // push-ups +20 kg × 15
      }),
    )
    expect(response.status).toBe(200)
    const [bench, pushUps] = response.body.session.exercises
    expect(bench!.summary).toMatchObject({ completedSets: 1, warmupSets: 2, maxWeightKg: 90, volumeKg: 450 })
    expect(pushUps!.summary).toMatchObject({ completedSets: 1, volumeKg: 300, bestE1rmKg: null })
    const records = (await client.get<{ records: { exerciseKey: string; maxWeightKg: number }[] }>('/api/users/me/personal-records')).body.records
    expect(records.find((r) => r.exerciseKey === BENCH_KEY)!.maxWeightKg).toBe(90)
  })

  it('serialises an edit with deleting the workout: a deleted workout can’t be edited', async () => {
    const { client, userId } = await registered()
    const { id } = await finished(userId)
    const session = await read(client, id)
    const [edited, deleted] = await Promise.all([edit(client, id, asEdit(session, (x) => Object.assign(setsOf(x, 0)[1]!, { reps: 2 }))), client.delete(`${SESSIONS}/${id}?status=completed`)])
    expect(deleted.status).toBe(204)
    expect([200, 404]).toContain(edited.status)
    expect(await WorkoutSessionModel.countDocuments({ _id: id })).toBe(0)
    expect((await edit(client, id, asEdit(session))).status).toBe(404)
  })
})
