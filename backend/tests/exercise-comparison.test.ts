import { Types } from 'mongoose'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { UserModel } from '../src/models/user.js'
import { WorkoutRoutineModel } from '../src/models/workout-routine.js'
import { WorkoutSessionModel } from '../src/models/workout-session.js'
import { createClient, validProfile, validRegistration, type TestClient } from './support/client.js'
import { startTestDatabase } from './support/mongo.js'
import { routineExercise, sessionData, sessionExercise } from './support/workouts.js'
import { startTestApp, type RunningServer } from './helpers.js'

/** FIT-55: the exercise comparison API over HTTP and a real database (in-memory replica set). */
const generous = { windowMs: 60_000, limit: 10_000 }
const API = '/api/users/me/exercise-comparison'
const SESSIONS = '/api/users/me/workout-sessions'
const BENCH = 'catalog:chest.barbell-bench-press'
const PUSH_UP = 'catalog:chest.push-up'
const ROW = 'catalog:back.one-arm-dumbbell-row'
const DAY = 86_400_000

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

async function registered(email = 'alex@example.com'): Promise<{ client: TestClient; userId: Types.ObjectId }> {
  const client = createClient(running.url)
  expect((await client.post('/api/auth/register', validRegistration({ email, profile: validProfile() }))).status).toBe(201)
  return { client, userId: (await UserModel.findOne({ email }).lean())!._id }
}

type SetSpec = { type?: 'normal' | 'warmup'; weightKg?: number; reps: number }
type ExerciseSpec = { key?: string; name?: string; loadType?: 'external' | 'bodyweight'; loading?: 'bilateral' | 'paired' | 'unilateral'; sets: SetSpec[] }
let counter = 0

const NAMES: Record<string, [string, 'external' | 'bodyweight', 'bilateral' | 'paired' | 'unilateral']> = {
  [BENCH]: ['Barbell Bench Press', 'external', 'bilateral'],
  [PUSH_UP]: ['Push-up', 'bodyweight', 'bilateral'],
  [ROW]: ['One-arm Dumbbell Row', 'external', 'unilateral'],
}

/** A completed workout `daysAgo` days ago with the given exercises (summaries are calculated by the model). */
async function completed(userId: Types.ObjectId, daysAgo: number, exercises: ExerciseSpec[], options: { routineId?: Types.ObjectId | null; routineName?: string } = {}): Promise<string> {
  const day = new Date(Date.now() - daysAgo * DAY)
  const startedAt = new Date(Math.min(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 10), Date.now() - 2 * 3_600_000))
  let minute = 0
  const doc = await WorkoutSessionModel.create(
    sessionData(userId, {
      status: 'completed',
      routineName: options.routineName ?? 'Push Day',
      routineId: options.routineId ?? null,
      startedAt,
      timeZone: 'UTC',
      finishedAt: new Date(startedAt.getTime() + 60 * 60_000),
      exercises: exercises.map((exercise) => {
        const key = exercise.key ?? BENCH
        const [source, exerciseId] = key.split(':') as ['catalog', string]
        const [name, loadType, loading] = NAMES[key]!
        return sessionExercise(
          exercise.sets.map((set) => {
            counter += 1
            return {
              setId: `set-${counter}`,
              type: set.type ?? 'normal',
              ...(set.weightKg !== undefined ? { weightKg: set.weightKg } : {}),
              reps: set.reps,
              startedAt: new Date(startedAt.getTime() + (minute += 1) * 60_000),
              endedAt: new Date(startedAt.getTime() + (minute += 1) * 60_000),
              corrected: false,
            }
          }),
          { itemId: `item-${(counter += 1)}`, source, exerciseId, name: exercise.name ?? name, loadType: exercise.loadType ?? loadType, loading: exercise.loading ?? loading },
        )
      }),
    }),
  )
  return doc._id.toString()
}

interface Options {
  routines: { routineId: string | null; name: string; deleted: boolean; lastPerformedAt: string | null; exercises: { exerciseKey: string; name: string; inRoutine: boolean; workouts: number; lastPerformedAt: string | null }[] }[]
}

interface Comparison {
  routine: { routineId: string | null; name: string; deleted: boolean }
  exerciseKey: string
  exercise: { name: string; loadType: string; loading: string } | null
  workouts: { sessionId: string; routineName: string; sets: { type: string; weightKg: number | null; reps: number; e1rmKg: number | null }[]; metrics: Record<string, number | null>; changes: Record<string, unknown>; records: Record<string, unknown> }[]
  records: Record<string, { value: number; sessionId: string } | null>
  strength: { available: boolean; reason: string | null; percent: number | null } | null
  otherConventionWorkouts: number
}

const query = (routineId: string, exerciseKey: string, workouts = 3) => `${API}?routineId=${routineId}&exerciseKey=${encodeURIComponent(exerciseKey)}&workouts=${workouts}`

describe('options (FIT-55)', () => {
  it('lists current and deleted routines with current and past exercises, by stable ids; renamed routines show their current name', async () => {
    const { client, userId } = await registered()
    const push = await WorkoutRoutineModel.create({ userId, name: 'Push Day', exercises: [routineExercise(), routineExercise({ exerciseId: 'chest.push-up', name: 'Push-up', loadType: 'bodyweight', equipment: 'bodyweight' })] })
    const pull = await WorkoutRoutineModel.create({ userId, name: 'Pull Day', exercises: [routineExercise({ exerciseId: 'back.one-arm-dumbbell-row', name: 'One-arm Dumbbell Row', loading: 'unilateral', equipment: 'dumbbell', muscleGroup: 'back' })] })
    const legsId = new Types.ObjectId()
    await completed(userId, 10, [{ sets: [{ weightKg: 60, reps: 8 }] }, { key: ROW, sets: [{ weightKg: 20, reps: 10 }] }], { routineId: push._id })
    await completed(userId, 3, [{ sets: [{ weightKg: 62.5, reps: 8 }] }], { routineId: push._id })
    await completed(userId, 5, [{ sets: [{ weightKg: 40, reps: 10 }] }], { routineId: legsId, routineName: 'Old Legs' })
    await completed(userId, 1, [{ key: PUSH_UP, sets: [{ reps: 20 }] }], { routineId: null, routineName: 'Workout' })
    await WorkoutRoutineModel.updateOne({ _id: push._id }, { $set: { name: 'Push Day A' } })
    const sam = await registered('sam@example.com')
    await completed(sam.userId, 1, [{ sets: [{ weightKg: 100, reps: 5 }] }], { routineId: new Types.ObjectId(), routineName: 'Sam Day' })

    const response = await client.get<Options>(`${API}/options`)
    expect(response.status).toBe(200)
    const routines = response.body.routines
    // Most recently performed first; routines never performed last.
    expect(routines.map((routine) => [routine.routineId, routine.name, routine.deleted])).toEqual([
      [null, 'Without a routine', false],
      [push._id.toString(), 'Push Day A', false],
      [legsId.toString(), 'Old Legs', true],
      [pull._id.toString(), 'Pull Day', false],
    ])
    const pushOptions = routines[1]!
    expect(pushOptions.exercises.map((exercise) => [exercise.exerciseKey, exercise.inRoutine, exercise.workouts])).toEqual([
      [BENCH, true, 2],
      [PUSH_UP, true, 0],
      // Done in this routine before, no longer in it.
      [ROW, false, 1],
    ])
    expect(routines[3]!.exercises).toMatchObject([{ exerciseKey: ROW, inRoutine: true, workouts: 0, lastPerformedAt: null }])
    expect(JSON.stringify(response.body)).not.toContain('Sam Day')
    expect((await createClient(running.url).get(`${API}/options`)).status).toBe(401)
  })
})

describe('comparison (FIT-55)', () => {
  it('returns 2, 3 or up to 6 workouts of the routine, oldest first, with warm-ups listed but never counted', async () => {
    const { client, userId } = await registered()
    const routine = await WorkoutRoutineModel.create({ userId, name: 'Push Day', exercises: [routineExercise()] })
    const id = routine._id
    const ids = []
    for (const [days, weight] of [[30, 70], [25, 72.5], [20, 75], [15, 77.5], [10, 80]] as const) {
      ids.push(await completed(userId, days, [{ sets: [{ type: 'warmup', weightKg: 100, reps: 3 }, { weightKg: weight, reps: 8 }, { weightKg: weight, reps: 6 }] }], { routineId: id }))
    }
    // Same exercise in another routine: never a column, but its records count.
    await completed(userId, 12, [{ sets: [{ weightKg: 90, reps: 2 }] }], { routineId: new Types.ObjectId(), routineName: 'Heavy Day' })

    const two = (await client.get<Comparison>(query(id.toString(), BENCH, 2))).body
    expect(two.workouts.map((w) => w.sessionId)).toEqual([ids[3], ids[4]])
    expect(two.routine).toEqual({ routineId: id.toString(), name: 'Push Day', deleted: false })
    expect((await client.get<Comparison>(query(id.toString(), BENCH, 3))).body.workouts.map((w) => w.sessionId)).toEqual(ids.slice(2))
    const six = (await client.get<Comparison>(query(id.toString(), BENCH, 6))).body
    expect(six.workouts.map((w) => w.sessionId)).toEqual(ids)

    const latest = two.workouts[1]!
    expect(latest.sets).toEqual([
      { type: 'warmup', weightKg: 100, reps: 3, e1rmKg: null },
      { type: 'normal', weightKg: 80, reps: 8, e1rmKg: 101.3 },
      { type: 'normal', weightKg: 80, reps: 6, e1rmKg: 96 },
    ])
    expect(latest.metrics).toEqual({ maxWeightKg: 80, completedSets: 2, totalReps: 14, volumeKg: 1120, bestE1rmKg: 101.3 })
    expect(latest.changes).toMatchObject({ baselineSessionId: ids[3], maxWeightKg: 3.2, totalReps: 0, volumeKg: 3.2 })
    // 90 kg (Heavy Day) is the weight record; 100 kg warm-ups never count.
    expect(two.records.maxWeightKg).toMatchObject({ value: 90 })
    expect(two.strength).toMatchObject({ available: true, percent: 3.2 })
  })

  it('stays in sync with History: FIT-52 edits, warm-up changes and deletions show at once (nothing is cached)', async () => {
    const { client, userId } = await registered()
    const routine = await WorkoutRoutineModel.create({ userId, name: 'Push Day', exercises: [routineExercise()] })
    const id = routine._id.toString()
    const older = await completed(userId, 9, [{ sets: [{ weightKg: 80, reps: 8 }] }], { routineId: routine._id })
    const newer = await completed(userId, 2, [{ sets: [{ weightKg: 85, reps: 6 }, { weightKg: 80, reps: 9 }] }], { routineId: routine._id })
    let result = (await client.get<Comparison>(query(id, BENCH, 2))).body
    expect(result.workouts[1]!.records).toMatchObject({ maxWeightKg: 'new' })
    expect(result.workouts[1]!.changes.sameWeightReps).toBeNull()

    // FIT-52: correct the 85 kg set to 80 kg and the second set to a warm-up.
    const { session } = (await client.get<{ session: { revision: number; exercises: { itemId: string; source: string; exerciseId: string; restSeconds: number; sets: { setId: string; type: string; weightKg?: number; reps: number; startedAt?: string; endedAt: string }[] }[] } }>(`${SESSIONS}/${newer}`)).body
    const exercises = session.exercises.map((item) => ({
      itemId: item.itemId,
      source: item.source,
      exerciseId: item.exerciseId,
      restSeconds: item.restSeconds,
      sets: item.sets.map((set, index) => ({ setId: set.setId, type: index === 1 ? 'warmup' : set.type, weightKg: index === 0 ? 80 : set.weightKg ?? null, reps: set.reps, startedAt: set.startedAt ?? null, endedAt: set.endedAt })),
    }))
    expect((await client.put(`${SESSIONS}/${newer}?status=completed`, { revision: session.revision, exercises })).status).toBe(200)
    result = (await client.get<Comparison>(query(id, BENCH, 2))).body
    expect(result.workouts[1]!.metrics).toMatchObject({ maxWeightKg: 80, completedSets: 1, totalReps: 6 })
    expect(result.workouts[1]!.records).toMatchObject({ maxWeightKg: 'tie' })
    expect(result.workouts[1]!.changes.sameWeightReps).toEqual({ weightKg: 80, reps: 6, previousReps: 8, percent: -25 })
    expect(result.workouts[1]!.sets.map((set) => set.type)).toEqual(['normal', 'warmup'])
    expect(result.records.maxWeightKg).toMatchObject({ value: 80, sessionId: older })

    expect((await client.delete(`${SESSIONS}/${older}?status=completed`)).status).toBe(204)
    result = (await client.get<Comparison>(query(id, BENCH, 2))).body
    expect(result.workouts.map((w) => w.sessionId)).toEqual([newer])
    expect(result.workouts[0]!.changes.baselineSessionId).toBeNull()
    expect(result.strength).toMatchObject({ available: false, reason: 'single' })
  })

  it('deleted routines keep their history; workouts without a routine are "none"; one workout with the exercise twice is merged', async () => {
    const { client, userId } = await registered()
    const gone = new Types.ObjectId()
    await completed(userId, 8, [{ sets: [{ weightKg: 60, reps: 8 }] }], { routineId: gone, routineName: 'Old Push' })
    await completed(userId, 4, [{ sets: [{ weightKg: 62.5, reps: 8 }] }, { key: PUSH_UP, sets: [{ reps: 10 }] }, { sets: [{ weightKg: 50, reps: 12 }] }], { routineId: gone, routineName: 'Old Push renamed' })
    await completed(userId, 2, [{ key: PUSH_UP, sets: [{ reps: 15 }] }], { routineId: null, routineName: 'Workout' })

    const deleted = (await client.get<Comparison>(query(gone.toString(), BENCH, 3))).body
    expect(deleted.routine).toEqual({ routineId: gone.toString(), name: 'Old Push renamed', deleted: true })
    expect(deleted.workouts).toHaveLength(2)
    expect(deleted.workouts[1]!.sets.map((set) => [set.weightKg, set.reps])).toEqual([
      [62.5, 8],
      [50, 12],
    ])
    expect(deleted.workouts[1]!.metrics).toMatchObject({ completedSets: 2, totalReps: 20, volumeKg: 1100, maxWeightKg: 62.5 })

    const none = (await client.get<Comparison>(query('none', PUSH_UP, 3))).body
    expect(none.routine).toEqual({ routineId: null, name: 'Without a routine', deleted: false })
    expect(none.workouts).toHaveLength(1)
    expect(none.exercise).toMatchObject({ name: 'Push-up', loadType: 'bodyweight' })
    expect(none.strength).toMatchObject({ available: false, reason: 'bodyweight' })
  })

  it('a routine exercise without history answers empty; other users’ routines are 404; bad parameters are 400', async () => {
    const { client, userId } = await registered()
    const routine = await WorkoutRoutineModel.create({ userId, name: 'Push Day', exercises: [routineExercise()] })
    const empty = (await client.get<Comparison>(query(routine._id.toString(), BENCH, 3))).body
    expect(empty).toMatchObject({ routine: { name: 'Push Day', deleted: false }, exerciseKey: BENCH, exercise: null, workouts: [], strength: null })

    const sam = await registered('sam@example.com')
    const samRoutine = await WorkoutRoutineModel.create({ userId: sam.userId, name: 'Sam Day', exercises: [routineExercise()] })
    await completed(sam.userId, 1, [{ sets: [{ weightKg: 100, reps: 5 }] }], { routineId: samRoutine._id, routineName: 'Sam Day' })
    const foreign = await client.get<{ error: { code: string } }>(query(samRoutine._id.toString(), BENCH, 3))
    expect(foreign.status).toBe(404)
    expect(foreign.body.error.code).toBe('ROUTINE_NOT_FOUND')

    for (const bad of [
      `${API}?routineId=${routine._id}&exerciseKey=${encodeURIComponent(BENCH)}&workouts=4`,
      `${API}?routineId=${routine._id}&exerciseKey=${encodeURIComponent(BENCH)}`,
      `${API}?routineId=nope&exerciseKey=${encodeURIComponent(BENCH)}&workouts=3`,
      `${API}?routineId=${routine._id}&exerciseKey=other:x&workouts=3`,
      `${API}?routineId=${routine._id}&workouts=3`,
      `${API}?routineId=${routine._id}&exerciseKey=${encodeURIComponent(`${BENCH},${PUSH_UP}`)}&workouts=3`,
    ]) {
      expect((await client.get(bad)).status, bad).toBe(400)
    }
    expect((await createClient(running.url).get(query(routine._id.toString(), BENCH, 3))).status).toBe(401)
  })

  it('unilateral and bodyweight exercises follow the loading rules', async () => {
    const { client, userId } = await registered()
    const routine = await WorkoutRoutineModel.create({ userId, name: 'Pull Day', exercises: [routineExercise()] })
    await completed(userId, 6, [{ key: ROW, sets: [{ weightKg: 20, reps: 10 }] }, { key: PUSH_UP, sets: [{ reps: 15 }] }], { routineId: routine._id, routineName: 'Pull Day' })
    await completed(userId, 2, [{ key: ROW, sets: [{ weightKg: 22.5, reps: 10 }] }, { key: PUSH_UP, sets: [{ weightKg: 10, reps: 12 }, { reps: 18 }] }], { routineId: routine._id, routineName: 'Pull Day' })
    const row = (await client.get<Comparison>(query(routine._id.toString(), ROW, 2))).body
    // Per side as entered; volume and total reps both sides.
    expect(row.workouts[1]!.metrics).toMatchObject({ maxWeightKg: 22.5, totalReps: 20, volumeKg: 450 })
    const pushUp = (await client.get<Comparison>(query(routine._id.toString(), PUSH_UP, 2))).body
    expect(pushUp.workouts.map((w) => w.metrics)).toEqual([
      { maxWeightKg: null, completedSets: 1, totalReps: 15, volumeKg: null, bestE1rmKg: null },
      { maxWeightKg: 10, completedSets: 2, totalReps: 30, volumeKg: 120, bestE1rmKg: null },
    ])
    expect(pushUp.workouts[1]!.sets.every((set) => set.e1rmKg === null)).toBe(true)
  })
})

describe('size (FIT-55)', () => {
  it('a long history (400 workouts) answers with only the requested columns: a small response', async () => {
    const { client, userId } = await registered()
    const routine = await WorkoutRoutineModel.create({ userId, name: 'Push Day', exercises: [routineExercise()] })
    const day = Date.now() - 2 * 3_600_000
    await WorkoutSessionModel.create(
      Array.from({ length: 400 }, (_, n) => {
        const startedAt = new Date(day - (400 - n) * DAY)
        return sessionData(userId, {
          status: 'completed',
          routineId: routine._id,
          routineName: 'Push Day',
          startedAt,
          timeZone: 'UTC',
          finishedAt: new Date(startedAt.getTime() + 3_600_000),
          exercises: [
            sessionExercise(
              [1, 2, 3, 4].map((s) => ({ setId: `p${n}-${s}`, type: 'normal' as const, weightKg: 60 + (n % 20), reps: 8, startedAt: new Date(startedAt.getTime() + s * 120_000), endedAt: new Date(startedAt.getTime() + s * 120_000 + 60_000), corrected: false })),
              { itemId: `p${n}` },
            ),
          ],
        })
      }),
    )
    const started = performance.now()
    const response = await client.get<Comparison>(query(routine._id.toString(), BENCH, 6))
    const elapsed = performance.now() - started
    expect(response.body.workouts).toHaveLength(6)
    expect(response.body.records.maxWeightKg).toMatchObject({ value: 79 })
    expect(JSON.stringify(response.body).length).toBeLessThan(12_000)
    // Generous bound for a shared CI runner; locally ~50 ms.
    expect(elapsed).toBeLessThan(2_000)
  })
})
