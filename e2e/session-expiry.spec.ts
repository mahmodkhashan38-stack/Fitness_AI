import { expect, test, type Page } from '@playwright/test'
import { ACCOUNTS, CURRENT_PASSWORD, mockApi, sampleRoutine, type MockAccount } from './support/mock-api'

/**
 * FIT-51: a stored workout when the session expires. Nothing is lost, nothing is shown to the wrong
 * person: the same user continues after signing in again (changes sent once); another account on the
 * same browser never sees or overwrites it; offline, an expired session locks it.
 */
const withRoutine = (): MockAccount => ({ ...ACCOUNTS.standard, routines: [sampleRoutine('Push Day', 2)] })
const sam: MockAccount = { user: { ...ACCOUNTS.standard.user, id: '64b7f0c2a1b2c3d4e5f60799', email: 'sam@example.com', name: 'Sam Lee' }, profile: ACCOUNTS.standard.profile, routines: [] }
const status = (page: Page) => page.getByTestId('sync-status')
const LEASE = 'fitness-ai:verified-session:v1'
const storedCopy = (page: Page, userId: string) => page.evaluate((key) => localStorage.getItem(key), `fitness-ai:workout:v1:${userId}`)

async function startWorkout(page: Page) {
  await page.goto('/workouts')
  await page.getByRole('button', { name: 'Start Workout: Push Day' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Push Day' })).toBeVisible()
}

async function logIn(page: Page, email: string) {
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(CURRENT_PASSWORD)
  await page.getByRole('button', { name: 'Log in' }).click()
  await expect(page).not.toHaveURL(/\/login/)
}

test.describe('session expiry and the stored workout (FIT-51)', () => {
  test.skip(({ colorScheme }) => colorScheme === 'dark', 'theme-independent behaviour')

  test('expired online mid-workout: nothing shown until signed in, nothing lost, the same user’s changes are sent once', async ({ page }) => {
    const api = await mockApi(page, withRoutine())
    await startWorkout(page)
    api.expireSession()
    await page.getByRole('button', { name: 'Log without timer' }).click()
    // The 401 makes the app check the session: the login page, with no workout details on it.
    await expect(page.getByRole('heading', { level: 1, name: 'Log in' })).toBeVisible({ timeout: 10_000 })
    await expect(page.getByText('A workout is saved on this device')).toBeVisible()
    await expect(page.getByText('Push Day')).toHaveCount(0)
    expect(JSON.parse((await storedCopy(page, ACCOUNTS.standard.user.id))!)).toMatchObject({ dirty: true })
    expect(await page.evaluate((key) => localStorage.getItem(key), LEASE)).toBeNull()

    await logIn(page, ACCOUNTS.standard.user.email)
    await expect(page.getByRole('heading', { level: 1, name: 'Push Day' })).toBeVisible()
    await expect(page.locator('li[data-set][data-state="done"]')).toHaveCount(1)
    await expect(status(page)).toHaveAttribute('data-status', 'saved', { timeout: 10_000 })
    expect(api.account()!.activeSession!.exercises[0]!.sets[0]!.endedAt).toBeTruthy()
    // Sent once after signing in: the set is on the server once, and no save was repeated.
    const doneOnServer = api.account()!.activeSession!.exercises.flatMap((item) => item.sets).filter((set) => set.endedAt)
    expect(doneOnServer).toHaveLength(1)
    const saves = api.writes.filter((write) => write.call.startsWith('PUT /api/users/me/workout-sessions/')).map((write) => JSON.stringify(write.body))
    expect(saves.length).toBeGreaterThan(0)
    expect(new Set(saves).size).toBe(saves.length)
    expect(api.unexpected).toEqual([])
  })

  test('expired session, reopened offline: the workout is locked (no details), kept, and continues after signing in', async ({ page }) => {
    const api = await mockApi(page, withRoutine())
    await startWorkout(page)
    await page.getByRole('button', { name: 'Log without timer' }).click()
    await expect(status(page)).toHaveAttribute('data-status', 'saved', { timeout: 10_000 })
    // The session ended an hour ago (as the server said when it confirmed it).
    await page.evaluate((key) => {
      const lease = JSON.parse(localStorage.getItem(key)!) as { expiresAt: number }
      localStorage.setItem(key, JSON.stringify({ ...lease, expiresAt: Date.now() - 3_600_000 }))
    }, LEASE)
    let reachable = false
    await page.route('**/api/**', (route) => (reachable ? route.fallback() : route.abort('internetdisconnected')))
    await page.reload()
    await expect(page.getByRole('heading', { level: 1, name: 'Can’t reach Fitness AI' })).toBeVisible()
    await expect(page.getByText('A workout is saved on this device')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Continue workout' })).toHaveCount(0)
    await expect(page.getByText('Push Day')).toHaveCount(0)
    expect(await storedCopy(page, ACCOUNTS.standard.user.id)).not.toBeNull()

    // Back online, the server says the session is over: log in, the workout continues.
    api.expireSession()
    reachable = true
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Log in' })).toBeVisible()
    await logIn(page, ACCOUNTS.standard.user.email)
    await page.goto('/workouts/session')
    await expect(page.locator('li[data-set][data-state="done"]')).toHaveCount(1)
  })

  test('a valid session reopened offline still continues the workout (FIT-40)', async ({ page }) => {
    await mockApi(page, withRoutine())
    await startWorkout(page)
    await page.route('**/api/**', (route) => route.abort('internetdisconnected'))
    await page.reload()
    await page.getByRole('button', { name: 'Continue workout' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Push Day' })).toBeVisible()
  })

  test('another account on the same browser never sees or overwrites the stored workout; its own user gets it back', async ({ page }) => {
    const api = await mockApi(page, withRoutine())
    api.addAccount(sam)
    await startWorkout(page)
    api.expireSession()
    await page.getByRole('button', { name: 'Log without timer' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Log in' })).toBeVisible({ timeout: 10_000 })
    const before = await storedCopy(page, ACCOUNTS.standard.user.id)

    await logIn(page, sam.user.email)
    await expect(page.getByRole('heading', { level: 1 })).not.toHaveText('Log in')
    await page.goto('/workouts')
    await expect(page.getByTestId('resume-workout')).toHaveCount(0)
    await expect(page.getByText('Push Day')).toHaveCount(0)
    // Signing out as Sam leaves Alex's copy as it was.
    await page.goto('/profile')
    await page.getByRole('button', { name: 'Log out' }).first().click()
    await expect(page.getByRole('heading', { level: 1, name: 'Log in' })).toBeVisible()
    expect(await storedCopy(page, ACCOUNTS.standard.user.id)).toBe(before)

    await logIn(page, ACCOUNTS.standard.user.email)
    await page.goto('/workouts/session')
    await expect(page.locator('li[data-set][data-state="done"]')).toHaveCount(1)
    await expect(status(page)).toHaveAttribute('data-status', 'saved', { timeout: 10_000 })
    expect(api.account()!.activeSession!.exercises[0]!.sets[0]!.endedAt).toBeTruthy()
  })

  test('another tab signs in as someone else: this tab follows at once and the workout stays untouched', async ({ context }) => {
    const api = await mockApi(context, withRoutine())
    api.addAccount(sam)
    const page = await context.newPage()
    await startWorkout(page)
    const before = await storedCopy(page, ACCOUNTS.standard.user.id)
    const other = await context.newPage()
    await other.goto('/login')
    // The shared cookie now belongs to Sam (as after logging in elsewhere on this browser).
    api.expireSession()
    await other.goto('/login')
    await logIn(other, sam.user.email)
    await expect(other.getByRole('heading', { level: 1 })).not.toHaveText('Log in')
    // The first tab checks again and shows Sam's app, without Alex's workout.
    await expect(page.getByRole('heading', { level: 1, name: 'Push Day' })).toHaveCount(0, { timeout: 10_000 })
    await page.goto('/workouts')
    await expect(page.getByTestId('resume-workout')).toHaveCount(0)
    expect(await storedCopy(page, ACCOUNTS.standard.user.id)).toBe(before)
  })
})
