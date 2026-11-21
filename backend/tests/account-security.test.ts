import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { describeDevice } from '../src/auth/device.js'
import { verifyPassword } from '../src/auth/password.js'
import { parsePasswordChange } from '../src/auth/validation.js'
import { SessionModel } from '../src/models/session.js'
import { UserModel } from '../src/models/user.js'
import { LAST_ACTIVE_RESOLUTION_MS } from '../src/services/auth-service.js'
import type { Logger } from '../src/utils/logger.js'
import { createClient, validRegistration, type TestClient } from './support/client.js'
import { startTestDatabase } from './support/mongo.js'
import { startTestApp, type RunningServer } from './helpers.js'

const generous = { windowMs: 60_000, limit: 10_000 }
const PASSWORD = 'correct horse battery staple'
const NEW_PASSWORD = 'a different long passphrase'
const CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const SAFARI_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'

const logLines: string[] = []
const capturingLogger: Logger = {
  debug: (message, fields) => logLines.push(JSON.stringify({ message, fields })),
  info: (message, fields) => logLines.push(JSON.stringify({ message, fields })),
  warn: (message, fields) => logLines.push(JSON.stringify({ message, fields })),
  error: (message, fields) => logLines.push(JSON.stringify({ message, fields })),
}

let db: Awaited<ReturnType<typeof startTestDatabase>>
let running: RunningServer
let strict: RunningServer

beforeAll(async () => {
  db = await startTestDatabase()
  const authRateLimits = { register: generous, loginPerIp: generous, loginPerEmail: generous, passwordChange: generous }
  running = await startTestApp({ authRateLimits, rateLimit: generous, logger: capturingLogger })
  // Production password-change limit (5 failures per 15 minutes per user).
  strict = await startTestApp({ authRateLimits: { register: generous, loginPerIp: generous, loginPerEmail: generous }, rateLimit: generous })
})
afterAll(async () => {
  await running.close()
  await strict.close()
  await db.stop()
})
afterEach(async () => {
  vi.restoreAllMocks()
  logLines.length = 0
  await db.clear()
})

interface PublicSession {
  id: string
  device: string | null
  createdAt: string
  lastActiveAt: string | null
  current: boolean
}
type SessionsBody = { sessions: PublicSession[] }
type ErrorBody = { error: { code: string; message: string; fields?: Record<string, string> } }

async function register(url = running.url, userAgent = CHROME_WINDOWS): Promise<TestClient> {
  const client = createClient(url, { headers: { 'User-Agent': userAgent } })
  expect((await client.post('/api/auth/register', validRegistration())).status).toBe(201)
  return client
}

async function login(url = running.url, userAgent = SAFARI_IPHONE, password = PASSWORD): Promise<TestClient> {
  const client = createClient(url, { headers: { 'User-Agent': userAgent } })
  expect((await client.post('/api/auth/login', { email: 'alex@example.com', password })).status).toBe(200)
  return client
}

const signedIn = async (client: TestClient) => (await client.get('/api/auth/me')).status === 200

describe('device labels (units)', () => {
  it.each([
    [CHROME_WINDOWS, 'Chrome on Windows'],
    [SAFARI_IPHONE, 'Safari on iPhone'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15', 'Safari on macOS'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0', 'Edge on Windows'],
    ['Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36', 'Chrome on Android'],
    ['Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36', 'Samsung Internet on Android'],
    ['Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0', 'Firefox on Linux'],
    ['Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1', 'Chrome on iPad'],
    ['Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'Chrome on ChromeOS'],
    ['curl/8.5.0', undefined],
    ['', undefined],
    [undefined, undefined],
  ])('%s → %s', (userAgent, label) => {
    expect(describeDevice(userAgent)).toBe(label)
  })

  it('never returns any part of the User-Agent verbatim beyond the fixed labels', () => {
    expect(describeDevice(`Firefox/1 Windows <script>${'x'.repeat(10_000)}`)).toBe('Firefox on Windows')
  })
})

describe('password change validation (units)', () => {
  it('applies the registration rules to the new password', () => {
    const fieldsOf = (body: unknown) => {
      try {
        parsePasswordChange(body, 'alex@example.com')
        return {}
      } catch (error) {
        return (error as { fields?: Record<string, string> }).fields
      }
    }
    expect(fieldsOf({ currentPassword: '', newPassword: 'short' })).toEqual({
      currentPassword: 'Enter your current password.',
      newPassword: 'Use at least 12 characters.',
    })
    expect(fieldsOf({ currentPassword: PASSWORD, newPassword: 'x'.repeat(129) })).toEqual({ newPassword: 'Use at most 128 characters.' })
    expect(fieldsOf({ currentPassword: PASSWORD, newPassword: 'ALEX@example.com' })).toEqual({ newPassword: 'Your password can’t be your email address.' })
    expect(fieldsOf({ currentPassword: PASSWORD, newPassword: PASSWORD })).toEqual({ newPassword: 'Choose a password different from your current one.' })
    expect(fieldsOf({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD })).toEqual({})
    expect(() => parsePasswordChange({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD, email: 'x' }, 'a@b.c')).toThrow(/Unexpected field/)
  })
})

describe('active sessions', () => {
  it('lists the user’s sessions with a device label, the current one first, and no secrets', async () => {
    const laptop = await register()
    await login()
    const response = await laptop.get<SessionsBody>('/api/auth/sessions')
    expect(response.status).toBe(200)
    expect(response.body.sessions).toMatchObject([
      { device: 'Chrome on Windows', current: true, lastActiveAt: expect.any(String) },
      { device: 'Safari on iPhone', current: false },
    ])
    expect(Object.keys(response.body.sessions[0]!).sort()).toEqual(['createdAt', 'current', 'device', 'id', 'lastActiveAt'])
    expect(JSON.stringify(response.body)).not.toMatch(/tokenHash|userId|Mozilla/)
    // Only the label is stored, never the raw User-Agent.
    for (const session of await SessionModel.find().lean()) expect(JSON.stringify(session)).not.toContain('Mozilla')
  })

  it('shows sessions from before FIT-16 without a label or last-active time', async () => {
    const laptop = await register()
    const user = await UserModel.findOne().lean()
    await SessionModel.create({ tokenHash: 'a'.repeat(64), userId: user!._id, expiresAt: new Date(Date.now() + 60_000) })
    const sessions = (await laptop.get<SessionsBody>('/api/auth/sessions')).body.sessions
    expect(sessions[1]).toMatchObject({ device: null, lastActiveAt: null, current: false })
  })

  it('refreshes last-active at most every few minutes', async () => {
    const laptop = await register()
    const first = (await SessionModel.findOne().lean())!.lastActiveAt!
    await laptop.get('/api/auth/me')
    expect((await SessionModel.findOne().lean())!.lastActiveAt).toEqual(first)
    await SessionModel.updateOne({}, { $set: { lastActiveAt: new Date(Date.now() - LAST_ACTIVE_RESOLUTION_MS - 1000) } })
    await laptop.get('/api/auth/me')
    expect((await SessionModel.findOne().lean())!.lastActiveAt!.getTime()).toBeGreaterThan(Date.now() - 5000)
  })

  it('ends another session: that device is signed out, this one isn’t', async () => {
    const laptop = await register()
    const phone = await login()
    const other = (await laptop.get<SessionsBody>('/api/auth/sessions')).body.sessions.find((s) => !s.current)!
    expect((await laptop.delete(`/api/auth/sessions/${other.id}`)).status).toBe(204)
    expect(await signedIn(phone)).toBe(false)
    expect(await signedIn(laptop)).toBe(true)
    expect((await laptop.delete<ErrorBody>(`/api/auth/sessions/${other.id}`)).status).toBe(404)
  })

  it('won’t end the current session that way (Log out does that)', async () => {
    const laptop = await register()
    const current = (await laptop.get<SessionsBody>('/api/auth/sessions')).body.sessions[0]!
    const response = await laptop.delete<ErrorBody>(`/api/auth/sessions/${current.id}`)
    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe('CURRENT_SESSION')
    expect(await signedIn(laptop)).toBe(true)
  })

  it('can never see or end another user’s sessions', async () => {
    const alex = await register()
    const sam = createClient(running.url)
    await sam.post('/api/auth/register', validRegistration({ email: 'sam@example.com' }))
    const samSession = (await sam.get<SessionsBody>('/api/auth/sessions')).body.sessions[0]!
    expect((await alex.get<SessionsBody>('/api/auth/sessions')).body.sessions.map((s) => s.id)).not.toContain(samSession.id)
    for (const id of [samSession.id, 'not-an-id', '64b7f0c2a1b2c3d4e5f60718']) {
      const response = await alex.delete<ErrorBody>(`/api/auth/sessions/${id}`)
      expect(response.status).toBe(404)
      expect(response.body.error.code).toBe('SESSION_NOT_FOUND')
    }
    expect(await signedIn(sam)).toBe(true)
  })

  it('log out everywhere ends every session, this one included, and clears the cookie', async () => {
    const laptop = await register()
    const phone = await login()
    const response = await laptop.post('/api/auth/logout-all')
    expect(response.status).toBe(204)
    expect(response.setCookies.join(';')).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/i)
    expect(await signedIn(laptop)).toBe(false)
    expect(await signedIn(phone)).toBe(false)
    expect(await SessionModel.countDocuments()).toBe(0)
  })

  it('requires a session and same-origin requests', async () => {
    const anonymous = createClient(running.url)
    expect((await anonymous.get('/api/auth/sessions')).status).toBe(401)
    expect((await anonymous.post('/api/auth/logout-all')).status).toBe(401)
    expect((await anonymous.post('/api/auth/password', { currentPassword: PASSWORD, newPassword: NEW_PASSWORD })).status).toBe(401)
    const laptop = await register()
    expect((await laptop.post('/api/auth/logout-all', undefined, { Origin: 'https://evil.example' })).status).toBe(403)
    expect((await laptop.delete('/api/auth/sessions/64b7f0c2a1b2c3d4e5f60718', { Origin: 'https://evil.example' })).status).toBe(403)
    expect(await signedIn(laptop)).toBe(true)
  })
})

describe('changing the password', () => {
  it('needs the right current password; a wrong one changes nothing', async () => {
    const laptop = await register()
    const phone = await login()
    const response = await laptop.post<ErrorBody>('/api/auth/password', { currentPassword: 'wrong password here', newPassword: NEW_PASSWORD })
    expect(response.status).toBe(400)
    expect(response.body.error.fields).toEqual({ currentPassword: 'Your current password is incorrect.' })
    expect(await signedIn(phone)).toBe(true)
    const user = await UserModel.findOne().select('+passwordHash')
    expect(await verifyPassword(user!.passwordHash, PASSWORD)).toBe(true)
  })

  it('stores the new password (Argon2id), keeps this device signed in with a new token, and signs out every other session', async () => {
    const laptop = await register()
    const phone = await login()
    const tablet = await login(running.url, CHROME_WINDOWS)
    const [cookieName, oldCookie] = [...laptop.jar][0]!

    const response = await laptop.post<{ endedSessions: number }>('/api/auth/password', { currentPassword: PASSWORD, newPassword: NEW_PASSWORD })
    expect(response.status).toBe(200)
    expect(response.body).toEqual({ endedSessions: 2 })
    expect([...laptop.jar.values()][0]).not.toBe(oldCookie)

    expect(await signedIn(laptop)).toBe(true)
    expect(await signedIn(phone)).toBe(false)
    expect(await signedIn(tablet)).toBe(false)
    // The replaced token no longer works either.
    expect((await createClient(running.url, { headers: { Cookie: `${cookieName}=${oldCookie}` } }).get('/api/auth/me')).status).toBe(401)
    expect(await SessionModel.countDocuments()).toBe(1)

    const user = await UserModel.findOne().select('+passwordHash')
    expect(user!.passwordHash).toMatch(/^\$argon2id\$/)
    expect(await verifyPassword(user!.passwordHash, NEW_PASSWORD)).toBe(true)
    expect(await verifyPassword(user!.passwordHash, PASSWORD)).toBe(false)

    // Logging in works with the new password only.
    const old = createClient(running.url)
    expect((await old.post('/api/auth/login', { email: 'alex@example.com', password: PASSWORD })).status).toBe(401)
    await login(running.url, SAFARI_IPHONE, NEW_PASSWORD)
  })

  it('validates the new password like registration and changes nothing when invalid', async () => {
    const laptop = await register()
    const response = await laptop.post<ErrorBody>('/api/auth/password', { currentPassword: PASSWORD, newPassword: 'too short' })
    expect(response.status).toBe(400)
    expect(response.body.error.fields).toEqual({ newPassword: 'Use at least 12 characters.' })
    expect(await SessionModel.countDocuments()).toBe(1)
  })

  it('limits failed attempts per user (5 per 15 minutes), so a stolen session can’t guess the password', async () => {
    const laptop = await register(strict.url)
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await laptop.post('/api/auth/password', { currentPassword: `wrong guess ${attempt}`, newPassword: NEW_PASSWORD })).status).toBe(400)
    }
    const blocked = await laptop.post<ErrorBody>('/api/auth/password', { currentPassword: PASSWORD, newPassword: NEW_PASSWORD })
    expect(blocked.status).toBe(429)
    expect(blocked.body.error.code).toBe('RATE_LIMITED')
    const user = await UserModel.findOne().select('+passwordHash')
    expect(await verifyPassword(user!.passwordHash, PASSWORD)).toBe(true)
  })

  it('never logs passwords or device details', async () => {
    const laptop = await register()
    await laptop.post('/api/auth/password', { currentPassword: 'wrong password here', newPassword: NEW_PASSWORD })
    await laptop.post('/api/auth/password', { currentPassword: PASSWORD, newPassword: NEW_PASSWORD })
    const log = logLines.join('\n')
    for (const value of [PASSWORD, NEW_PASSWORD, 'wrong password here', 'Chrome on Windows', 'Mozilla']) expect(log).not.toContain(value)
  })
})
