import mongoose from 'mongoose'
import sharp from 'sharp'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { parseAccountDeletion } from '../src/auth/validation.js'
import { FitnessProfileModel } from '../src/models/fitness-profile.js'
import { SessionModel } from '../src/models/session.js'
import { toPublicUser, UserModel } from '../src/models/user.js'
import { WeightEntryModel } from '../src/models/weight-entry.js'
import { CustomExerciseModel } from '../src/models/custom-exercise.js'
import { WorkoutRoutineModel } from '../src/models/workout-routine.js'
import { WorkoutSessionModel } from '../src/models/workout-session.js'
import { lockAccountForWrite } from '../src/services/account-write-guard.js'
import type { Logger } from '../src/utils/logger.js'
import { APP_ORIGIN, createClient, validRegistration, type TestClient } from './support/client.js'
import { createMemoryImageStore } from './support/image-store.js'
import { startTestDatabase } from './support/mongo.js'
import { startTestApp, type RunningServer } from './helpers.js'
import { at, doneSet, routineData, sessionData, sessionExercise } from './support/workouts.js'

const generous = { windowMs: 60_000, limit: 10_000 }
const PASSWORD = 'correct horse battery staple'

const logLines: string[] = []
const capturingLogger: Logger = {
  debug: (message, fields) => logLines.push(JSON.stringify({ message, fields })),
  info: (message, fields) => logLines.push(JSON.stringify({ message, fields })),
  warn: (message, fields) => logLines.push(JSON.stringify({ message, fields })),
  error: (message, fields) => logLines.push(JSON.stringify({ message, fields })),
}

let db: Awaited<ReturnType<typeof startTestDatabase>>
const memory = createMemoryImageStore()
let running: RunningServer
let strict: RunningServer

beforeAll(async () => {
  db = await startTestDatabase()
  const limits = { register: generous, loginPerIp: generous, loginPerEmail: generous, imageUpload: generous }
  running = await startTestApp({ authRateLimits: { ...limits, accountDeletion: generous }, rateLimit: generous, logger: capturingLogger, imageStore: memory.store })
  // Production account-deletion limit (5 failures per 15 minutes per user).
  strict = await startTestApp({ authRateLimits: limits, rateLimit: generous, imageStore: memory.store })
})
afterAll(async () => {
  await running.close()
  await strict.close()
  await db.stop()
})
afterEach(async () => {
  logLines.length = 0
  memory.objects.clear()
  await db.clear()
})

type ErrorBody = { error: { code: string; fields?: Record<string, string> } }

async function signUp(server: RunningServer, email: string): Promise<TestClient> {
  const client = createClient(server.url)
  expect((await client.post('/api/auth/register', validRegistration({ email }))).status).toBe(201)
  return client
}

async function addData(server: RunningServer, client: TestClient) {
  expect((await client.post('/api/users/me/weight-entries', { date: '2026-11-01', weightKg: 63 })).status).toBe(201)
  const cookie = [...client.jar].map(([name, value]) => `${name}=${value}`).join('; ')
  for (const kind of ['avatar', 'cover']) {
    const body = await sharp({ create: { width: 1200, height: 600, channels: 3, background: '#336699' } }).jpeg().toBuffer()
    const response = await fetch(`${server.url}/api/users/me/images/${kind}`, {
      method: 'PUT',
      headers: { Origin: APP_ORIGIN, 'Content-Type': 'image/jpeg', Cookie: cookie },
      body: new Uint8Array(body),
    })
    expect(response.status).toBe(200)
  }
}

const deleteAccount = (client: TestClient, json: unknown, headers?: Record<string, string>) =>
  client.request<ErrorBody>('DELETE', '/api/users/me', { json, headers })

describe('parseAccountDeletion', () => {
  it('needs the password and nothing else', () => {
    expect(parseAccountDeletion({ password: PASSWORD })).toEqual({ password: PASSWORD })
    expect(() => parseAccountDeletion({})).toThrow()
    expect(() => parseAccountDeletion({ password: '' })).toThrow()
    expect(() => parseAccountDeletion({ password: PASSWORD, userId: 'x' })).toThrow()
  })
})

describe('DELETE /api/users/me', () => {
  it('deletes the account and all its data, signs out every device and removes its images', async () => {
    const alex = await signUp(running, 'alex@example.com')
    await addData(running, alex)
    const otherDevice = createClient(running.url)
    await otherDevice.post('/api/auth/login', { email: 'alex@example.com', password: PASSWORD })
    const sam = await signUp(running, 'sam@example.com')
    await addData(running, sam)
    const alexId = (await UserModel.findOne({ email: 'alex@example.com' }).lean())!._id
    expect(memory.objects.size).toBe(4)

    const response = await deleteAccount(alex, { password: PASSWORD })
    expect(response.status).toBe(204)
    expect(response.setCookies.join()).toMatch(/fa_session=;/)

    expect(await UserModel.countDocuments({ _id: alexId })).toBe(0)
    expect(await FitnessProfileModel.countDocuments({ userId: alexId })).toBe(0)
    expect(await WeightEntryModel.countDocuments({ userId: alexId })).toBe(0)
    expect(await SessionModel.countDocuments({ userId: alexId })).toBe(0)
    expect([...memory.objects.keys()].some((key) => key.includes(alexId.toString()))).toBe(false)
    expect((await otherDevice.get('/api/auth/me')).status).toBe(401)
    expect((await alex.post('/api/auth/login', { email: 'alex@example.com', password: PASSWORD })).status).toBe(401)

    // Other users are untouched.
    expect(memory.objects.size).toBe(2)
    expect((await sam.get('/api/auth/me')).status).toBe(200)
    expect((await sam.get<{ total: number }>('/api/users/me/weight-entries')).body.total).toBe(2)

    // The email is free again.
    expect((await createClient(running.url).post('/api/auth/register', validRegistration({ email: 'alex@example.com' }))).status).toBe(201)
  })

  it('requires the correct password and changes nothing otherwise', async () => {
    const alex = await signUp(running, 'alex@example.com')
    const wrong = await deleteAccount(alex, { password: 'not my password at all' })
    expect(wrong.status).toBe(400)
    expect(wrong.body.error.fields).toEqual({ password: 'Your password is incorrect.' })
    const missing = await deleteAccount(alex, {})
    expect(missing.body.error.fields).toEqual({ password: 'Enter your password.' })
    expect((await deleteAccount(alex, { password: PASSWORD, email: 'sam@example.com' })).status).toBe(400)
    expect((await deleteAccount(alex, { password: '\ud800' })).status).toBe(400)
    expect(await UserModel.countDocuments()).toBe(1)
    expect((await alex.get('/api/auth/me')).status).toBe(200)
  })

  it('needs a session and an allowed origin', async () => {
    expect((await deleteAccount(createClient(running.url), { password: PASSWORD })).status).toBe(401)
    const alex = await signUp(running, 'alex@example.com')
    expect((await deleteAccount(alex, { password: PASSWORD }, { Origin: 'https://evil.example' })).status).toBe(403)
    expect(await UserModel.countDocuments()).toBe(1)
  })

  it('limits wrong passwords per user', async () => {
    const alex = await signUp(strict, 'alex@example.com')
    for (let attempt = 0; attempt < 5; attempt += 1) expect((await deleteAccount(alex, { password: 'wrong password number x' })).status).toBe(400)
    expect((await deleteAccount(alex, { password: PASSWORD })).status).toBe(429)
    expect(await UserModel.countDocuments()).toBe(1)
  })

  it('still deletes the account when storage is unavailable, and logs the leftover files', async () => {
    const alex = await signUp(running, 'alex@example.com')
    await addData(running, alex)
    memory.failNext('deletePrefix')
    expect((await deleteAccount(alex, { password: PASSWORD })).status).toBe(204)
    expect(await UserModel.countDocuments()).toBe(0)
    expect(logLines.join('\n')).toMatch(/profile images could not be removed from storage.*users\/[0-9a-f]{24}\//)
    expect(logLines.join('\n')).not.toMatch(/correct horse/)
  })
})

describe('account deletion and workout data (FIT-30)', () => {
  const userIdOf = async (email: string) => (await UserModel.findOne({ email }).lean())!._id

  async function addWorkoutData(userId: mongoose.Types.ObjectId) {
    await CustomExerciseModel.create({ userId, name: 'Landmine Press', loadType: 'external', loading: 'bilateral' })
    await WorkoutRoutineModel.create(routineData(userId))
    await WorkoutSessionModel.create(sessionData(userId, { status: 'completed', finishedAt: at(5), exercises: [sessionExercise([doneSet(1, 2)])] }))
    await WorkoutSessionModel.create(sessionData(userId))
  }
  const workoutCounts = (userId: mongoose.Types.ObjectId) =>
    Promise.all([CustomExerciseModel, WorkoutRoutineModel, WorkoutSessionModel].map((model) => (model as typeof CustomExerciseModel).countDocuments({ userId })))

  it("deletes the user's custom exercises, routines and active and completed workouts, and nobody else's", async () => {
    const alex = await signUp(running, 'alex@example.com')
    await signUp(running, 'sam@example.com')
    const [alexId, samId] = [await userIdOf('alex@example.com'), await userIdOf('sam@example.com')]
    await addWorkoutData(alexId)
    await addWorkoutData(samId)
    expect(await workoutCounts(alexId)).toEqual([1, 1, 2])

    expect((await deleteAccount(alex, { password: PASSWORD })).status).toBe(204)
    expect(await workoutCounts(alexId)).toEqual([0, 0, 0])
    expect(await workoutCounts(samId)).toEqual([1, 1, 2])
  })

  it('a workout write that locked the account first is committed, then removed by the deletion (no orphans)', async () => {
    const alex = await signUp(running, 'alex@example.com')
    const alexId = await userIdOf('alex@example.com')
    const session = await mongoose.startSession()
    session.startTransaction()
    await lockAccountForWrite(alexId, session)
    await WorkoutRoutineModel.create([routineData(alexId)], { session })

    const deletion = deleteAccount(alex, { password: PASSWORD })
    let deletionFinished = false
    void deletion.then(() => (deletionFinished = true))
    // Let the deletion verify the password and reach its transaction while the write is still open:
    // it conflicts on the user document and keeps retrying instead of committing around the write.
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    expect(deletionFinished).toBe(false)
    await session.commitTransaction()
    await session.endSession()

    expect((await deletion).status).toBe(204)
    expect(await UserModel.countDocuments({ _id: alexId })).toBe(0)
    expect(await workoutCounts(alexId)).toEqual([0, 0, 0])
  })

  it('a workout write after the deletion is refused (401) and creates nothing', async () => {
    const alex = await signUp(running, 'alex@example.com')
    const alexId = await userIdOf('alex@example.com')
    expect((await deleteAccount(alex, { password: PASSWORD })).status).toBe(204)

    const session = await mongoose.startSession()
    await expect(
      session.withTransaction(async () => {
        await lockAccountForWrite(alexId, session)
        await WorkoutRoutineModel.create([routineData(alexId)], { session })
      }),
    ).rejects.toMatchObject({ status: 401, code: 'UNAUTHENTICATED' })
    await session.endSession()
    expect(await workoutCounts(alexId)).toEqual([0, 0, 0])
  })

  it('never exposes the internal write-guard counter in any response that carries the user', async () => {
    const alex = await signUp(running, 'alex@example.com')
    const alexId = await userIdOf('alex@example.com')
    const before = (await UserModel.findById(alexId).lean())!.updatedAt
    await mongoose.connection.transaction((session) => lockAccountForWrite(alexId, session))
    await mongoose.connection.transaction((session) => lockAccountForWrite(alexId, session))
    // The guard is not an account change: updatedAt stays the same.
    expect((await UserModel.findById(alexId).lean())!.updatedAt).toEqual(before)

    const responses = [
      await alex.get('/api/auth/me'),
      await alex.patch('/api/users/me', { name: 'Alex Renamed' }),
      await alex.get('/api/auth/sessions'),
      await createClient(running.url).post('/api/auth/login', { email: 'alex@example.com', password: PASSWORD }),
      await alex.post('/api/auth/password', { currentPassword: PASSWORD, newPassword: 'another long passphrase 42' }),
    ]
    for (const response of responses) {
      expect(response.status).toBeLessThan(300)
      expect(JSON.stringify(response.body)).not.toMatch(/writeGuard/i)
      expect(JSON.stringify([...response.headers.entries()])).not.toMatch(/writeGuard/i)
    }
    // Excluded from ordinary reads of the user document too; present only when explicitly selected.
    expect((await UserModel.findById(alexId).lean())!).not.toHaveProperty('writeGuard')
    expect((await UserModel.findOne({ email: 'alex@example.com' }).lean())!).not.toHaveProperty('writeGuard')
    const withGuard = (await UserModel.findById(alexId).select('+writeGuard').lean())!
    expect(withGuard.writeGuard).toBe(2)
    // The one serializer every user-returning endpoint uses copies an explicit list of fields only.
    expect(Object.keys(toPublicUser(withGuard, true)).sort()).toEqual(['avatarUrl', 'coverUrl', 'createdAt', 'email', 'id', 'name', 'onboardingCompleted'])
  })
})
