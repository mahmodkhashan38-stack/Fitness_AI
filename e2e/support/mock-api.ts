import type { Page, Route } from '@playwright/test'
import type { SessionInfo } from '@/types/account-security'
import type { AuthUser } from '@/types/auth'
import type { FitnessProfile, FitnessProfileInput } from '@/types/fitness-profile'
import type { WeightEntry } from '@/types/weight'

/**
 * A stand-in for the API, so browser tests need no backend. Payloads use the app's own types, so
 * a contract change that the app adopts shows up here as a type error.
 *
 * It answers the session and fitness-profile endpoints and keeps the account's state between
 * requests (registration signs in; PATCH updates the profile), recording every write so tests can
 * assert exactly what the app sent. It does not validate: the API's rules are covered by the
 * backend tests. Any other API call is recorded as unexpected (and answered with a 500).
 */
export interface MockAccount {
  user: AuthUser
  /** null: an account created before FIT-12 (no fitness profile; the app shows onboarding). */
  profile: FitnessProfile | null
  /** FIT-16 weight history (any order). Default: none. */
  weightEntries?: WeightEntry[]
  /** FIT-16 login sessions. Default: just this device. */
  sessions?: SessionInfo[]
  /** The current password, for the FIT-16 password change. Default: CURRENT_PASSWORD. */
  password?: string
}

export const CURRENT_PASSWORD = 'correct horse battery staple'

/** A dated entry (`daysAgo` before today, the browser's calendar day). */
export function weightEntry(daysAgo: number, weightKg: number): WeightEntry {
  const day = new Date(Date.now() - daysAgo * 86_400_000)
  const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
  return { id: `entry-${date}`, date, weightKg, createdAt: `${date}T08:00:00.000Z`, updatedAt: `${date}T08:00:00.000Z` }
}

const THIS_DEVICE: SessionInfo = {
  id: 'session-current',
  device: 'Chrome on Android',
  createdAt: '2026-11-01T08:00:00.000Z',
  lastActiveAt: '2026-11-21T08:00:00.000Z',
  current: true,
}

export interface MockApi {
  /** API calls the mock doesn't handle; a test should expect this to be empty. */
  unexpected: string[]
  /** Request bodies of the writes the app made, in order. */
  writes: { call: string; body: unknown }[]
  /** The current state (after the writes). */
  account: () => MockAccount | null
}

const YEAR = new Date().getUTCFullYear()

/** The longest name the app accepts (60 characters), without spaces, and a long email address. */
export const LONG_NAME = 'Maximiliana-Alexandrovna-Konstantinopoulou-Featherstonehaugh'.slice(0, 60)
export const LONG_EMAIL = 'maximiliana.alexandrovna.konstantinopoulou@subdomain.example-company.com'

const NOW = '2026-11-20T10:00:00.000Z'

const user = (overrides: Partial<AuthUser> = {}): AuthUser => ({
  id: '64b7f0c2a1b2c3d4e5f60718',
  email: 'alex@example.com',
  name: 'Alex Rivera',
  createdAt: '2026-01-15T09:30:00.000Z',
  onboardingCompleted: true,
  ...overrides,
})

/** The stored profile the API would return for `input`. */
function storedProfile(input: FitnessProfileInput): FitnessProfile {
  return {
    ...input,
    birthYear: input.birthYear,
    age: YEAR - input.birthYear,
    experienceLevel: input.experienceLevel ?? null,
    onboardingCompleted: true,
    onboardingCompletedAt: NOW,
    updatedAt: NOW,
  }
}

const profile = (overrides: Partial<FitnessProfile> = {}): FitnessProfile => ({
  ...storedProfile({ sex: 'female', birthYear: YEAR - 29, heightCm: 168, weightKg: 61.5, goal: 'muscle_gain', trainingDaysPerWeek: 4 }),
  ...overrides,
})

export const ACCOUNTS = {
  /** A complete profile without an experience level (the default for everyone before FIT-15). */
  standard: { user: user(), profile: profile() },
  /** Long name and email, and every optional value set: the widest header, profile and account card. */
  longDetails: { user: user({ name: LONG_NAME, email: LONG_EMAIL }), profile: profile({ experienceLevel: 'intermediate' }) },
  /** Saved before FIT-14: an age as entered, no birth year (shows the "Add your birth year" prompt). */
  legacy: { user: user({ name: 'Omar Haddad', email: 'omar@example.com' }), profile: profile({ birthYear: null, age: 41, sex: 'male' }) },
  /** Created before FIT-12: no profile yet, with a long email (onboarding page). */
  onboarding: { user: user({ name: LONG_NAME, email: LONG_EMAIL, onboardingCompleted: false }), profile: null },
  /** FIT-16: a year of history (more than the collapsed list shows) and several sessions with long labels. */
  history: {
    user: user(),
    profile: profile({ weightKg: 68.2 }),
    weightEntries: Array.from({ length: 14 }, (_, index) => weightEntry(index * 26, Math.round((68.2 + index * 0.45) * 10) / 10)),
    sessions: [
      THIS_DEVICE,
      { id: 'session-phone', device: 'Samsung Internet on Android', createdAt: '2026-10-02T18:30:00.000Z', lastActiveAt: '2026-11-20T21:05:00.000Z', current: false },
      { id: 'session-old', device: null, createdAt: '2026-08-15T07:10:00.000Z', lastActiveAt: null, current: false },
    ],
  },
} satisfies Record<string, MockAccount>

const newestFirst = (entries: readonly WeightEntry[]) => [...entries].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))

/** The latest entry is the current weight (FIT-16), as in the API. */
function syncWeight(account: MockAccount): MockAccount {
  const latest = newestFirst(account.weightEntries ?? [])[0]
  return latest && account.profile ? { ...account, profile: { ...account.profile, weightKg: latest.weightKg } } : account
}

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

/** Answers /api/* for `initial` (null: signed out). */
export async function mockApi(page: Page, initial: MockAccount | null): Promise<MockApi> {
  let account: MockAccount | null = initial ? structuredClone(initial) : null
  const api: MockApi = { unexpected: [], writes: [], account: () => account }

  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const call = `${request.method()} ${new URL(request.url()).pathname}`
    const body: unknown = request.postData() ? request.postDataJSON() : undefined

    if (call === 'GET /api/auth/me') {
      return account ? json(route, 200, { user: account.user }) : json(route, 401, { error: { code: 'UNAUTHENTICATED', message: 'Log in to continue.' } })
    }
    if (call === 'POST /api/auth/register' && !account) {
      api.writes.push({ call, body })
      const data = body as { name: string; email: string; profile: FitnessProfileInput }
      account = { user: user({ name: data.name, email: data.email }), profile: storedProfile(data.profile) }
      return json(route, 201, { user: account.user })
    }
    if (call === 'GET /api/users/me/fitness-profile' && account) {
      return account.profile
        ? json(route, 200, { profile: account.profile })
        : json(route, 409, { error: { code: 'ONBOARDING_REQUIRED', message: 'Complete your fitness profile first.' } })
    }
    if (call === 'POST /api/users/me/fitness-profile' && account && !account.profile) {
      api.writes.push({ call, body })
      account = { user: { ...account.user, onboardingCompleted: true }, profile: storedProfile(body as FitnessProfileInput) }
      return json(route, 201, { profile: account.profile })
    }
    if (call === 'PATCH /api/users/me/fitness-profile' && account?.profile) {
      api.writes.push({ call, body })
      const { weighedOn, ...changes } = body as Partial<FitnessProfile> & { weighedOn?: string }
      const next: FitnessProfile = { ...account.profile, ...changes, updatedAt: new Date().toISOString() }
      if (next.birthYear !== null) next.age = YEAR - next.birthYear
      account = { ...account, profile: next }
      // A saved weight is that day's history entry (FIT-16).
      if (weighedOn && changes.weightKg !== undefined) {
        const entries = (account.weightEntries ?? []).filter((e) => e.date !== weighedOn)
        account = syncWeight({ ...account, weightEntries: [...entries, { id: `entry-${weighedOn}`, date: weighedOn, weightKg: changes.weightKg, createdAt: NOW, updatedAt: NOW }] })
      }
      return json(route, 200, { profile: account.profile })
    }

    // ---- FIT-16 ----
    const entries = account?.weightEntries ?? []
    if (call === 'GET /api/users/me/weight-entries' && account) {
      return json(route, 200, { entries: newestFirst(entries), total: entries.length })
    }
    if (call === 'POST /api/users/me/weight-entries' && account?.profile) {
      api.writes.push({ call, body })
      const input = body as { date: string; weightKg: number }
      if (entries.some((e) => e.date === input.date)) {
        return json(route, 409, { error: { code: 'WEIGHT_ENTRY_EXISTS', message: 'x', fields: { date: 'x' } } })
      }
      const created: WeightEntry = { id: `entry-${input.date}`, ...input, createdAt: NOW, updatedAt: NOW }
      account = syncWeight({ ...account, weightEntries: [...entries, created] })
      return json(route, 201, { entry: created, profile: account.profile })
    }
    const entryId = /^(PATCH|DELETE) \/api\/users\/me\/weight-entries\/(.+)$/.exec(call)
    if (entryId && account?.profile) {
      api.writes.push({ call, body })
      const id = decodeURIComponent(entryId[2]!)
      if (entryId[1] === 'DELETE') {
        account = syncWeight({ ...account, weightEntries: entries.filter((e) => e.id !== id) })
        return json(route, 200, { profile: account.profile })
      }
      const updated = { ...entries.find((e) => e.id === id)!, ...(body as object), updatedAt: NOW }
      account = syncWeight({ ...account, weightEntries: entries.map((e) => (e.id === id ? updated : e)) })
      return json(route, 200, { entry: updated, profile: account.profile })
    }
    const sessions = account?.sessions ?? [THIS_DEVICE]
    if (call === 'GET /api/auth/sessions' && account) return json(route, 200, { sessions })
    const sessionId = /^DELETE \/api\/auth\/sessions\/(.+)$/.exec(call)
    if (sessionId && account) {
      api.writes.push({ call, body })
      account = { ...account, sessions: sessions.filter((s) => s.id !== decodeURIComponent(sessionId[1]!)) }
      return route.fulfill({ status: 204 })
    }
    if (call === 'POST /api/auth/password' && account) {
      api.writes.push({ call, body })
      const { currentPassword } = body as { currentPassword: string }
      if (currentPassword !== (account.password ?? CURRENT_PASSWORD)) {
        return json(route, 400, { error: { code: 'VALIDATION_FAILED', message: 'x', fields: { currentPassword: 'Your current password is incorrect.' } } })
      }
      const ended = sessions.filter((s) => !s.current).length
      account = { ...account, sessions: sessions.filter((s) => s.current), password: (body as { newPassword: string }).newPassword }
      return json(route, 200, { endedSessions: ended })
    }
    if (call === 'POST /api/auth/logout-all' && account) {
      api.writes.push({ call, body })
      account = null
      return route.fulfill({ status: 204 })
    }
    api.unexpected.push(call)
    return json(route, 500, { error: { code: 'INTERNAL_ERROR', message: `Not mocked: ${call}` } })
  })
  return api
}
