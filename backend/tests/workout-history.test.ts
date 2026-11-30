import { Types } from 'mongoose'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { CustomExerciseModel } from '../src/models/custom-exercise.js'
import { UserModel } from '../src/models/user.js'
import { WorkoutRoutineModel } from '../src/models/workout-routine.js'
import { WorkoutSessionModel } from '../src/models/workout-session.js'
import { mondayOf } from '../src/workouts/analytics.js'
import { localDateIn } from '../src/workouts/rules.js'
import { createClient, validProfile, validRegistration, type TestClient } from './support/client.js'
import { startTestDatabase } from './support/mongo.js'
import { routineExercise, sessionData, sessionExercise } from './support/workouts.js'
import { startTestApp, type RunningServer } from './helpers.js'

/** FIT-42 (history), FIT-43 (exercise progress, records), FIT-44 (weekly analytics) over the HTTP API and a real database. */
const generous = { windowMs: 60_000, limit: 10_000 }
const SESSIONS = '/api/users/me/workout-sessions'
const BENCH = 'catalog:chest.barbell-bench-press'
const PUSH_UP = 'catalog:chest.push-up'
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

type SetSpec = { type?: 'normal' | 'warmup'; weightKg?: number; reps: number; timed?: boolean }
let counter = 0

/** A completed workout started `daysAgo` days ago at `hour` UTC, with one or more exercises. */
async function completed(
  userId: Types.ObjectId,
  daysAgo: number,
  exercises: { key?: string; name?: string; loadType?: 'external' | 'bodyweight'; loading?: 'bilateral' | 'paired' | 'unilateral'; notes?: string; sets: SetSpec[] }[],
  overrides: { routineId?: Types.ObjectId; routineName?: string; hour?: number; timeZone?: string } = {},
) {
  const day = new Date(Date.now() - daysAgo * DAY)
  // Never in the future: a workout "today" started at least two hours ago.
  const startedAt = new Date(Math.min(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), overrides.hour ?? 10), Date.now() - 2 * 3_600_000))
  let minute = 0
  const doc = await WorkoutSessionModel.create(
    sessionData(userId, {
      status: 'completed',
      routineName: overrides.routineName ?? 'Push Day',
      ...(overrides.routineId ? { routineId: overrides.routineId } : {}),
      startedAt,
      timeZone: overrides.timeZone ?? 'UTC',
      finishedAt: new Date(startedAt.getTime() + 60 * 60_000),
      exercises: exercises.map((exercise) => {
        const [source, exerciseId] = (exercise.key ?? BENCH).split(':') as ['catalog' | 'custom', string]
        return sessionExercise(
          exercise.sets.map((set) => {
            const start = new Date(startedAt.getTime() + (minute += 1) * 60_000)
            const end = new Date(startedAt.getTime() + (minute += 1) * 60_000)
            counter += 1
            return {
              setId: `set-${counter}`,
              type: set.type ?? 'normal',
              ...(set.weightKg !== undefined ? { weightKg: set.weightKg } : {}),
              reps: set.reps,
              ...(set.timed === false ? {} : { startedAt: start }),
              endedAt: end,
              corrected: false,
            }
          }),
          {
            itemId: `item-${(counter += 1)}`,
            source,
            exerciseId,
            name: exercise.name ?? (exerciseId === 'chest.push-up' ? 'Push-up' : 'Barbell Bench Press'),
            loadType: exercise.loadType ?? (exerciseId === 'chest.push-up' ? 'bodyweight' : 'external'),
            loading: exercise.loading ?? 'bilateral',
            ...(exercise.notes ? { notes: exercise.notes } : {}),
          },
        )
      }),
    }),
  )
  return doc._id.toString()
}

interface HistoryPage {
  sessions: { id: string; routineName: string; localStartDate: string; exerciseCount: number; summary: Record<string, number> }[]
  nextCursor: string | null
}

describe('history list (FIT-42)', () => {
  it('lists completed workouts newest first, a page at a time, with their totals; active ones and other users never show', async () => {
    const { client, userId } = await registered()
    const ids = []
    for (let n = 0; n < 5; n += 1) ids.push(await completed(userId, 10 - n, [{ sets: [{ weightKg: 60, reps: 8 }, { type: 'warmup', weightKg: 40, reps: 10 }] }, { key: PUSH_UP, sets: [{ reps: 15 }] }]))
    // Two on the same day: ordered by start time.
    const late = await completed(userId, 5, [{ sets: [{ weightKg: 70, reps: 5 }] }], { hour: 18 })
    await WorkoutSessionModel.create(sessionData(userId, { startedAt: new Date(Date.now() - 60_000) }))
    const sam = await registered('sam@example.com')
    await completed(sam.userId, 1, [{ sets: [{ weightKg: 100, reps: 1 }] }])

    const first = await client.get<HistoryPage>(`${SESSIONS}?status=completed&limit=4`)
    expect(first.status).toBe(200)
    expect(first.body.sessions.map((session) => session.id)).toEqual([late, ids[4], ids[3], ids[2]])
    expect(first.body.sessions[1]).toMatchObject({ routineName: 'Push Day', exerciseCount: 2, summary: { completedSets: 2, warmupSets: 1, totalReps: 23, volumeKg: 480, durationMs: 3_600_000 } })
    const second = await client.get<HistoryPage>(`${SESSIONS}?status=completed&limit=4&before=${first.body.nextCursor}`)
    expect(second.body.sessions.map((session) => session.id)).toEqual([ids[1], ids[0]])
    expect(second.body.nextCursor).toBeNull()

    for (const query of ['limit=0', 'limit=51', 'limit=abc', 'before=nonsense', 'status=active']) {
      expect((await client.get(`${SESSIONS}?${query}`)).status, query).toBe(400)
    }
    expect((await sam.client.get<HistoryPage>(SESSIONS)).body.sessions).toHaveLength(1)
  })

  it('keeps the names and data recorded at the time after the routine or custom exercise is changed or deleted', async () => {
    const { client, userId } = await registered()
    const custom = (await client.post<{ id: string }>('/api/users/me/custom-exercises', { name: 'Cable Fly', loadType: 'external', loading: 'paired', equipment: 'cable' })).body
    const routine = await WorkoutRoutineModel.create({ userId, name: 'Push Day', exercises: [routineExercise()] })
    const id = await completed(userId, 2, [{ key: `custom:${custom.id}`, name: 'Cable Fly', loading: 'paired', notes: 'Slow negatives', sets: [{ weightKg: 15, reps: 12, timed: false }] }], { routineId: routine._id, routineName: 'Push Day' })
    await CustomExerciseModel.findById(custom.id).then((doc) => doc!.set('name', 'Low Cable Fly').save())
    await WorkoutRoutineModel.updateOne({ _id: routine._id }, { $set: { name: 'Push Day v2' } })
    const before = (await client.get<{ session: { routineName: string; exercises: { name: string; notes?: string; loading: string; sets: { startedAt?: string }[] }[] } }>(`${SESSIONS}/${id}`)).body.session
    await client.delete(`/api/users/me/custom-exercises/${custom.id}`)
    await WorkoutRoutineModel.deleteOne({ _id: routine._id })
    const after = (await client.get<{ session: typeof before }>(`${SESSIONS}/${id}`)).body.session
    expect(after).toEqual(before)
    expect(after).toMatchObject({ routineName: 'Push Day', exercises: [{ name: 'Cable Fly', notes: 'Slow negatives', loading: 'paired' }] })
    // Logged without the timer: no start, so it shows as untimed.
    expect(after.exercises[0]!.sets[0]!.startedAt).toBeUndefined()
  })
})

describe('deleting a history entry (FIT-42)', () => {
  it('deletes only with status=completed, updates records, analytics and the routine’s last performed date', async () => {
    const { client, userId } = await registered()
    const routine = await WorkoutRoutineModel.create({ userId, name: 'Push Day', exercises: [routineExercise()] })
    const older = await completed(userId, 20, [{ sets: [{ weightKg: 60, reps: 8 }] }], { routineId: routine._id })
    const newer = await completed(userId, 2, [{ sets: [{ weightKg: 100, reps: 3 }] }], { routineId: routine._id })
    await WorkoutRoutineModel.updateOne({ _id: routine._id }, { $set: { lastPerformedAt: (await WorkoutSessionModel.findById(newer))!.startedAt } }, { timestamps: false })

    // A discard (no query) never deletes a finished workout.
    expect((await client.delete<{ error: { code: string } }>(`${SESSIONS}/${newer}`)).body.error.code).toBe('SESSION_COMPLETED')
    const sam = await registered('sam@example.com')
    expect((await sam.client.delete(`${SESSIONS}/${newer}?status=completed`)).status).toBe(404)
    expect((await client.delete(`${SESSIONS}/${newer}?status=other`)).status).toBe(400)

    const recordsBefore = (await client.get<{ records: { maxWeightKg: number }[] }>('/api/users/me/personal-records')).body.records
    expect(recordsBefore[0]!.maxWeightKg).toBe(100)
    expect((await client.delete(`${SESSIONS}/${newer}?status=completed`)).status).toBe(204)
    expect((await client.delete(`${SESSIONS}/${newer}?status=completed`)).status).toBe(404)
    expect((await client.get<{ records: { maxWeightKg: number }[] }>('/api/users/me/personal-records')).body.records[0]!.maxWeightKg).toBe(60)
    expect((await WorkoutRoutineModel.findById(routine._id).lean())!.lastPerformedAt?.toISOString()).toBe((await WorkoutSessionModel.findById(older))!.startedAt.toISOString())
    const weekly = (await client.get<{ weeks: { workouts: number }[] }>('/api/users/me/workout-analytics/weekly?range=4&timeZone=UTC')).body
    expect(weekly.weeks.reduce((sum, week) => sum + week.workouts, 0)).toBe(1)

    await client.delete(`${SESSIONS}/${older}?status=completed`)
    expect((await WorkoutRoutineModel.findById(routine._id).lean())!.lastPerformedAt).toBeUndefined()
    expect((await client.get<{ records: unknown[] }>('/api/users/me/personal-records')).body.records).toEqual([])

    // An active workout can't be deleted from the history.
    const active = await WorkoutSessionModel.create(sessionData(userId, { startedAt: new Date(Date.now() - 60_000) }))
    expect((await client.delete<{ error: { code: string } }>(`${SESSIONS}/${active._id.toString()}?status=completed`)).body.error.code).toBe('SESSION_ACTIVE')
  })
})

describe('exercise progress and personal records (FIT-43)', () => {
  interface Progress {
    name: string | null
    series: { recordKey: string; records: Record<string, number | null>; points: { maxWeightKg: number | null; volumeKg: number | null; bestE1rmKg: number | null; maxReps: number | null; newRecords: Record<string, boolean> }[] }[]
    previous: { sets: { type: string; weightKg?: number; reps: number }[] } | null
  }

  it('records from working sets only, previous performance set by set, bodyweight never as 0 kg', async () => {
    const { client, userId } = await registered()
    await completed(userId, 14, [{ sets: [{ type: 'warmup', weightKg: 140, reps: 5 }, { weightKg: 80, reps: 5 }] }, { key: PUSH_UP, sets: [{ reps: 20 }] }])
    await completed(userId, 7, [{ sets: [{ weightKg: 85, reps: 3 }, { weightKg: 70, reps: 12 }] }, { key: PUSH_UP, sets: [{ weightKg: 10, reps: 12 }, { reps: 25 }] }])
    await completed(userId, 1, [{ sets: [{ type: 'warmup', weightKg: 40, reps: 10 }, { weightKg: 75, reps: 8 }, { weightKg: 75, reps: 7, timed: false }] }])

    const bench = (await client.get<Progress>(`/api/users/me/exercise-progress/${encodeURIComponent(BENCH)}`)).body
    expect(bench.name).toBe('Barbell Bench Press')
    // The warm-up at 140 kg never counts; e1RM: 70 × (1 + 12/30) = 98, 75 × (1 + 8/30) = 95.
    expect(bench.series[0]!.records).toEqual({ maxWeightKg: 85, maxReps: 12, maxVolumeKg: 1125, bestE1rmKg: 98, maxTotalReps: 15 })
    expect(bench.series[0]!.points.map((point) => point.newRecords.maxWeightKg)).toEqual([false, true, false])
    expect(bench.previous!.sets).toEqual([{ type: 'warmup', weightKg: 40, reps: 10 }, { type: 'normal', weightKg: 75, reps: 8 }, { type: 'normal', weightKg: 75, reps: 7 }])
    // The previous performance during a workout is the same calculation.
    const context = (await client.get<{ context: { previous: { sets: unknown[] } }[] }>(`${SESSIONS}/exercise-context?keys=${BENCH}`)).body.context[0]!
    expect(context.previous.sets).toEqual(bench.previous!.sets)

    const pushUp = (await client.get<Progress>(`/api/users/me/exercise-progress/${encodeURIComponent(PUSH_UP)}`)).body
    expect(pushUp.series[0]!.points.map((point) => [point.maxWeightKg, point.volumeKg, point.bestE1rmKg, point.maxReps])).toEqual([
      [null, null, null, 20],
      [10, 120, null, 25],
    ])

    const records = (await client.get<{ records: { exerciseKey: string; name: string; workouts: number; maxWeightKg: number | null; maxVolumeKg: number | null }[] }>('/api/users/me/personal-records')).body.records
    expect(records.map((record) => [record.exerciseKey, record.workouts, record.maxWeightKg, record.maxVolumeKg])).toEqual([
      [BENCH, 3, 85, 1125],
      [PUSH_UP, 2, 10, 120],
    ])
  })

  it('an exercise without history has empty progress; bad keys are 404; other users’ history never shows', async () => {
    const { client } = await registered()
    const sam = await registered('sam@example.com')
    await completed(sam.userId, 1, [{ sets: [{ weightKg: 100, reps: 5 }] }])
    expect((await client.get<Progress>(`/api/users/me/exercise-progress/${encodeURIComponent(BENCH)}`)).body).toEqual({ exerciseKey: BENCH, name: null, series: [], previous: null })
    expect((await client.get('/api/users/me/exercise-progress/not-a-key')).status).toBe(404)
    expect((await client.get(`/api/users/me/exercise-progress/${encodeURIComponent('other:x')}`)).status).toBe(404)
    expect((await createClient(running.url).get('/api/users/me/personal-records')).status).toBe(401)
  })
})

describe('weekly analytics (FIT-44)', () => {
  interface Weekly {
    range: string
    currentWeek: string
    firstWeek: string
    weeks: { weekStart: string; partial: boolean; workouts: number; averageDurationMs: number | null; volumeKg: number; unattributedMs: number }[]
  }

  it('counts back from the current week in the device’s time zone; empty weeks are 0 workouts; this week is "so far"', async () => {
    const { client, userId } = await registered()
    await completed(userId, 0, [{ sets: [{ weightKg: 60, reps: 8 }] }])
    await completed(userId, 15, [{ sets: [{ weightKg: 60, reps: 8, timed: false }] }])
    const weekly = (await client.get<Weekly>('/api/users/me/workout-analytics/weekly?range=4&timeZone=Asia%2FJerusalem')).body
    expect(weekly.weeks).toHaveLength(4)
    expect(weekly.currentWeek).toBe(mondayOf(localDateIn(new Date(), 'Asia/Jerusalem')))
    expect(weekly.weeks.at(-1)!.partial).toBe(true)
    expect(weekly.weeks.slice(0, -1).every((week) => !week.partial)).toBe(true)
    expect(weekly.weeks.reduce((sum, week) => sum + week.workouts, 0)).toBe(2)
    expect(weekly.weeks.filter((week) => week.workouts === 0).every((week) => week.averageDurationMs === null && week.volumeKg === 0)).toBe(true)
    expect(weekly.weeks.some((week) => week.unattributedMs > 0)).toBe(true)
    for (const query of ['range=5', 'range=all&timeZone=Mars/Olympus']) expect((await client.get(`/api/users/me/workout-analytics/weekly?${query}`)).status, query).toBe(400)
  })

  it('"all time" includes every completed workout of a history longer than three years', async () => {
    const { client, userId } = await registered()
    const days = [3 * 365 + 120, 2 * 365, 400, 30, 2]
    for (const daysAgo of days) await completed(userId, daysAgo, [{ sets: [{ weightKg: 60, reps: 8 }] }])
    const weekly = (await client.get<Weekly>('/api/users/me/workout-analytics/weekly?range=all&timeZone=UTC')).body
    expect(weekly.weeks.reduce((sum, week) => sum + week.workouts, 0)).toBe(days.length)
    expect(weekly.weeks.length).toBeGreaterThan(3 * 52)
    expect(weekly.firstWeek).toBe(weekly.weeks[0]!.weekStart)
    expect(weekly.firstWeek).toBe(mondayOf(localDateIn(new Date(Date.now() - days[0]! * DAY), 'UTC')))

    const exercise = (await client.get<{ series: { weeks: { workouts: number; maxWeightKg: number | null }[] }[] }>(`/api/users/me/exercise-progress/${encodeURIComponent(BENCH)}/weekly?range=all&timeZone=UTC`)).body
    const weeks = exercise.series[0]!.weeks
    expect(weeks.reduce((sum, week) => sum + week.workouts, 0)).toBe(days.length)
    // Weeks without the exercise are gaps, never 0 kg.
    expect(weeks.filter((week) => week.workouts === 0).every((week) => week.maxWeightKg === null)).toBe(true)
  })
})

describe('long histories: the progress point limit never shortens records or the All time chart (FIT-43, FIT-45)', () => {
  interface Series {
    records: Record<string, number | null>
    totalPoints: number
    points: { localStartDate: string; maxWeightKg: number | null }[]
  }
  interface WeeklySeries {
    firstWeek: string
    series: { records: Record<string, number | null>; weeks: { weekStart: string; workouts: number; maxWeightKg: number | null; newRecords: Record<string, boolean> }[] }[]
  }

  it('30 workouts over 3 years: 20 newest points, but records and the All time weekly chart cover all 30', async () => {
    const { client, userId } = await registered()
    // The heaviest set ever (100 kg) is the oldest workout, far outside the newest 20.
    const days = Array.from({ length: 30 }, (_, index) => 3 * 365 - index * 36)
    for (const [index, daysAgo] of days.entries()) await completed(userId, daysAgo, [{ sets: [{ weightKg: index === 0 ? 100 : 50 + index, reps: 5 }] }])

    const progress = (await client.get<{ series: Series[] }>(`/api/users/me/exercise-progress/${encodeURIComponent(BENCH)}`)).body.series[0]!
    expect(progress.totalPoints).toBe(30)
    expect(progress.points).toHaveLength(20)
    expect(progress.points.map((point) => point.maxWeightKg)).not.toContain(100)
    expect(progress.records.maxWeightKg).toBe(100)
    const all = (await client.get<{ series: Series[] }>(`/api/users/me/exercise-progress/${encodeURIComponent(BENCH)}?limit=200`)).body.series[0]!
    expect(all.points).toHaveLength(30)

    // The chart comes from the weekly endpoint, which reads the whole history: every workout, from the first week.
    const weekly = (await client.get<WeeklySeries>(`/api/users/me/exercise-progress/${encodeURIComponent(BENCH)}/weekly?range=all&timeZone=UTC`)).body
    const weeks = weekly.series[0]!.weeks
    expect(weeks.reduce((sum, week) => sum + week.workouts, 0)).toBe(30)
    expect(weeks[0]!.weekStart).toBe(weekly.firstWeek)
    expect(weeks.find((week) => week.workouts > 0)!.maxWeightKg).toBe(100)
    expect(weekly.series[0]!.records.maxWeightKg).toBe(100)
    // Later weeks (50–79 kg) set no weight record against the 100 kg one.
    expect(weeks.filter((week) => week.newRecords.maxWeightKg)).toHaveLength(0)
  })
})
