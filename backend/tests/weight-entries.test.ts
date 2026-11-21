import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { hashPassword } from '../src/auth/password.js'
import { FitnessProfileModel } from '../src/models/fitness-profile.js'
import { UserModel } from '../src/models/user.js'
import { WeightEntryModel } from '../src/models/weight-entry.js'
import type { Logger } from '../src/utils/logger.js'
import { latestEntryDate, readEntryDate, utcToday } from '../src/weight/dates.js'
import { parseWeightEntry, parseWeightEntryUpdate, readEntryId } from '../src/weight/validation.js'
import { createClient, validProfile, validRegistration, type TestClient } from './support/client.js'
import { startTestDatabase } from './support/mongo.js'
import { startTestApp, type RunningServer } from './helpers.js'

const generous = { windowMs: 60_000, limit: 10_000 }
const ENTRIES = '/api/users/me/weight-entries'
const PROFILE = '/api/users/me/fitness-profile'
const PASSWORD = 'correct horse battery staple'

const logLines: string[] = []
const capturingLogger: Logger = {
  debug: (message, fields) => logLines.push(JSON.stringify({ message, fields })),
  info: (message, fields) => logLines.push(JSON.stringify({ message, fields })),
  warn: (message, fields) => logLines.push(JSON.stringify({ message, fields })),
  error: (message, fields) => logLines.push(JSON.stringify({ message, fields })),
}

let db: Awaited<ReturnType<typeof startTestDatabase>>
let running: RunningServer

beforeAll(async () => {
  db = await startTestDatabase()
  running = await startTestApp({
    authRateLimits: { register: generous, loginPerIp: generous, loginPerEmail: generous },
    rateLimit: generous,
    logger: capturingLogger,
  })
})
afterAll(async () => {
  await running.close()
  await db.stop()
})
afterEach(async () => {
  vi.restoreAllMocks()
  logLines.length = 0
  await db.clear()
})

interface Entry {
  id: string
  date: string
  weightKg: number
  createdAt: string
  updatedAt: string
}
type ListBody = { entries: Entry[]; total: number }
type ChangeBody = { entry: Entry; profile: { weightKg: number } }
type ErrorBody = { error: { code: string; message: string; fields?: Record<string, string> } }

/** Today minus `days`, as YYYY-MM-DD (UTC). */
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)

async function registered(email = 'alex@example.com', profile: Record<string, unknown> = {}): Promise<TestClient> {
  const client = createClient(running.url)
  const response = await client.post('/api/auth/register', validRegistration({ email, profile: validProfile(profile) }))
  expect(response.status).toBe(201)
  return client
}

const list = async (client: TestClient) => (await client.get<ListBody>(ENTRIES)).body
const storedWeight = async (email = 'alex@example.com') => {
  const user = await UserModel.findOne({ email }).lean()
  return (await FitnessProfileModel.findOne({ userId: user!._id }).lean())!.weightKg
}

describe('dates and validation (units)', () => {
  const now = new Date('2026-11-21T22:00:00Z')

  it('accepts real calendar days from 1900 up to the latest day anywhere (UTC+14)', () => {
    expect(latestEntryDate(now)).toBe('2026-11-22')
    expect(utcToday(now)).toBe('2026-11-21')
    for (const date of ['1900-01-01', '2024-02-29', '2026-11-22']) expect(readEntryDate(date, {}, 'date', now)).toBe(date)
  })

  it.each([
    [undefined, 'Enter a date.'],
    ['', 'Enter a date.'],
    [20261121, 'Enter a date.'],
    ['21/11/2026', 'Enter a valid date.'],
    ['2026-11-21T10:00:00Z', 'Enter a valid date.'],
    ['2025-02-29', 'Enter a valid date.'],
    ['2026-13-01', 'Enter a valid date.'],
    ['1899-12-31', 'Enter a date after 1900.'],
    ['2026-11-23', 'The date can’t be in the future.'],
  ])('rejects %j: %s', (value, message) => {
    const fields: Record<string, string> = {}
    expect(readEntryDate(value, fields, 'date', now)).toBeUndefined()
    expect(fields).toEqual({ date: message })
  })

  it('applies the FIT-12 weight rules and rounds to 0.1 kg', () => {
    expect(parseWeightEntry({ date: '2026-11-01', weightKg: 72.46 }, now)).toEqual({ date: '2026-11-01', weightKg: 72.5 })
    for (const weightKg of [29.9, 300.1, '72', null, Number.NaN]) {
      expect(() => parseWeightEntry({ date: '2026-11-01', weightKg }, now)).toThrow()
    }
  })

  it('rejects unknown fields, including attempts to set the owner', () => {
    expect(() => parseWeightEntry({ date: '2026-11-01', weightKg: 70, userId: 'x' }, now)).toThrow(/Unexpected field: userId/)
    expect(() => parseWeightEntryUpdate({}, now)).toThrow(/at least one field/)
    expect(parseWeightEntryUpdate({ weightKg: 71 }, now)).toEqual({ weightKg: 71 })
  })

  it('treats a malformed entry id as not found', () => {
    for (const id of [undefined, 'abc', '../x', '0'.repeat(25)]) expect(() => readEntryId(id)).toThrow(/doesn’t exist/)
    expect(readEntryId('64b7f0c2a1b2c3d4e5f60718')).toBe('64b7f0c2a1b2c3d4e5f60718')
  })
})

describe('the weight saved at sign-up, onboarding and on the profile is recorded', () => {
  it('registration records the first entry, dated weighedOn (the user’s day) or else the UTC day', async () => {
    const alex = await registered('alex@example.com', { weighedOn: daysAgo(1) })
    expect((await list(alex)).entries).toMatchObject([{ date: daysAgo(1), weightKg: 61.5 }])
    const sam = await registered('sam@example.com')
    expect((await list(sam)).entries).toMatchObject([{ date: utcToday(), weightKg: 61.5 }])
    // weighedOn is never stored on the profile.
    for (const profile of await FitnessProfileModel.find().lean()) expect(profile).not.toHaveProperty('weighedOn')
  })

  it('onboarding (accounts created before FIT-12) records the first entry too', async () => {
    await UserModel.create({ email: 'legacy@example.com', name: 'Legacy', passwordHash: await hashPassword(PASSWORD) })
    const client = createClient(running.url)
    await client.post('/api/auth/login', { email: 'legacy@example.com', password: PASSWORD })
    expect((await client.post(PROFILE, validProfile({ weightKg: 90, weighedOn: daysAgo(0) }))).status).toBe(201)
    expect((await list(client)).entries).toMatchObject([{ date: daysAgo(0), weightKg: 90 }])
  })

  it('saving a weight on the profile records (or replaces) that day’s entry', async () => {
    const client = await registered('alex@example.com', { weighedOn: daysAgo(10) })
    expect((await client.patch(PROFILE, { weightKg: 60.2, weighedOn: daysAgo(0) })).status).toBe(200)
    expect((await client.patch(PROFILE, { weightKg: 60.1, weighedOn: daysAgo(0) })).status).toBe(200)
    expect((await list(client)).entries.map((e) => [e.date, e.weightKg])).toEqual([
      [daysAgo(0), 60.1],
      [daysAgo(10), 61.5],
    ])
  })

  it('an older client saving a weight (no weighedOn) records the UTC day', async () => {
    const client = await registered('alex@example.com', { weighedOn: daysAgo(3) })
    await client.patch(PROFILE, { weightKg: 64 })
    expect((await list(client)).entries[0]).toMatchObject({ date: utcToday(), weightKg: 64 })
  })

  it('other profile edits create no entry, and weighedOn needs a weight', async () => {
    const client = await registered()
    await client.patch(PROFILE, { goal: 'fat_loss' })
    expect((await list(client)).total).toBe(1)
    const response = await client.patch<ErrorBody>(PROFILE, { goal: 'maintenance', weighedOn: daysAgo(0) })
    expect(response.status).toBe(400)
    expect(response.body.error.fields).toEqual({ weighedOn: 'Send weighedOn together with weightKg.' })
    const future = await client.patch<ErrorBody>(PROFILE, { weightKg: 70, weighedOn: '2999-01-01' })
    expect(future.body.error.fields).toEqual({ weighedOn: 'The date can’t be in the future.' })
    expect(await storedWeight()).toBe(61.5)
  })

  it('a failed profile save writes no entry (one transaction)', async () => {
    const client = await registered()
    // An old client's age for a profile with a birth year is refused (FIT-14): the weight in the same request must not be recorded.
    const response = await client.patch(PROFILE, { age: 30, weightKg: 99 })
    expect(response.status).toBe(400)
    expect((await list(client)).entries).toHaveLength(1)
    expect(await storedWeight()).toBe(61.5)
  })
})

describe('weight entries: add, list, edit, delete', () => {
  it('lists entries newest first, with the total', async () => {
    const client = await registered('alex@example.com', { weighedOn: daysAgo(30) })
    for (const [days, weightKg] of [[2, 60], [20, 61], [1, 59.5]] as const) {
      expect((await client.post(ENTRIES, { date: daysAgo(days), weightKg })).status).toBe(201)
    }
    const body = await list(client)
    expect(body.total).toBe(4)
    expect(body.entries.map((e) => e.date)).toEqual([daysAgo(1), daysAgo(2), daysAgo(20), daysAgo(30)])
    expect(Object.keys(body.entries[0]!).sort()).toEqual(['createdAt', 'date', 'id', 'updatedAt', 'weightKg'])
  })

  it('the latest entry is the current weight: adding a newer one updates the profile, an older one doesn’t', async () => {
    const client = await registered('alex@example.com', { weighedOn: daysAgo(5) })
    let response = await client.post<ChangeBody>(ENTRIES, { date: daysAgo(10), weightKg: 70 })
    expect(response.status).toBe(201)
    expect(response.body.profile.weightKg).toBe(61.5)
    response = await client.post<ChangeBody>(ENTRIES, { date: daysAgo(1), weightKg: 60.4 })
    expect(response.body).toMatchObject({ entry: { date: daysAgo(1), weightKg: 60.4 }, profile: { weightKg: 60.4 } })
    expect(await storedWeight()).toBe(60.4)
  })

  it('refuses a second entry for the same day and changes nothing', async () => {
    const client = await registered('alex@example.com', { weighedOn: daysAgo(0) })
    const response = await client.post<ErrorBody>(ENTRIES, { date: daysAgo(0), weightKg: 80 })
    expect(response.status).toBe(409)
    expect(response.body.error).toMatchObject({ code: 'WEIGHT_ENTRY_EXISTS', fields: { date: expect.stringMatching(/already have an entry/) } })
    expect((await list(client)).entries).toMatchObject([{ weightKg: 61.5 }])
    expect(await storedWeight()).toBe(61.5)
  })

  it('edits the weight or the date; the current weight follows the latest entry', async () => {
    const client = await registered('alex@example.com', { weighedOn: daysAgo(10) })
    const added = (await client.post<ChangeBody>(ENTRIES, { date: daysAgo(1), weightKg: 60 })).body.entry
    let response = await client.patch<ChangeBody>(`${ENTRIES}/${added.id}`, { weightKg: 59.8 })
    expect(response.body.profile.weightKg).toBe(59.8)
    // Moving it before the sign-up entry makes that one the latest again.
    response = await client.patch<ChangeBody>(`${ENTRIES}/${added.id}`, { date: daysAgo(20) })
    expect(response.body).toMatchObject({ entry: { id: added.id, date: daysAgo(20), weightKg: 59.8 }, profile: { weightKg: 61.5 } })
  })

  it('refuses moving an entry onto a day that already has one', async () => {
    const client = await registered('alex@example.com', { weighedOn: daysAgo(10) })
    const added = (await client.post<ChangeBody>(ENTRIES, { date: daysAgo(1), weightKg: 60 })).body.entry
    const response = await client.patch<ErrorBody>(`${ENTRIES}/${added.id}`, { date: daysAgo(10) })
    expect(response.status).toBe(409)
    expect((await list(client)).entries.map((e) => [e.date, e.weightKg])).toEqual([
      [daysAgo(1), 60],
      [daysAgo(10), 61.5],
    ])
  })

  it('deleting the latest entry makes the previous one current; deleting the last one keeps the weight', async () => {
    const client = await registered('alex@example.com', { weighedOn: daysAgo(10) })
    const added = (await client.post<ChangeBody>(ENTRIES, { date: daysAgo(1), weightKg: 60 })).body.entry
    let response = await client.delete<{ profile: { weightKg: number } }>(`${ENTRIES}/${added.id}`)
    expect(response.status).toBe(200)
    expect(response.body.profile.weightKg).toBe(61.5)

    const first = (await list(client)).entries[0]!
    await client.patch(`${ENTRIES}/${first.id}`, { weightKg: 63 })
    response = await client.delete(`${ENTRIES}/${first.id}`)
    expect(response.body.profile.weightKg).toBe(63)
    expect((await list(client)).total).toBe(0)
    expect(await storedWeight()).toBe(63)
  })

  it('validates input and reports every problem', async () => {
    const client = await registered()
    const response = await client.post<ErrorBody>(ENTRIES, { date: '2026-02-30', weightKg: 12 })
    expect(response.status).toBe(400)
    expect(response.body.error.fields).toEqual({ date: 'Enter a valid date.', weightKg: 'Weight must be between 30 and 300 kg.' })
    expect((await client.post(ENTRIES, { date: daysAgo(1), weightKg: 70, note: 'x' })).status).toBe(400)
    expect((await list(client)).total).toBe(1)
  })

  it('requires a fitness profile (accounts created before FIT-12 finish onboarding first)', async () => {
    await UserModel.create({ email: 'legacy@example.com', name: 'Legacy', passwordHash: await hashPassword(PASSWORD) })
    const client = createClient(running.url)
    await client.post('/api/auth/login', { email: 'legacy@example.com', password: PASSWORD })
    const response = await client.post<ErrorBody>(ENTRIES, { date: daysAgo(1), weightKg: 70 })
    expect(response.status).toBe(409)
    expect(response.body.error.code).toBe('ONBOARDING_REQUIRED')
    expect(await WeightEntryModel.countDocuments()).toBe(0)
    expect((await client.get<ListBody>(ENTRIES)).body).toEqual({ entries: [], total: 0 })
  })
})

describe('database', () => {
  it('has the unique one-entry-per-user-per-day index (created at start-up like the others)', async () => {
    const indexes = await WeightEntryModel.collection.indexes()
    expect(indexes).toContainEqual(expect.objectContaining({ key: { userId: 1, date: -1 }, unique: true }))
  })
})

describe('ownership, authentication and request rules', () => {
  it('users only ever see and change their own entries; others’ ids look like unknown ones', async () => {
    const alex = await registered('alex@example.com', { weighedOn: daysAgo(3) })
    const sam = await registered('sam@example.com', { weightKg: 80, weighedOn: daysAgo(3) })
    const samEntry = (await list(sam)).entries[0]!

    expect((await list(alex)).entries.map((e) => e.weightKg)).toEqual([61.5])
    for (const response of [
      await alex.patch<ErrorBody>(`${ENTRIES}/${samEntry.id}`, { weightKg: 50 }),
      await alex.delete<ErrorBody>(`${ENTRIES}/${samEntry.id}`),
      await alex.delete<ErrorBody>(`${ENTRIES}/64b7f0c2a1b2c3d4e5f60718`),
      await alex.delete<ErrorBody>(`${ENTRIES}/not-an-id`),
    ]) {
      expect(response.status).toBe(404)
      expect(response.body.error.code).toBe('WEIGHT_ENTRY_NOT_FOUND')
    }
    expect((await list(sam)).entries).toMatchObject([{ id: samEntry.id, weightKg: 80 }])
    expect(await storedWeight('sam@example.com')).toBe(80)
  })

  it('requires a session for every route', async () => {
    const anonymous = createClient(running.url)
    for (const response of [
      await anonymous.get(ENTRIES),
      await anonymous.post(ENTRIES, { date: daysAgo(1), weightKg: 70 }),
      await anonymous.patch(`${ENTRIES}/64b7f0c2a1b2c3d4e5f60718`, { weightKg: 70 }),
      await anonymous.delete(`${ENTRIES}/64b7f0c2a1b2c3d4e5f60718`),
    ]) {
      expect(response.status).toBe(401)
    }
  })

  it('refuses cross-site and non-JSON writes (CSRF rules as in FIT-11)', async () => {
    const client = await registered()
    expect((await client.post(ENTRIES, { date: daysAgo(1), weightKg: 70 }, { Origin: 'https://evil.example' })).status).toBe(403)
    expect((await client.request('POST', ENTRIES, { rawBody: `date=${daysAgo(1)}&weightKg=70`, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })).status).toBe(415)
    expect((await list(client)).total).toBe(1)
  })

  it('never logs weights or dates', async () => {
    const client = await registered('alex@example.com', { weightKg: 77.7, weighedOn: daysAgo(4) })
    await client.post(ENTRIES, { date: daysAgo(2), weightKg: 76.6 })
    await client.post(ENTRIES, { date: 'bad', weightKg: 1 })
    const log = logLines.join('\n')
    for (const value of ['77.7', '76.6', daysAgo(2), daysAgo(4)]) expect(log).not.toContain(value)
  })
})
