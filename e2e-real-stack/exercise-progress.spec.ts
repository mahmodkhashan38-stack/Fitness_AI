import AxeBuilder from '@axe-core/playwright'
import { expect, request, test, type APIResponse, type Page } from '@playwright/test'
import { APP_URL } from './stack'
import { openDatabase, type Database } from './database'

/**
 * Exercise progress (FIT-54) on the real stack: real frontend, Worker, API and an isolated database,
 * with the server's own calculations. Three workouts of a routine are compared; editing (FIT-52) and
 * deleting a workout, renaming and deleting the routine show at once. The data is set up through the
 * API (the screens that make it have their own real-stack tests).
 */
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const PASSWORD = 'a long and private passphrase'
const BENCH = 'catalog:chest.barbell-bench-press'

let db: Database
test.beforeAll(async () => {
  db = await openDatabase()
})
test.afterAll(async () => {
  await db.close()
})
test.use({ timezoneId: 'UTC' })
test.setTimeout(180_000)
// One registration per run: the API allows 5 registrations an hour per IP, and every real-stack test shares
// one IP (lifecycle and editing register once per project). The figures are theme-independent; the layout of
// this page is covered in every project by e2e/exercise-progress.spec.ts and the overflow and focus walks.

async function call(page: Page, method: string, path: string, data?: unknown): Promise<APIResponse> {
  return page.request.fetch(`${APP_URL}/api${path}`, { method, data, headers: { Origin: APP_URL } })
}

async function axe(page: Page) {
  await page.evaluate(() => window.scrollTo(0, 0))
  const results = await new AxeBuilder({ page }).withTags(WCAG).analyze()
  expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`)).toEqual([])
}

type Session = { id: string; revision: number; startedAt: string; exercises: { itemId: string; source: string; exerciseId: string; restSeconds: number; sets: { setId: string; type: string; weightKg?: number; reps?: number; startedAt?: string; endedAt?: string }[] }[] }

/** Starts a workout of the routine, logs the bench sets (weight × reps, warm-up first) and finishes it. */
async function workout(page: Page, routineId: string, n: number, sets: [number, number][]): Promise<string> {
  const started = await call(page, 'POST', '/users/me/workout-sessions', { routineId, startKey: `fit54-real-${n}-${Date.now()}`, clientStartedAt: new Date().toISOString(), timeZone: 'UTC' })
  expect(started.status()).toBe(201)
  const session = ((await started.json()) as { session: Session }).session
  const t0 = Date.parse(session.startedAt)
  await page.waitForTimeout(sets.length * 1_000 + 1_500)
  let k = 0
  const body = {
    revision: session.revision,
    restTimer: null,
    exercises: session.exercises.map((item) => ({
      itemId: item.itemId,
      source: item.source,
      exerciseId: item.exerciseId,
      restSeconds: item.restSeconds,
      sets: item.sets.map((set, index) => {
        const spec = sets[index]
        if (!spec) return { setId: set.setId, type: set.type }
        const at = k++
        return { setId: set.setId, type: set.type, weightKg: spec[0], reps: spec[1], startedAt: new Date(t0 + 200 + at * 1_000).toISOString(), endedAt: new Date(t0 + 700 + at * 1_000).toISOString() }
      }),
    })),
  }
  const saved = await call(page, 'PUT', `/users/me/workout-sessions/${session.id}`, body)
  expect(saved.status()).toBe(200)
  const finished = await call(page, 'POST', `/users/me/workout-sessions/${session.id}/complete`, { revision: ((await saved.json()) as { revision: number }).revision, finishedAt: new Date(t0 + sets.length * 1_000 + 1_000).toISOString() })
  expect(finished.status()).toBe(200)
  return session.id
}

const table = (page: Page) => page.getByRole('table', { name: /^Barbell Bench Press: the last/ })
/** The cells of the row named `label` (`last`: the change row, which repeats a metric's name). */
const cells = async (page: Page, label: string, which: 'first' | 'last' = 'first') => {
  const rows = table(page).getByRole('row').filter({ has: page.getByRole('rowheader', { name: new RegExp(`^${label}`) }) })
  const row = which === 'first' ? rows.first() : rows.last()
  return (await row.getByRole('cell').allTextContents()).map((text) => text.replace('none', '').trim())
}

test('compare a routine’s latest workouts with the server’s figures; edits, deletions and renames show at once', async ({ page }, info) => {
  test.skip(info.project.name !== 'real-mobile-light', 'one registration per run (see above); the server figures are theme- and viewport-independent')
  const email = `fit54-${info.project.name}-${Date.now()}@example.com`
  expect(
    (
      await call(page, 'POST', '/auth/register', {
        email,
        password: PASSWORD,
        name: 'Real Progress',
        profile: { sex: 'male', birthYear: 1990, heightCm: 180, weightKg: 80, goal: 'muscle_gain', trainingDaysPerWeek: 3 },
      })
    ).status(),
  ).toBe(201)
  const userId = await db.userId(email)
  const created = await call(page, 'POST', '/users/me/workout-routines', {
    name: 'Real Push',
    exercises: [
      {
        itemId: 'bench',
        source: 'catalog',
        exerciseId: 'chest.barbell-bench-press',
        restSeconds: 60,
        sets: [
          { setId: 'w', type: 'warmup', reps: 10, weightKg: 40 },
          { setId: 'a', type: 'normal', reps: 8, weightKg: 70 },
          { setId: 'b', type: 'normal', reps: 8, weightKg: 70 },
        ],
      },
    ],
  })
  expect(created.status()).toBe(201)
  const routine = (await created.json()) as { id: string; revision: number }

  // Three workouts: 70 × 8 / 8, then 75 × 8 / 6 (new weight record), then 75 × 9 / 7 (tie, +1 rep at 75 kg).
  const first = await workout(page, routine.id, 1, [[40, 10], [70, 8], [70, 8]])
  const second = await workout(page, routine.id, 2, [[40, 10], [75, 8], [75, 6]])
  const third = await workout(page, routine.id, 3, [[40, 10], [75, 9], [75, 7]])

  await test.step('three workouts compared with the server’s figures', async () => {
    await page.goto('/progress')
    await expect(page.getByRole('heading', { name: 'Workout by workout' })).toBeVisible()
    await expect(page.getByLabel('Routine')).toHaveValue(routine.id)
    await expect(page.getByLabel('Exercise', { exact: true })).toHaveValue(BENCH)
    await expect(table(page).locator('thead th')).toHaveCount(4)
    await expect.poll(() => cells(page, 'Set 1')).toEqual(['70 kg × 8', '75 kg × 8', '75 kg × 9'])
    await expect.poll(() => cells(page, 'Warm-ups')).toEqual(['40 kg × 10', '40 kg × 10', '40 kg × 10'])
    await expect.poll(() => cells(page, 'Volume')).toEqual(['1,120 kg', '1,050 kg', '1,200 kg'])
    await expect.poll(() => cells(page, 'Estimated 1RM')).toEqual(['88.7 kg', '95 kg', '97.5 kg'])
    // The first workout sets the baseline (Initial record), never claimed as an improvement.
    await expect.poll(async () => (await cells(page, 'Records'))[0]).toBe('Initial record')
    await expect.poll(async () => (await cells(page, 'Records'))[1]).toContain('New weight')
    await expect.poll(async () => (await cells(page, 'Records'))[2]).toContain('Tied weight')
    await expect.poll(async () => (await cells(page, 'Reps at same weight'))[2]).toBe('+1 repat 75 kg (+12.5%)')
    // Strength change: 88.7 → 97.5 kg = +9.9%.
    await expect(page.getByLabel('Summary')).toContainText('Strength change+9.9%')

    await page.getByRole('button', { name: 'Last workout' }).click()
    await expect(table(page).locator('thead th')).toHaveCount(3)
    await page.getByRole('button', { name: 'Last 6 workouts' }).click()
    await expect(page.getByText('Only 3 completed workouts so far; all are shown.')).toBeVisible()
    await axe(page)
  })

  await test.step('a FIT-52 edit and a deletion show at once', async () => {
    const { session } = (await (await call(page, 'GET', `/users/me/workout-sessions/${third}`)).json()) as { session: Session }
    const exercises = session.exercises.map((item) => ({
      itemId: item.itemId,
      source: item.source,
      exerciseId: item.exerciseId,
      restSeconds: item.restSeconds,
      sets: item.sets.map((set) => ({ setId: set.setId, type: set.type, weightKg: set.weightKg === 75 ? 80 : (set.weightKg ?? null), reps: set.reps ?? null, startedAt: set.startedAt ?? null, endedAt: set.endedAt ?? null })),
    }))
    expect((await call(page, 'PUT', `/users/me/workout-sessions/${third}?status=completed`, { revision: session.revision, exercises })).status()).toBe(200)
    await page.reload()
    await expect.poll(() => cells(page, 'Set 1')).toEqual(['70 kg × 8', '75 kg × 8', '80 kg × 9'])
    await expect.poll(async () => (await cells(page, 'Records'))[2]).toContain('New weight')

    expect((await call(page, 'DELETE', `/users/me/workout-sessions/${second}?status=completed`)).status()).toBe(204)
    await page.reload()
    await expect(table(page).locator('thead th')).toHaveCount(3)
    await expect.poll(() => cells(page, 'Set 1')).toEqual(['70 kg × 8', '80 kg × 9'])
    // The change now compares with the first workout.
    await expect.poll(async () => (await cells(page, 'Working weight', 'last')).at(-1)).toContain('+14.3%')
  })

  await test.step('renamed and deleted routines keep their comparison', async () => {
    const current = (await (await call(page, 'GET', `/users/me/workout-routines/${routine.id}`)).json()) as { revision: number; exercises: { itemId: string; source: string; exerciseId: string; restSeconds: number; sets: { setId: string; type: string; reps?: number; weightKg?: number }[] }[] }
    const exercises = current.exercises.map(({ itemId, source, exerciseId, restSeconds, sets }) => ({ itemId, source, exerciseId, restSeconds, sets: sets.map(({ setId, type, reps, weightKg }) => ({ setId, type, reps, ...(weightKg !== undefined ? { weightKg } : {}) })) }))
    expect((await call(page, 'PUT', `/users/me/workout-routines/${routine.id}`, { revision: current.revision, name: 'Push A', exercises })).status()).toBe(200)
    await page.reload()
    await expect(page.getByLabel('Routine').locator('option:checked')).toHaveText('Push A')
    expect((await call(page, 'DELETE', `/users/me/workout-routines/${routine.id}`)).status()).toBe(204)
    await page.reload()
    // A deleted routine keeps the name of its latest workout (the name when it was done).
    await expect(page.getByLabel('Routine').locator('option:checked')).toHaveText('Real Push (deleted)')
    await expect(table(page).locator('thead th')).toHaveCount(3)
    void first
  })

  await test.step('FIT-51: the session ends on the server mid-workout; nothing is lost and it continues after signing in', async () => {
    const created = await call(page, 'POST', '/users/me/workout-routines', {
      name: 'Expiry Push',
      exercises: [{ itemId: 'bench', source: 'catalog', exerciseId: 'chest.barbell-bench-press', restSeconds: 60, sets: [{ setId: 'a', type: 'normal', reps: 8, weightKg: 70 }] }],
    })
    expect(created.status()).toBe(201)
    await page.goto('/workouts')
    await page.getByRole('button', { name: 'Start Workout: Expiry Push' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Expiry Push' })).toBeVisible()
    // The real API told the app when the session ends (fixed 14-day lifetime).
    const lease = await page.evaluate(() => JSON.parse(localStorage.getItem('fitness-ai:verified-session:v1') ?? 'null') as { expiresAt: number } | null)
    expect(lease!.expiresAt - Date.now()).toBeGreaterThan(13 * 86_400_000)

    // Every session of the account ends elsewhere ("Sign out everywhere" on another device).
    const elsewhere = await request.newContext({ baseURL: APP_URL, extraHTTPHeaders: { Origin: APP_URL } })
    expect((await elsewhere.post('/api/auth/login', { data: { email, password: PASSWORD } })).status()).toBe(200)
    expect((await elsewhere.post('/api/auth/logout-all')).status()).toBe(204)
    await elsewhere.dispose()

    await page.getByRole('button', { name: 'Log without timer' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Log in' })).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText('A workout is saved on this device')).toBeVisible()
    expect(await db.doneSets(userId)).toBe(0)
    await page.getByLabel('Email').fill(email)
    await page.getByLabel('Password').fill(PASSWORD)
    await page.getByRole('button', { name: 'Log in' }).click()
    // Back where the 401 happened (the login page's redirect).
    await expect(page).toHaveURL(/\/workouts\/session$/)
    await expect(page.locator('li[data-set][data-state="done"]')).toHaveCount(1)
    await expect(page.getByTestId('sync-status')).toHaveAttribute('data-status', 'saved', { timeout: 20_000 })
    await expect.poll(() => db.doneSets(userId)).toBe(1)
  })

  await test.step('clean up: delete the test account and every record of it', async () => {
    expect((await call(page, 'DELETE', '/users/me', { password: PASSWORD })).status()).toBe(204)
    for (const collection of ['users', 'workoutroutines', 'workoutsessions'] as const) expect(await db.count(collection, userId), collection).toBe(0)
  })
})
