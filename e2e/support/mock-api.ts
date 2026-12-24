import { readFileSync } from 'node:fs'
import type { BrowserContext, Page, Route } from '@playwright/test'
import type { SessionInfo } from '@/types/account-security'
import type { AuthUser } from '@/types/auth'
import type { FitnessProfile, FitnessProfileInput } from '@/types/fitness-profile'
import type { WeightEntry } from '@/types/weight'
import { getCatalogExercise } from '@/constants/exercise-catalog'
import type { CustomExercise } from '@/types/custom-exercise'
import type { PlannedSet, RoutineExercise, RoutineInput, WorkoutRoutine } from '@/types/workout-routine'
import type { AutosaveInput, ExerciseContext, SessionExercise, WorkoutSession } from '@/types/workout-session'
import type { ComparisonOptionRoutine, ExerciseComparison } from '@/types/exercise-comparison'
import { currentWeekIn, exerciseSeries, exerciseWeekRows, historyItem, rangeWeeks, recordList, summarize, weeklyRows } from './mock-analytics'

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
  /** The current password, for the FIT-16 password change and account deletion. Default: CURRENT_PASSWORD. */
  password?: string
  /** Which profile images exist (the mock serves a stand-in for the processed image). */
  images?: Partial<Record<'avatar' | 'cover', true>>
  /** FIT-34 workout routines (newest change first). Default: none. */
  routines?: WorkoutRoutine[]
  /** FIT-33 custom exercises. Default: none. */
  customExercises?: CustomExercise[]
  /** FIT-51: when the session ends, as GET /api/auth/me and login give it. Default: 14 days from now; null: an API before FIT-51. */
  sessionExpiresAt?: string | null
  /** FIT-39 workouts: the active one and the completed ones (newest first). */
  activeSession?: WorkoutSession | null
  completedSessions?: WorkoutSession[]
  /**
   * FIT-55 exercise comparison: fixed answers by `<exerciseKey>|<workouts>` (plain data; the real
   * calculation is covered by the backend and real-stack tests).
   */
  exerciseComparison?: { options: ComparisonOptionRoutine[]; answers: Record<string, ExerciseComparison> }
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
  /** Request bodies of the writes the app made, in order (image uploads: size, type and crop). */
  writes: { call: string; body: unknown }[]
  /** The current state (after the writes). */
  account: () => MockAccount | null
  /**
   * FIT-51: the session ends on the server (expired or ended elsewhere): every call answers 401, the
   * account's data stays and its user can log in again (POST /api/auth/login with CURRENT_PASSWORD).
   */
  expireSession: () => void
  /** FIT-51: another account that can log in on this browser (the cookie then belongs to it). */
  addAccount: (other: MockAccount) => void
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
  avatarUrl: null,
  coverUrl: null,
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

let mockIds = 0
const mockId = (prefix: string) => `${prefix}${(mockIds += 1).toString(16).padStart(24 - prefix.length, '0')}`
const ROUTINE_TIME = '2026-11-27T10:00:00.000Z'

/** A stored routine as the API builds it: metadata from the catalog or the account's custom exercise. */
export function storedRoutine(input: RoutineInput, account: Pick<MockAccount, 'customExercises'>, extra: Partial<WorkoutRoutine> = {}): WorkoutRoutine {
  const exercises = input.exercises.map((item): RoutineExercise => {
    const catalog = item.source === 'catalog' ? getCatalogExercise(item.exerciseId) : undefined
    const custom = item.source === 'custom' ? account.customExercises?.find((exercise) => exercise.id === item.exerciseId) : undefined
    const identity = catalog
      ? { name: catalog.name, muscleGroup: catalog.group, equipment: catalog.equipment, loadType: catalog.loadType, loading: catalog.loading }
      : { name: custom?.name ?? 'Unknown', ...(custom?.muscleGroup ? { muscleGroup: custom.muscleGroup } : {}), ...(custom?.equipment ? { equipment: custom.equipment } : {}), loadType: custom?.loadType ?? 'external', loading: custom?.loading ?? 'bilateral' }
    // Like the API during the FIT-49 expand phase: exact reps are mirrored into the range; a range is kept.
    const sets = item.sets.map((set): PlannedSet => ('reps' in set ? { ...set, minReps: set.reps, maxReps: set.reps } : set))
    return { ...item, ...identity, sets }
  })
  return { id: mockId('66'), name: input.name, exercises, revision: 0, createdAt: ROUTINE_TIME, updatedAt: ROUTINE_TIME, ...extra }
}

/** A routine with `count` catalog exercises (3 sets each), for list and editor tests. */
export function sampleRoutine(name: string, count: number, extra: Partial<WorkoutRoutine> = {}): WorkoutRoutine {
  const ids = ['chest.barbell-bench-press', 'chest.flat-dumbbell-press', 'chest.push-up', 'back.barbell-row', 'back.lat-pulldown', 'legs.barbell-back-squat']
  return storedRoutine(
    {
      name,
      exercises: Array.from({ length: count }, (_, index) => ({
        itemId: `item-${name.length}-${index}`,
        source: 'catalog' as const,
        exerciseId: ids[index % ids.length]!,
        restSeconds: 90,
        sets: [0, 1, 2].map((s) => ({ setId: `set-${name.length}-${index}-${s}`, type: 'normal' as const, reps: 10, ...(index % 3 === 2 ? {} : { weightKg: 40 + index * 5 }) })),
      })),
    },
    {},
    extra,
  )
}


/** A workout started from a routine, as the API builds it (FIT-39): fresh ids, planned targets from the routine. */
export function startedSession(routine: WorkoutRoutine, startedAt: string): WorkoutSession {
  return {
    id: mockId('77'),
    routineId: routine.id,
    routineName: routine.name,
    status: 'active',
    revision: 0,
    startedAt,
    timeZone: 'UTC',
    localStartDate: startedAt.slice(0, 10),
    exercises: routine.exercises.map(
      (item): SessionExercise => ({
        itemId: mockId('i'),
        source: item.source,
        exerciseId: item.exerciseId,
        exerciseKey: `${item.source}:${item.exerciseId}`,
        name: item.name,
        ...(item.muscleGroup ? { muscleGroup: item.muscleGroup } : {}),
        ...(item.equipment ? { equipment: item.equipment } : {}),
        loadType: item.loadType,
        loading: item.loading,
        restSeconds: item.restSeconds,
        ...(item.notes ? { notes: item.notes } : {}),
        sets: item.sets.map((set) => ({ setId: mockId('s'), type: set.type, planned: { ...(set.reps !== undefined ? { reps: set.reps } : {}), minReps: set.minReps, maxReps: set.maxReps, ...(set.weightKg !== undefined ? { weightKg: set.weightKg } : {}) }, corrected: false })),
      }),
    ),
    createdAt: startedAt,
    updatedAt: startedAt,
  }
}

/** A finished workout of `routine` (every planned set done, timed, `extraKg` heavier), with its summary. */
export function completedWorkout(routine: WorkoutRoutine, startedAt: string, extraKg = 0): WorkoutSession {
  const start = Date.parse(startedAt)
  let clock = start
  const session = startedSession(routine, startedAt)
  const exercises = session.exercises.map((exercise) => ({
    ...exercise,
    sets: exercise.sets.map((set) => {
      const begin = (clock += 90_000)
      const end = (clock += 40_000)
      const weight = set.planned?.weightKg
      return { ...set, ...(weight !== undefined ? { weightKg: weight + extraKg } : {}), reps: set.planned?.reps ?? 10, startedAt: new Date(begin).toISOString(), endedAt: new Date(end).toISOString() }
    }),
  }))
  return summarize({ ...session, status: 'completed', exercises, finishedAt: new Date(clock + 60_000).toISOString(), revision: 5, updatedAt: new Date(clock + 60_000).toISOString() })
}

/** Previous performance and records from completed workouts (simplified: records from the done sets). */
function contextFor(account: MockAccount, keys: string[]): ExerciseContext[] {
  return [...new Set(keys)].map((key) => {
    const withKey = (account.completedSessions ?? []).filter((session) => session.exercises.some((exercise) => exercise.exerciseKey === key))
    const latest = withKey[0]?.exercises.find((exercise) => exercise.exerciseKey === key)
    const done = latest?.sets.filter((set) => set.endedAt !== undefined && set.type === 'normal') ?? []
    return {
      exerciseKey: key,
      previous: latest ? { sessionId: withKey[0]!.id, startedAt: withKey[0]!.startedAt, loadType: latest.loadType, loading: latest.loading, sets: done.map((set) => ({ type: set.type, ...(set.weightKg !== undefined ? { weightKg: set.weightKg } : {}), reps: set.reps ?? 0 })) } : null,
      records: latest
        ? [{ recordKey: `${key}#${latest.loadType}/${latest.loading}`, exerciseKey: key, loadType: latest.loadType, loading: latest.loading, maxWeightKg: Math.max(0, ...done.map((set) => set.weightKg ?? 0)) || null, bestE1rmKg: null, maxReps: Math.max(0, ...done.map((set) => set.reps ?? 0)) || null }]
        : [],
    }
  })
}

/** Applies an autosave like the API: metadata and planned targets by id, `corrected` when a recorded set changes. */
function applyAutosave(session: WorkoutSession, input: AutosaveInput, mode: 'active' | 'completed' = 'active'): WorkoutSession {
  const items = new Map(session.exercises.map((exercise) => [exercise.itemId, exercise]))
  const sets = new Map(session.exercises.flatMap((exercise) => exercise.sets.map((set) => [set.setId, set] as const)))
  const exercises = input.exercises.map((item): SessionExercise => {
    const before = items.get(item.itemId)
    const catalog = getCatalogExercise(item.exerciseId)
    const identity = before ?? { name: catalog?.name ?? 'Unknown', ...(catalog ? { muscleGroup: catalog.group, equipment: catalog.equipment } : {}), loadType: catalog?.loadType ?? 'external', loading: catalog?.loading ?? 'bilateral' }
    return {
      itemId: item.itemId,
      source: item.source,
      exerciseId: item.exerciseId,
      exerciseKey: `${item.source}:${item.exerciseId}`,
      name: identity.name,
      ...(identity.muscleGroup ? { muscleGroup: identity.muscleGroup } : {}),
      ...(identity.equipment ? { equipment: identity.equipment } : {}),
      loadType: identity.loadType,
      loading: identity.loading,
      restSeconds: item.restSeconds,
      ...(item.notes ? { notes: item.notes } : {}),
      sets: item.sets.map((set) => {
        const stored = sets.get(set.setId)
        // As the API (FIT-52): a recorded set changed in values, type or times; a set recorded while editing a finished workout.
        const changed = stored?.endedAt !== undefined && (stored.weightKg !== set.weightKg || stored.reps !== set.reps || stored.type !== set.type || stored.startedAt !== set.startedAt || stored.endedAt !== set.endedAt)
        const corrected = stored?.corrected === true || changed || (mode === 'completed' && stored?.endedAt === undefined && set.endedAt !== undefined)
        return { ...set, ...(stored?.planned ? { planned: stored.planned } : {}), corrected }
      }),
    }
  })
  const { restTimer: _timer, ...rest } = session
  void _timer
  return { ...rest, exercises, ...(input.restTimer ? { restTimer: input.restTimer } : {}), revision: session.revision + 1 }
}

const summary = (routine: WorkoutRoutine) => ({
  id: routine.id,
  name: routine.name,
  exerciseCount: routine.exercises.length,
  revision: routine.revision,
  ...(routine.lastPerformedAt ? { lastPerformedAt: routine.lastPerformedAt } : {}),
  updatedAt: routine.updatedAt,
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
  /** Profile photo and cover, with the longest name: the widest header. */
  withImages: {
    user: user({
      name: LONG_NAME,
      email: LONG_EMAIL,
      avatarUrl: '/api/users/me/images/avatar?v=00000000000000000000000a',
      coverUrl: '/api/users/me/images/cover?v=00000000000000000000000c',
    }),
    profile: profile({ experienceLevel: 'advanced' }),
    images: { avatar: true, cover: true },
  },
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
  /** FIT-35: routines with long and short names, one never performed. */
  routines: {
    user: user(),
    profile: profile(),
    routines: [
      sampleRoutine('Push Day', 4, { lastPerformedAt: '2026-11-25T18:00:00.000Z' }),
      sampleRoutine(LONG_NAME, 6),
      sampleRoutine('Legs', 1),
    ],
  },
} satisfies Record<string, MockAccount>

const newestFirst = (entries: readonly WeightEntry[]) => [...entries].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))

/** The latest entry is the current weight (FIT-16), as in the API. */
function syncWeight(account: MockAccount): MockAccount {
  const latest = newestFirst(account.weightEntries ?? [])[0]
  return latest && account.profile ? { ...account, profile: { ...account.profile, weightKg: latest.weightKg } } : account
}

/** Stand-ins for what the API returns after processing (WebP, final size). */
const PROCESSED = {
  avatar: readFileSync(new URL('../fixtures/processed-avatar.webp', import.meta.url)),
  cover: readFileSync(new URL('../fixtures/processed-cover.webp', import.meta.url)),
}


const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

/** Answers /api/* for `initial` (null: signed out). */
/** Mocks the API for one page, or for every page of a browser context (several tabs sharing one server). */
export async function mockApi(page: Page | BrowserContext, initial: MockAccount | null): Promise<MockApi> {
  let account: MockAccount | null = initial ? structuredClone(initial) : null
  let imageVersion = 0
  /** Accounts that exist but aren't signed in on this browser (FIT-51). */
  const signedOut: MockAccount[] = []
  /** Set by expireSession: account calls answer 401 (as the API does for an ended session) until a login. */
  let sessionEnded = false
  const api: MockApi = {
    unexpected: [],
    writes: [],
    account: () => account,
    expireSession: () => {
      if (account) signedOut.push(account)
      account = null
      sessionEnded = true
    },
    addAccount: (other) => void signedOut.push(structuredClone(other)),
  }
  const sessionBody = (current: MockAccount) =>
    current.sessionExpiresAt === null ? {} : { session: { expiresAt: current.sessionExpiresAt ?? new Date(Date.now() + 14 * 86_400_000).toISOString() } }

  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const call = `${request.method()} ${url.pathname}`
    if (sessionEnded && !account && url.pathname.startsWith('/api/users/me')) return json(route, 401, { error: { code: 'UNAUTHENTICATED', message: 'Log in to continue.' } })

    // ---- Profile images (binary bodies) ----
    const image = /^(PUT|GET|DELETE) \/api\/users\/me\/images\/(avatar|cover)$/.exec(call)
    if (image && account) {
      const [, method, kind] = image as unknown as [string, 'PUT' | 'GET' | 'DELETE', 'avatar' | 'cover']
      const urlKey = kind === 'avatar' ? 'avatarUrl' : 'coverUrl'
      if (method === 'GET') {
        if (!account.images?.[kind] || account.user[urlKey] !== `${url.pathname}${url.search}`) return json(route, 404, { error: { code: 'IMAGE_NOT_FOUND', message: 'x' } })
        return route.fulfill({ status: 200, contentType: 'image/webp', body: PROCESSED[kind], headers: { 'Cache-Control': 'private, max-age=31536000, immutable' } })
      }
      if (method === 'DELETE') {
        api.writes.push({ call, body: undefined })
        const { [kind]: _removed, ...images } = account.images ?? {}
        void _removed
        account = { ...account, images, user: { ...account.user, [urlKey]: null } }
        return json(route, 200, { user: account.user })
      }
      // Playwright doesn't expose a File body; the bytes themselves are checked in the real-stack run.
      const contentType = request.headers()['content-type'] ?? ''
      api.writes.push({ call, body: { contentType, crop: Object.fromEntries(url.searchParams) } })
      imageVersion += 1
      account = {
        ...account,
        images: { ...account.images, [kind]: true },
        user: { ...account.user, [urlKey]: `/api/users/me/images/${kind}?v=${imageVersion.toString(16).padStart(24, '0')}` },
      }
      return json(route, 200, { user: account.user })
    }

    const body: unknown = request.postData() ? request.postDataJSON() : undefined

    // ---- Workout routines (FIT-34) and custom exercises (FIT-33) ----
    const routines = account?.routines ?? []
    if (call === 'GET /api/users/me/workout-routines' && account) return json(route, 200, { routines: routines.map(summary) })
    if (call === 'POST /api/users/me/workout-routines' && account) {
      api.writes.push({ call, body })
      const created = storedRoutine(body as RoutineInput, account)
      account = { ...account, routines: [created, ...routines] }
      return json(route, 201, created)
    }
    const routineCall = /^(GET|PUT|DELETE|POST) \/api\/users\/me\/workout-routines\/([^/]+)(\/duplicate)?$/.exec(call)
    if (routineCall && account) {
      const [, method, id, duplicate] = routineCall
      const found = routines.find((entry) => entry.id === id)
      if (!found) return json(route, 404, { error: { code: 'ROUTINE_NOT_FOUND', message: 'That routine doesn’t exist.' } })
      if (method === 'GET' && !duplicate) return json(route, 200, found)
      api.writes.push({ call, body })
      if (method === 'DELETE') {
        account = { ...account, routines: routines.filter((entry) => entry !== found) }
        return route.fulfill({ status: 204 })
      }
      if (method === 'POST' && duplicate) {
        const copy: WorkoutRoutine = {
          ...structuredClone(found),
          id: mockId('67'),
          name: `${found.name} (copy)`,
          revision: 0,
          exercises: found.exercises.map((item) => ({ ...item, itemId: mockId('i'), sets: item.sets.map((set) => ({ ...set, setId: mockId('s') })) })),
        }
        delete copy.lastPerformedAt
        account = { ...account, routines: [copy, ...routines] }
        return json(route, 201, copy)
      }
      if (method === 'PUT') {
        const input = body as RoutineInput & { revision: number }
        if (input.revision !== found.revision) return json(route, 409, { error: { code: 'ROUTINE_REVISION_CONFLICT', message: 'x', current: found } })
        const updated = storedRoutine({ name: input.name, exercises: input.exercises }, account, { id: found.id, createdAt: found.createdAt, revision: found.revision + 1 })
        account = { ...account, routines: [updated, ...routines.filter((entry) => entry !== found)] }
        return json(route, 200, updated)
      }
    }
    // ---- Exercise comparison (FIT-55) ----
    if (account && request.method() === 'GET' && url.pathname === '/api/users/me/exercise-comparison/options') return json(route, 200, { routines: account.exerciseComparison?.options ?? [] })
    if (account && request.method() === 'GET' && url.pathname === '/api/users/me/exercise-comparison') {
      const answer = account.exerciseComparison?.answers[`${url.searchParams.get('exerciseKey')}|${url.searchParams.get('workouts')}`]
      return answer ? json(route, 200, answer) : json(route, 404, { error: { code: 'ROUTINE_NOT_FOUND', message: 'x' } })
    }
    // ---- Workout sessions (FIT-39). serverNow follows the page's clock, so mocked clocks stay in step. ----
    const sessionsPath = '/api/users/me/workout-sessions'
    const analytics = /^\/api\/users\/me\/(personal-records|workout-analytics\/weekly|exercise-progress\/([^/]+)(\/weekly)?)$/.exec(url.pathname)
    if ((url.pathname.startsWith(sessionsPath) || analytics) && account) {
      const pageClock = 'evaluate' in page ? await page.evaluate(() => Date.now()).catch(() => Date.now()) : Date.now()
      const serverNow = new Date(pageClock).toISOString()
      // A sign-out can finish while the page clock is read; the real API then answers 401 too.
      if (!account) return json(route, 401, { error: { code: 'UNAUTHENTICATED', message: 'Log in to continue.' } })
      // ---- History (FIT-42), records and progress (FIT-43), weekly analytics (FIT-44) ----
      const completedList = (account.completedSessions ?? []).map((entry) => (entry.summary ? entry : summarize(entry)))
      if (call === `GET ${sessionsPath}` && url.searchParams.get('status') === 'completed') {
        const ordered = [...completedList].sort((a, b) => b.startedAt.localeCompare(a.startedAt))
        const limit = Number(url.searchParams.get('limit') ?? 20)
        const offset = Number(url.searchParams.get('before') ?? 0)
        const slice = ordered.slice(offset, offset + limit)
        return json(route, 200, { sessions: slice.map(historyItem), nextCursor: offset + limit < ordered.length ? String(offset + limit) : null })
      }
      if (analytics && request.method() === 'GET') {
        const currentWeek = currentWeekIn(url.searchParams.get('timeZone') ?? 'UTC', pageClock)
        const range = url.searchParams.get('range') ?? '12'
        const weeks = rangeWeeks(range, currentWeek, completedList)
        if (analytics[1] === 'personal-records') return json(route, 200, { records: recordList(completedList) })
        if (analytics[1] === 'workout-analytics/weekly') return json(route, 200, { range, currentWeek, firstWeek: weeks[0], weeks: weeklyRows(completedList, weeks, currentWeek) })
        const key = decodeURIComponent(analytics[2]!)
        const series = exerciseSeries(completedList, key)
        if (analytics[3]) {
          return json(route, 200, { exerciseKey: key, name: series[0]?.name ?? null, range, currentWeek, firstWeek: weeks[0], series: series.map(({ recordKey, loadType, loading, records, ...entry }) => ({ recordKey, loadType, loading, records, weeks: exerciseWeekRows({ recordKey, loadType, loading, records, ...entry }, weeks, currentWeek) })) })
        }
        const context = contextFor(account, [key])[0]!
        return json(route, 200, { exerciseKey: key, name: series[0]?.name ?? null, series: series.map(({ name: _name, points, ...entry }) => (void _name, { ...entry, totalPoints: points.length, points: points.slice(-20) })), previous: context.previous })
      }
      const respond = (status: number, session: WorkoutSession) => json(route, status, { session, context: contextFor(account!, session.exercises.map((exercise) => exercise.exerciseKey)), serverNow })
      const active = account.activeSession ?? null
      if (call === `POST ${sessionsPath}`) {
        api.writes.push({ call, body })
        const input = body as { routineId: string | null; startKey: string; clientStartedAt: string }
        if (active) return json(route, 409, { error: { code: 'ACTIVE_SESSION_EXISTS', message: 'x', current: active } })
        const routine = (account.routines ?? []).find((entry) => entry.id === input.routineId)
        if (!routine) return json(route, 404, { error: { code: 'ROUTINE_NOT_FOUND', message: 'x' } })
        const created = startedSession(routine, input.clientStartedAt)
        account = { ...account, activeSession: created }
        return respond(201, created)
      }
      if (call === `GET ${sessionsPath}/active`) return active ? respond(200, active) : route.fulfill({ status: 204 })
      if (call === `GET ${sessionsPath}/exercise-context`) return json(route, 200, { context: contextFor(account, (url.searchParams.get('keys') ?? '').split(',')) })
      const one = new RegExp(`^(GET|PUT|DELETE|POST) ${sessionsPath}/([^/]+)(/complete)?$`).exec(call)
      if (one) {
        const [, method, id, complete] = one
        const completed = (account.completedSessions ?? []).find((entry) => entry.id === id)
        const found = active?.id === id ? active : completed
        if (!found) return json(route, 404, { error: { code: 'SESSION_NOT_FOUND', message: 'x' } })
        if (method === 'GET') return respond(200, found)
        if (method !== 'GET') api.writes.push({ call, body })
        if (method === 'DELETE' && url.searchParams.get('status') === 'completed') {
          if (found.status !== 'completed') return json(route, 409, { error: { code: 'SESSION_ACTIVE', message: 'x' } })
          account = { ...account, completedSessions: (account.completedSessions ?? []).filter((entry) => entry.id !== id) }
          return route.fulfill({ status: 204 })
        }
        // FIT-52: corrections to a finished workout (its start, finish and routine stay; totals are recalculated).
        if (method === 'PUT' && url.searchParams.get('status') === 'completed') {
          if (found.status !== 'completed') return json(route, 409, { error: { code: 'SESSION_NOT_COMPLETED', message: 'x', current: found } })
          const input = body as { revision: number; exercises: AutosaveInput['exercises'] }
          if (input.revision !== found.revision) return json(route, 409, { error: { code: 'SESSION_REVISION_CONFLICT', message: 'x', current: found } })
          const applied = applyAutosave(found, { revision: input.revision, exercises: input.exercises, restTimer: null }, 'completed')
          const { summary: _old, ...unsummarised } = applied
          void _old
          const edited = summarize({ ...unsummarised, exercises: unsummarised.exercises.map(({ summary: _s, ...exercise }) => (void _s, exercise)), updatedAt: serverNow })
          account = { ...account, completedSessions: (account.completedSessions ?? []).map((entry) => (entry.id === id ? edited : entry)) }
          return respond(200, edited)
        }
        if (found.status === 'completed') {
          if (complete) return respond(200, found)
          return json(route, 409, { error: { code: 'SESSION_COMPLETED', message: 'x', current: found } })
        }
        const input = body as { revision: number }
        if (method === 'DELETE') {
          account = { ...account, activeSession: null }
          return route.fulfill({ status: 204 })
        }
        if (input.revision !== found.revision) return json(route, 409, { error: { code: 'SESSION_REVISION_CONFLICT', message: 'x', current: found } })
        if (method === 'PUT') {
          const saved = { ...applyAutosave(found, body as AutosaveInput), updatedAt: serverNow }
          account = { ...account, activeSession: saved }
          return json(route, 200, { revision: saved.revision, updatedAt: saved.updatedAt, serverNow })
        }
        const { restTimer: _timer, ...rest } = found
        void _timer
        const done: WorkoutSession = summarize({ ...rest, status: 'completed', finishedAt: (body as { finishedAt: string }).finishedAt, revision: found.revision + 1, updatedAt: serverNow })
        account = {
          ...account,
          activeSession: null,
          completedSessions: [done, ...(account.completedSessions ?? [])],
          routines: (account.routines ?? []).map((entry) => (entry.id === done.routineId ? { ...entry, lastPerformedAt: done.startedAt } : entry)),
        }
        return respond(200, done)
      }
    }
    if (call === 'GET /api/users/me/custom-exercises' && account) return json(route, 200, { exercises: account.customExercises ?? [] })
    if (call === 'POST /api/users/me/custom-exercises' && account) {
      api.writes.push({ call, body })
      const created: CustomExercise = { id: mockId('68'), ...(body as Omit<CustomExercise, 'id' | 'revision' | 'createdAt' | 'updatedAt'>), revision: 0, createdAt: ROUTINE_TIME, updatedAt: ROUTINE_TIME }
      account = { ...account, customExercises: [...(account.customExercises ?? []), created] }
      return json(route, 201, created)
    }
    if (call === 'GET /api/auth/me') {
      return account ? json(route, 200, { user: account.user, ...sessionBody(account) }) : json(route, 401, { error: { code: 'UNAUTHENTICATED', message: 'Log in to continue.' } })
    }
    if (call === 'POST /api/auth/login') {
      const { email, password } = body as { email: string; password: string }
      const found = signedOut.find((entry) => entry.user.email === email)
      if (!found || password !== (found.password ?? CURRENT_PASSWORD)) return json(route, 401, { error: { code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect.' } })
      api.writes.push({ call, body: { email } })
      // A new session for that account; whoever was signed in on this browser is signed out.
      signedOut.splice(signedOut.indexOf(found), 1)
      if (account) signedOut.push(account)
      account = found
      sessionEnded = false
      return json(route, 200, { user: account.user, ...sessionBody(account) })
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
    if (call === 'DELETE /api/users/me' && account) {
      api.writes.push({ call, body })
      if ((body as { password?: string }).password !== (account.password ?? CURRENT_PASSWORD)) {
        return json(route, 400, { error: { code: 'VALIDATION_FAILED', message: 'x', fields: { password: 'Your password is incorrect.' } } })
      }
      account = null
      return route.fulfill({ status: 204 })
    }
    if (call === 'POST /api/auth/logout' && account) {
      api.writes.push({ call, body })
      signedOut.push(account)
      account = null
      return route.fulfill({ status: 204 })
    }
    if (call === 'POST /api/auth/logout-all' && account) {
      api.writes.push({ call, body })
      signedOut.push(account)
      account = null
      return route.fulfill({ status: 204 })
    }
    api.unexpected.push(call)
    return json(route, 500, { error: { code: 'INTERNAL_ERROR', message: `Not mocked: ${call}` } })
  })
  return api
}
