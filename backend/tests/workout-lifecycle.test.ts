import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { WorkoutRoutineModel } from '../src/models/workout-routine.js'
import { WorkoutSessionModel } from '../src/models/workout-session.js'
import { createClient, validProfile, validRegistration } from './support/client.js'
import { startTestDatabase } from './support/mongo.js'
import { startTestApp, type RunningServer } from './helpers.js'

/**
 * The whole workout lifecycle through the real HTTP API (Express app, cookies, CSRF, rate limits,
 * transactions) against an isolated MongoDB replica set: routine → start → autosave → conflict →
 * complete (twice) → history → progress, records and weekly analytics → delete → account deletion.
 */
const generous = { windowMs: 60_000, limit: 10_000 }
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

type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any -- test responses, checked field by field

it('routine → workout → history → analytics → deletion, with no data lost or invented on the way', async () => {
  const alex = createClient(running.url)
  expect((await alex.post('/api/auth/register', validRegistration({ profile: validProfile() }))).status).toBe(201)

  // A routine with an exact set (FIT-49) and a pre-FIT-49 range set on a custom exercise.
  const custom = (await alex.post<Json>('/api/users/me/custom-exercises', { name: 'Cable Fly', loadType: 'external', loading: 'paired', equipment: 'cable' })).body
  const routine = (
    await alex.post<Json>('/api/users/me/workout-routines', {
      name: 'Push Day',
      exercises: [
        { itemId: 'bench', source: 'catalog', exerciseId: 'chest.barbell-bench-press', restSeconds: 90, sets: [{ setId: 'b1', type: 'warmup', reps: 10, weightKg: 40 }, { setId: 'b2', type: 'normal', reps: 8, weightKg: 60 }] },
        { itemId: 'fly', source: 'custom', exerciseId: custom.id, restSeconds: 60, sets: [{ setId: 'f1', type: 'normal', minReps: 10, maxReps: 12 }] },
      ],
    })
  ).body
  const routineBefore = await WorkoutRoutineModel.findById(routine.id).lean()

  // Start (twice with the same key: one workout) and resume.
  const startedAt = new Date()
  const start = { routineId: routine.id, startKey: 'lifecycle-start-key-0001', clientStartedAt: startedAt.toISOString(), timeZone: 'Asia/Jerusalem' }
  const started = await alex.post<Json>('/api/users/me/workout-sessions', start)
  expect(started.status).toBe(201)
  expect((await alex.post<Json>('/api/users/me/workout-sessions', start)).body.session.id).toBe(started.body.session.id)
  const session = (await alex.get<Json>('/api/users/me/workout-sessions/active')).body.session
  expect(session.exercises.map((exercise: Json) => exercise.sets.map((set: Json) => set.planned))).toEqual([
    [{ reps: 10, minReps: 10, maxReps: 10, weightKg: 40 }, { reps: 8, minReps: 8, maxReps: 8, weightKg: 60 }],
    [{ minReps: 10, maxReps: 12 }],
  ])

  // Autosave the done sets (times a few seconds apart, as the app records them).
  const at = (seconds: number) => new Date(Date.parse(session.startedAt) + seconds * 1000).toISOString()
  const [bench, fly] = session.exercises
  const body = (revision: number) => ({
    revision,
    restTimer: null,
    exercises: [
      {
        itemId: bench.itemId,
        source: 'catalog',
        exerciseId: bench.exerciseId,
        restSeconds: 90,
        sets: [
          { setId: bench.sets[0].setId, type: 'warmup', weightKg: 40, reps: 10, startedAt: at(1), endedAt: at(5) },
          { setId: bench.sets[1].setId, type: 'normal', weightKg: 60, reps: 8, startedAt: at(10), endedAt: at(20), restTargetSeconds: 90 },
        ],
      },
      { itemId: fly.itemId, source: 'custom', exerciseId: custom.id, restSeconds: 60, notes: 'Squeeze', sets: [{ setId: fly.sets[0].setId, type: 'normal', weightKg: 12.5, reps: 11, endedAt: at(30) }] },
    ],
  })
  const saved = await alex.put<Json>(`/api/users/me/workout-sessions/${session.id}`, body(0))
  expect(saved.status, JSON.stringify(saved.body)).toBe(200)
  // A second device still on revision 0 is refused with the server copy.
  const stale = await alex.put<Json>(`/api/users/me/workout-sessions/${session.id}`, body(0))
  expect([stale.status, stale.body.error.code, stale.body.error.current.revision]).toEqual([409, 'SESSION_REVISION_CONFLICT', 1])

  // Complete twice: one history entry, the server's summary.
  const finishedAt = at(60)
  const done = await alex.post<Json>(`/api/users/me/workout-sessions/${session.id}/complete`, { revision: 1, finishedAt })
  expect(done.status, JSON.stringify(done.body)).toBe(200)
  expect((await alex.post<Json>(`/api/users/me/workout-sessions/${session.id}/complete`, { revision: 1, finishedAt })).body.session).toEqual(done.body.session)
  expect(done.body.session.summary).toMatchObject({ durationMs: 60_000, completedSets: 2, warmupSets: 1, totalReps: 19, volumeKg: 60 * 8 + 12.5 * 11 * 2, untimedSets: 1 })
  expect((await alex.get('/api/users/me/workout-sessions/active')).status).toBe(204)
  expect(await WorkoutRoutineModel.findById(routine.id).lean()).toEqual({ ...routineBefore, lastPerformedAt: new Date(session.startedAt) })

  // History, progress, records and weekly analytics all read the same workout.
  const history = (await alex.get<Json>('/api/users/me/workout-sessions?status=completed')).body
  expect(history.sessions.map((entry: Json) => [entry.id, entry.exerciseCount, entry.summary.volumeKg])).toEqual([[session.id, 2, 755]])
  const progress = (await alex.get<Json>(`/api/users/me/exercise-progress/${encodeURIComponent(`custom:${custom.id}`)}`)).body
  expect(progress.series[0]).toMatchObject({ loading: 'paired', records: { maxWeightKg: 12.5, maxVolumeKg: 275, maxReps: 11 } })
  const records = (await alex.get<Json>('/api/users/me/personal-records')).body.records
  expect(records.map((record: Json) => record.name).sort()).toEqual(['Barbell Bench Press', 'Cable Fly'])
  const weekly = (await alex.get<Json>('/api/users/me/workout-analytics/weekly?range=4&timeZone=Asia%2FJerusalem')).body
  expect(weekly.weeks.at(-1)).toMatchObject({ partial: true, workouts: 1, completedSets: 2, volumeKg: 755, totalReps: 19 })

  // Deleting the entry removes it everywhere and resets the routine's last performed date.
  expect((await alex.delete(`/api/users/me/workout-sessions/${session.id}?status=completed`)).status).toBe(204)
  expect((await alex.get<Json>('/api/users/me/workout-sessions')).body.sessions).toEqual([])
  expect((await alex.get<Json>('/api/users/me/personal-records')).body.records).toEqual([])
  expect((await WorkoutRoutineModel.findById(routine.id).lean())!.lastPerformedAt).toBeUndefined()

  // Account deletion removes every workout of the account.
  await alex.post('/api/users/me/workout-sessions', { ...start, startKey: 'lifecycle-start-key-0002' })
  expect(await WorkoutSessionModel.countDocuments({})).toBe(1)
  const deleted = await alex.request('DELETE', '/api/users/me', { json: { password: validRegistration().password } })
  expect(deleted.status, JSON.stringify(deleted.body)).toBe(204)
  expect(await WorkoutSessionModel.countDocuments({})).toBe(0)
})
