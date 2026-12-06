import mongoose, { Types } from 'mongoose'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { UserModel } from '../src/models/user.js'
import { WorkoutSessionModel } from '../src/models/workout-session.js'
import { catalogExercisesByGroup } from '../src/workouts/exercise-catalog.js'
import { catalogExerciseIdentity } from '../src/workouts/exercise-snapshot.js'
import { createClient, validProfile, validRegistration, type TestClient } from './support/client.js'
import { startTestDatabase } from './support/mongo.js'
import { startTestApp, type RunningServer } from './helpers.js'

/**
 * FIT-45 performance check of history, records and analytics on a realistic multi-year history:
 * 4 years × 5 workouts a week (1,040 workouts, 6 exercises × 4 sets each) for one user, next to
 * other users' data. Asserts that every query on workoutsessions uses an index (no collection
 * scan) and only reads the user's own documents, and reports the timings (FIT-45 QA report).
 * Timing limits are generous on purpose: they catch a regression of an order of magnitude, not noise.
 */
const generous = { windowMs: 60_000, limit: 10_000 }
const ME = '/api/users/me'
const DAY = 86_400_000
const WEEKS = 208
const PER_WEEK = 5

let db: Awaited<ReturnType<typeof startTestDatabase>>
let running: RunningServer
let alex: TestClient
let userId: Types.ObjectId
const EXERCISES = [...catalogExercisesByGroup('chest').slice(0, 3), ...catalogExercisesByGroup('back').slice(0, 3)].map((entry) => catalogExerciseIdentity(entry.id)!)

function workout(owner: Types.ObjectId, index: number) {
  const startedAt = new Date(Date.now() - 3 * 3_600_000 - Math.floor((index * 7) / PER_WEEK) * DAY)
  let minute = 0
  const at = () => new Date(startedAt.getTime() + (minute += 1) * 60_000)
  return {
    userId: owner,
    routineName: `Day ${index % 3}`,
    status: 'completed' as const,
    startKey: `perf-${owner}-${index}`,
    startedAt,
    timeZone: 'Asia/Jerusalem',
    exercises: EXERCISES.map((identity, exerciseIndex) => ({
      ...identity,
      itemId: `item-${index}-${exerciseIndex}`,
      restSeconds: 90,
      sets: Array.from({ length: 4 }, (_, setIndex) => ({
        setId: `set-${index}-${exerciseIndex}-${setIndex}`,
        type: setIndex === 0 ? ('warmup' as const) : ('normal' as const),
        ...(identity.loadType === 'external' ? { weightKg: 40 + (index % 40) + setIndex * 5 } : {}),
        reps: 8 + (setIndex % 3),
        startedAt: at(),
        endedAt: at(),
        corrected: false,
      })),
    })),
    finishedAt: new Date(startedAt.getTime() + 60 * 60_000),
  }
}

beforeAll(async () => {
  db = await startTestDatabase()
  running = await startTestApp({ authRateLimits: { register: generous, loginPerIp: generous, loginPerEmail: generous }, rateLimit: generous, sessionWriteLimit: generous })
  alex = createClient(running.url)
  expect((await alex.post('/api/auth/register', validRegistration({ profile: validProfile() }))).status).toBe(201)
  userId = (await UserModel.findOne({ email: 'alex@example.com' }).lean())!._id
  // Saved through the model (validation, derived keys, summaries), in parallel batches.
  const others = [new Types.ObjectId(), new Types.ObjectId()]
  const docs = [...Array.from({ length: WEEKS * PER_WEEK }, (_, index) => workout(userId, index)), ...others.flatMap((owner) => Array.from({ length: 200 }, (_, index) => workout(owner, index)))]
  for (let index = 0; index < docs.length; index += 100) await WorkoutSessionModel.create(docs.slice(index, index + 100))
}, 300_000)
afterAll(async () => {
  await running.close()
  await db.stop()
})

async function timed<T>(label: string, run: () => Promise<T>): Promise<T> {
  const started = performance.now()
  const result = await run()
  const ms = Math.round(performance.now() - started)
  timings.push(`${label}: ${ms} ms`)
  expect(ms, label).toBeLessThan(3_000)
  return result
}
const timings: string[] = []

it('history, records, progress and weekly analytics over 4 years use indexes and answer quickly', async () => {
  const database = mongoose.connection.db!
  await database.command({ profile: 2 })
  const bench = `catalog:${EXERCISES[0]!.exerciseId}`

  type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any -- response bodies
  let page = await timed('history, first page', () => alex.get<Json>(`${ME}/workout-sessions?status=completed`))
  expect(page.body.sessions).toHaveLength(20)
  page = await timed('history, page 2', () => alex.get<Json>(`${ME}/workout-sessions?status=completed&before=${page.body.nextCursor}`))
  const records = await timed('personal records', () => alex.get<Json>(`${ME}/personal-records`))
  expect(records.body.records).toHaveLength(6)
  const progress = await timed('exercise progress (records over 1,040 workouts, newest 20 points)', () => alex.get<Json>(`${ME}/exercise-progress/${bench}`))
  expect(progress.body.series[0].totalPoints).toBe(WEEKS * PER_WEEK)
  expect(progress.body.series[0].points).toHaveLength(20)
  await timed('exercise weekly, all time', () => alex.get<Json>(`${ME}/exercise-progress/${bench}/weekly?range=all&timeZone=Asia/Jerusalem`))
  const weekly = await timed('weekly analytics, all time', () => alex.get<Json>(`${ME}/workout-analytics/weekly?range=all&timeZone=Asia/Jerusalem`))
  expect(weekly.body.weeks.length).toBeGreaterThanOrEqual(WEEKS)
  await timed('weekly analytics, 12 weeks', () => alex.get<Json>(`${ME}/workout-analytics/weekly?range=12&timeZone=Asia/Jerusalem`))
  await timed('exercise context at start (6 keys)', () => alex.get<Json>(`${ME}/workout-sessions/exercise-context?keys=${EXERCISES.map((entry) => `catalog:${entry.exerciseId}`).join(',')}`))

  await database.command({ profile: 0 })
  const profiled = await database
    .collection('system.profile')
    .find({ ns: `${database.databaseName}.workoutsessions`, op: { $in: ['query', 'command'] } })
    .toArray()
  const reads = profiled.filter((entry) => entry.planSummary)
  expect(reads.length).toBeGreaterThan(0)
  for (const entry of reads) {
    expect(entry.planSummary, JSON.stringify(entry.command)).not.toMatch(/COLLSCAN/)
    // Only Alex's documents are read (the other users' 400 are never examined).
    expect(entry.docsExamined ?? 0, JSON.stringify(entry.command).slice(0, 200)).toBeLessThanOrEqual(WEEKS * PER_WEEK)
  }
  const memory = process.memoryUsage()
  const sizes = {
    'API process RSS after the requests (MB)': Math.round(memory.rss / 1_048_576),
    'API heap used (MB)': Math.round(memory.heapUsed / 1_048_576),
    'history page (bytes)': JSON.stringify(page.body).length,
    'progress (bytes)': JSON.stringify(progress.body).length,
    'weekly all time (bytes)': JSON.stringify(weekly.body).length,
  }
  // The measurements for the QA report: `PERF_REPORT=1 npx vitest run tests/workout-performance.test.ts`.
  if (process.env.PERF_REPORT) process.stdout.write(`${['FIT-45 performance (4 years, 1,040 workouts):', ...timings, ...Object.entries(sizes).map(([key, value]) => `${key}: ${value}`), ...reads.map((entry) => `plan: ${entry.planSummary} docsExamined=${entry.docsExamined} keysExamined=${entry.keysExamined} ${entry.millis} ms`)].join('\n  ')}\n`)
}, 120_000)
