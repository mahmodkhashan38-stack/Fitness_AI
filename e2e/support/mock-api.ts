import type { Page, Route } from '@playwright/test'
import type { AuthUser } from '@/types/auth'
import type { FitnessProfile, FitnessProfileInput } from '@/types/fitness-profile'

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
} satisfies Record<string, MockAccount>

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
      const next: FitnessProfile = { ...account.profile, ...(body as Partial<FitnessProfile>), updatedAt: new Date().toISOString() }
      if (next.birthYear !== null) next.age = YEAR - next.birthYear
      account = { ...account, profile: next }
      return json(route, 200, { profile: next })
    }
    api.unexpected.push(call)
    return json(route, 500, { error: { code: 'INTERNAL_ERROR', message: `Not mocked: ${call}` } })
  })
  return api
}
