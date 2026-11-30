import { Types } from 'mongoose'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CustomExerciseModel } from '../src/models/custom-exercise.js'
import { UserModel } from '../src/models/user.js'
import { WorkoutRoutineModel } from '../src/models/workout-routine.js'
import { WorkoutSessionModel } from '../src/models/workout-session.js'
import { createClient, validProfile, validRegistration, type TestClient } from './support/client.js'
import { startTestDatabase } from './support/mongo.js'
import { sessionData, sessionExercise, doneSet } from './support/workouts.js'
import { startTestApp, type RunningServer } from './helpers.js'

/**
 * FIT-45 security review of the Workout Management API, endpoint by endpoint: authentication,
 * another account's data, CSRF, operator injection in queries, malformed ids, mass assignment and
 * request size. Every refused request must also leave the data unchanged.
 */
const generous = { windowMs: 60_000, limit: 10_000 }
const ME = '/api/users/me'

let db: Awaited<ReturnType<typeof startTestDatabase>>
let running: RunningServer
let alex: TestClient
let sam: TestClient
let alexId: Types.ObjectId
const ids = { custom: '', routine: '', active: '', completed: '' }
type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any -- test responses

async function register(email: string) {
  const client = createClient(running.url)
  expect((await client.post('/api/auth/register', validRegistration({ email, profile: validProfile() }))).status).toBe(201)
  return client
}

/** Everything Alex owns, as stored: compared before and after each attack. */
async function alexData() {
  const [custom, routines, sessions] = await Promise.all([
    CustomExerciseModel.find({ userId: alexId }).lean(),
    WorkoutRoutineModel.find({ userId: alexId }).lean(),
    WorkoutSessionModel.find({ userId: alexId }).lean(),
  ])
  return JSON.stringify({ custom, routines, sessions })
}

beforeAll(async () => {
  db = await startTestDatabase()
  running = await startTestApp({ authRateLimits: { register: generous, loginPerIp: generous, loginPerEmail: generous }, rateLimit: generous, sessionWriteLimit: generous })
  alex = await register('alex@example.com')
  sam = await register('sam@example.com')
  alexId = (await UserModel.findOne({ email: 'alex@example.com' }).lean())!._id
  ids.custom = (await alex.post<Json>(`${ME}/custom-exercises`, { name: 'Cable Fly', loadType: 'external', loading: 'paired', equipment: 'cable' })).body.id
  ids.routine = (
    await alex.post<Json>(`${ME}/workout-routines`, {
      name: 'Push Day',
      exercises: [{ itemId: 'bench', source: 'catalog', exerciseId: 'chest.barbell-bench-press', restSeconds: 90, sets: [{ setId: 'b1', type: 'normal', reps: 8, weightKg: 60 }] }],
    })
  ).body.id
  ids.completed = String(
    (await WorkoutSessionModel.create(sessionData(alexId, { status: 'completed', finishedAt: new Date(Date.now() - 4 * 3_600_000), exercises: [sessionExercise([doneSet(0, 1, { weightKg: 60, reps: 8 })])] })))._id,
  )
  ids.active = (await alex.post<Json>(`${ME}/workout-sessions`, { routineId: ids.routine, startKey: 'security-start-key-01', clientStartedAt: new Date().toISOString(), timeZone: 'UTC' })).body.session.id
})
afterAll(async () => {
  await running.close()
  await db.stop()
})

const benchItem = { itemId: 'bench', source: 'catalog', exerciseId: 'chest.barbell-bench-press', restSeconds: 90, sets: [{ setId: 'b1', type: 'normal', reps: 8, weightKg: 60 }] }

/** Every workout endpoint, with Alex's ids and a valid body (so refusals come from ownership, not validation). */
const endpoints = (): { method: string; path: string; json?: unknown }[] => [
  { method: 'GET', path: `${ME}/custom-exercises` },
  { method: 'POST', path: `${ME}/custom-exercises`, json: { name: 'X', loadType: 'external', loading: 'bilateral' } },
  { method: 'PATCH', path: `${ME}/custom-exercises/${ids.custom}`, json: { revision: 0, name: 'Stolen' } },
  { method: 'DELETE', path: `${ME}/custom-exercises/${ids.custom}` },
  { method: 'GET', path: `${ME}/workout-routines` },
  { method: 'POST', path: `${ME}/workout-routines`, json: { name: 'X', exercises: [] } },
  { method: 'GET', path: `${ME}/workout-routines/${ids.routine}` },
  { method: 'PUT', path: `${ME}/workout-routines/${ids.routine}`, json: { revision: 0, name: 'Stolen', exercises: [benchItem] } },
  { method: 'DELETE', path: `${ME}/workout-routines/${ids.routine}` },
  { method: 'POST', path: `${ME}/workout-routines/${ids.routine}/duplicate` },
  { method: 'POST', path: `${ME}/workout-sessions`, json: { routineId: ids.routine, startKey: 'attack-start-key-0001', clientStartedAt: new Date().toISOString(), timeZone: 'UTC' } },
  { method: 'GET', path: `${ME}/workout-sessions?status=completed` },
  { method: 'GET', path: `${ME}/workout-sessions/active` },
  { method: 'GET', path: `${ME}/workout-sessions/exercise-context?keys=catalog:chest.barbell-bench-press` },
  { method: 'GET', path: `${ME}/workout-sessions/${ids.active}` },
  { method: 'GET', path: `${ME}/workout-sessions/${ids.completed}` },
  { method: 'PUT', path: `${ME}/workout-sessions/${ids.active}`, json: { revision: 0, restTimer: null, exercises: [] } },
  { method: 'POST', path: `${ME}/workout-sessions/${ids.active}/complete`, json: { revision: 0, finishedAt: new Date().toISOString() } },
  { method: 'DELETE', path: `${ME}/workout-sessions/${ids.active}` },
  { method: 'DELETE', path: `${ME}/workout-sessions/${ids.completed}?status=completed` },
  { method: 'GET', path: `${ME}/exercise-progress/catalog:chest.barbell-bench-press` },
  { method: 'GET', path: `${ME}/exercise-progress/catalog:chest.barbell-bench-press/weekly?range=all&timeZone=UTC` },
  { method: 'GET', path: `${ME}/personal-records` },
  { method: 'GET', path: `${ME}/workout-analytics/weekly?range=all&timeZone=UTC` },
]

describe('authentication', () => {
  it('every workout endpoint answers 401 without a session and changes nothing', async () => {
    const before = await alexData()
    const anonymous = createClient(running.url)
    for (const { method, path, json } of endpoints()) {
      const response = await anonymous.request(method, path, { json })
      expect(response.status, `${method} ${path}`).toBe(401)
    }
    expect(await alexData()).toBe(before)
  })
})

describe('another account', () => {
  it("never reads or changes Alex's data through any endpoint", async () => {
    const before = await alexData()
    for (const { method, path, json } of endpoints()) {
      const response = await sam.request<Json>(method, path, { json })
      const text = JSON.stringify(response.body ?? null)
      // Sam's own lists are empty; anything addressed by Alex's ids is 404 (never 403, which would confirm it exists).
      expect(text, `${method} ${path}`).not.toContain(ids.routine)
      expect(text, `${method} ${path}`).not.toContain(ids.custom)
      expect(text, `${method} ${path}`).not.toContain(ids.active)
      expect(text, `${method} ${path}`).not.toContain(ids.completed)
      expect(text, `${method} ${path}`).not.toContain('Push Day')
      if (path.includes(ids.custom) || path.includes(ids.routine) || path.includes(ids.active) || path.includes(ids.completed)) {
        expect(response.status, `${method} ${path}`).toBe(404)
      }
    }
    expect(await alexData()).toBe(before)
  })
})

describe('CSRF', () => {
  it('refuses writes from another origin or without an Origin header', async () => {
    const before = await alexData()
    const cookie = [...alex.jar].map(([name, value]) => `${name}=${value}`).join('; ')
    for (const origin of ['https://evil.example', null]) {
      const forged = createClient(running.url, { origin, headers: { Cookie: cookie } })
      for (const { method, path, json } of endpoints().filter((endpoint) => endpoint.method !== 'GET')) {
        const response = await forged.request(method, path, { json })
        expect(response.status, `${origin} ${method} ${path}`).toBe(403)
      }
    }
    expect(await alexData()).toBe(before)
  })
})

describe('input handling', () => {
  it('bracket query keys are plain names (Express 5 "simple" parser): no operator objects ever reach a query', async () => {
    // `status[$ne]` is just an unknown parameter: the list stays completed workouts only, never the active one.
    const response = await alex.get<Json>(`${ME}/workout-sessions?status[$ne]=active&before[$gt]=&limit[$gt]=1`)
    expect(response.status).toBe(200)
    expect(response.body.sessions.map((session: Json) => session.id)).toEqual([ids.completed])
  })

  it('invalid query values are refused with field errors, never a server error', async () => {
    const attacks = [
      `${ME}/workout-sessions?status=active`,
      `${ME}/workout-sessions?status=completed&limit=1e9`,
      `${ME}/workout-sessions?status=completed&limit=0`,
      `${ME}/workout-sessions?status=completed&before=not-a-cursor`,
      `${ME}/workout-sessions?status=completed&before=${Buffer.from(JSON.stringify({ d: { $gt: '' }, s: 0, i: 'x' })).toString('base64url')}`,
      `${ME}/workout-sessions/exercise-context?keys=`,
      `${ME}/workout-analytics/weekly?range=5&timeZone=UTC`,
      `${ME}/workout-analytics/weekly?range=all&timeZone=Not/AZone`,
      `${ME}/exercise-progress/catalog:chest.barbell-bench-press/weekly?range=99&timeZone=UTC`,
      `${ME}/exercise-progress/catalog:chest.barbell-bench-press?limit=0`,
      `${ME}/exercise-progress/catalog:chest.barbell-bench-press?limit=201`,
    ]
    for (const path of attacks) {
      const response = await alex.get<Json>(path)
      expect(response.status, path).toBe(400)
      expect(response.body.error.code, path).toBe('VALIDATION_FAILED')
    }
  })

  it('malformed or unknown ids and keys are 404, never a server error', async () => {
    for (const path of [
      `${ME}/workout-sessions/not-an-id`,
      `${ME}/workout-sessions/${new Types.ObjectId()}`,
      `${ME}/workout-routines/%7B%22%24gt%22%3A%22%22%7D`,
      `${ME}/exercise-progress/not-a-key`,
    ]) {
      expect((await alex.get(path)).status, path).toBe(404)
    }
    // A well-formed key that isn't Alex's (or no longer exists) reads as "no workouts": nothing tells whether it exists.
    for (const key of [`custom:${new Types.ObjectId()}`, 'catalog:chest.no-such-exercise']) {
      const unknown = await alex.get<Json>(`${ME}/exercise-progress/${key}`)
      expect(unknown.status, key).toBe(200)
      expect(unknown.body, key).toMatchObject({ name: null, series: [], previous: null })
    }
    expect((await alex.delete(`${ME}/workout-sessions/not-an-id?status=completed`)).status).toBe(404)
    expect((await alex.delete(`${ME}/workout-sessions/${ids.completed}?status=everything`)).status).toBe(400)
  })

  it('mass assignment: server-owned fields are refused, never stored', async () => {
    const before = await alexData()
    const start = { routineId: ids.routine, startKey: 'mass-assign-key-0001', clientStartedAt: new Date().toISOString(), timeZone: 'UTC' }
    const attempts: [string, string, unknown][] = [
      ['POST', `${ME}/workout-sessions`, { ...start, userId: String(new Types.ObjectId()) }],
      ['POST', `${ME}/workout-sessions`, { ...start, status: 'completed' }],
      ['POST', `${ME}/workout-sessions`, { ...start, summary: { volumeKg: 1e9 } }],
      ['PUT', `${ME}/workout-sessions/${ids.active}`, { revision: 0, restTimer: null, exercises: [], userId: String(new Types.ObjectId()) }],
      ['PUT', `${ME}/workout-sessions/${ids.active}`, { revision: 0, restTimer: null, exercises: [], status: 'completed' }],
      ['PUT', `${ME}/workout-sessions/${ids.active}`, { revision: 0, restTimer: null, exercises: [], summary: {} }],
      ['POST', `${ME}/workout-sessions/${ids.active}/complete`, { revision: 0, finishedAt: new Date().toISOString(), summary: { volumeKg: 1e9 } }],
      ['POST', `${ME}/workout-routines`, { name: 'X', exercises: [], userId: String(new Types.ObjectId()) }],
      ['POST', `${ME}/workout-routines`, { name: 'X', exercises: [], lastPerformedAt: new Date().toISOString() }],
      ['PATCH', `${ME}/custom-exercises/${ids.custom}`, { userId: String(new Types.ObjectId()) }],
    ]
    for (const [method, path, json] of attempts) {
      const response = await alex.request<Json>(method, path, { json })
      expect(response.status, `${method} ${path} ${JSON.stringify(json)}`).toBe(400)
    }
    expect(await alexData()).toBe(before)
  })

  it('a request body over the 100 KB limit is refused before it is parsed', async () => {
    const response = await alex.request<Json>('PUT', `${ME}/workout-sessions/${ids.active}`, {
      rawBody: JSON.stringify({ revision: 0, restTimer: null, exercises: [], padding: 'x'.repeat(110_000) }),
      headers: { 'Content-Type': 'application/json' },
    })
    expect(response.status).toBe(413)
  })
})

describe('rate limits', () => {
  it('workout writes are limited per user (429 with Retry-After), reads are not', async () => {
    const limited = await startTestApp({ authRateLimits: { register: generous, loginPerIp: generous, loginPerEmail: generous }, rateLimit: generous, sessionWriteLimit: { windowMs: 60_000, limit: 3 } })
    try {
      const client = createClient(limited.url)
      expect((await client.post('/api/auth/register', validRegistration({ email: 'kim@example.com', profile: validProfile() }))).status).toBe(201)
      const statuses: number[] = []
      for (let i = 0; i < 5; i += 1) statuses.push((await client.delete(`${ME}/workout-sessions/${new Types.ObjectId()}`)).status)
      expect(statuses).toEqual([404, 404, 404, 429, 429])
      const refused = await client.delete(`${ME}/workout-sessions/${new Types.ObjectId()}`)
      expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0)
      expect((await client.get(`${ME}/workout-sessions/active`)).status).toBe(204)
    } finally {
      await limited.close()
    }
  })
})

describe('data integrity under concurrency', () => {
  it('parallel deletes and a parallel finish keep the history and the routine consistent', async () => {
    const routineId = new Types.ObjectId(ids.routine)
    const older = await WorkoutSessionModel.create(
      sessionData(alexId, { routineId, status: 'completed', startedAt: new Date(Date.now() - 3 * 86_400_000), finishedAt: new Date(Date.now() - 3 * 86_400_000 + 3_600_000), exercises: [] }),
    )
    const newer = await WorkoutSessionModel.create(
      sessionData(alexId, { routineId, status: 'completed', startedAt: new Date(Date.now() - 2 * 86_400_000), finishedAt: new Date(Date.now() - 2 * 86_400_000 + 3_600_000), exercises: [] }),
    )
    const [first, second, finished] = await Promise.all([
      alex.delete(`${ME}/workout-sessions/${newer._id}?status=completed`),
      alex.delete(`${ME}/workout-sessions/${newer._id}?status=completed`),
      alex.post<Json>(`${ME}/workout-sessions/${ids.active}/complete`, { revision: 0, finishedAt: new Date().toISOString() }),
    ])
    expect([first.status, second.status].sort()).toEqual([204, 404])
    expect(finished.status).toBe(200)
    const activeStart = new Date(finished.body.session.startedAt).getTime()
    expect((await WorkoutRoutineModel.findById(routineId).lean())!.lastPerformedAt!.getTime()).toBe(activeStart)

    // Deleting the latest workout falls back to the one before it; deleting the last one clears the date.
    expect((await alex.delete(`${ME}/workout-sessions/${ids.active}?status=completed`)).status).toBe(204)
    expect((await WorkoutRoutineModel.findById(routineId).lean())!.lastPerformedAt!.getTime()).toBe(older.startedAt.getTime())
    expect((await alex.delete(`${ME}/workout-sessions/${older._id}?status=completed`)).status).toBe(204)
    expect((await WorkoutRoutineModel.findById(routineId).lean())!.lastPerformedAt).toBeUndefined()
  })
})
