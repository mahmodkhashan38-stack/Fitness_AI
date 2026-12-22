import AxeBuilder from '@axe-core/playwright'
import { expect, request, test, type Page } from '@playwright/test'
import { APP_URL } from './stack'
import { openDatabase, type Database } from './database'

/**
 * The whole Workout Management lifecycle (FIT-29) on the real stack: real frontend, Worker, API and
 * an isolated database. No mocks; times are real. Each browser project uses its own new account.
 */
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const PASSWORD = 'a long and private passphrase'

let db: Database
test.beforeAll(async () => {
  db = await openDatabase()
  await freshRateLimitBudget()
})

/**
 * Every browser project runs the lifecycle from the same IP (127.0.0.1), and one run makes about 60 API
 * requests in under a minute. The API's general limit is 120 requests a minute per IP (draft-8
 * `RateLimit: "…"; r=<remaining>; t=<seconds to reset>`), so a second run waits for a fresh window
 * instead of failing on 429, which a real user on their own IP would never meet this way.
 */
async function freshRateLimitBudget() {
  const api = await request.newContext({ baseURL: APP_URL })
  const header = (await api.get('/api/auth/me')).headers()['ratelimit'] ?? ''
  await api.dispose()
  const remaining = Number(/r=(\d+)/.exec(header)?.[1] ?? Infinity)
  const reset = Number(/t=(\d+)/.exec(header)?.[1] ?? 0)
  if (remaining < 100) await new Promise((resolve) => setTimeout(resolve, (reset + 1) * 1000))
}
test.afterAll(async () => {
  await db.close()
})

/** Fails the test on any request that leaves this machine (production must never be reached). */
async function localOnly(page: Page) {
  const outside: string[] = []
  await page.context().route(/.*/, (route) => {
    const { hostname, protocol } = new URL(route.request().url())
    if (protocol === 'data:' || protocol === 'blob:' || hostname === 'localhost' || hostname === '127.0.0.1') return route.continue()
    outside.push(route.request().url())
    return route.abort()
  })
  return outside
}

async function axe(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG).analyze()
  expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`)).toEqual([])
}

const sheet = (page: Page) => page.getByRole('dialog', { name: 'Add exercises' })
const exercise = (page: Page, name: string) => page.getByRole('article', { name: new RegExp(`${name}$`) })
const primary = (page: Page) => page.getByTestId('primary-action')
const status = (page: Page) => page.getByTestId('sync-status')
const accountMenu = (page: Page) => page.getByRole('button', { name: /^Account menu for/ })

async function finishWorkout(page: Page) {
  await page.getByRole('button', { name: 'Workout actions' }).click()
  await page.getByRole('menuitem', { name: 'Finish workout' }).click()
  await page.getByRole('alertdialog', { name: 'Finish this workout?' }).getByRole('button', { name: 'Finish workout' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Workout complete' })).toBeVisible()
}

test.setTimeout(180_000)

test('register, plan, train (online and offline), review history and progress, delete, then delete the account', async ({ page, context }, info) => {
  const outside = await localOnly(page)
  const email = `real-${info.project.name}-${Date.now()}@example.com`

  await test.step('register and sign in again', async () => {
    await page.goto('/register')
    await page.getByLabel('Name').fill('Real Stack')
    await page.getByLabel('Email').fill(email)
    await page.getByLabel('Password').fill(PASSWORD)
    await page.getByRole('button', { name: 'Next' }).click()
    await page.getByText('Female', { exact: true }).click()
    await page.getByLabel('Birth year').fill('1995')
    await page.getByLabel('Height').fill('170')
    await page.getByLabel('Weight').fill('64')
    await page.getByRole('button', { name: 'Next' }).click()
    await page.getByText('Muscle Gain', { exact: true }).click()
    await page.getByRole('group', { name: 'Training days per week' }).getByText('3', { exact: true }).click()
    await page.getByRole('button', { name: 'Next' }).click()
    await page.getByRole('button', { name: 'Create account' }).click()
    await expect(page).not.toHaveURL(/\/register/)
    await accountMenu(page).click()
    await page.getByRole('button', { name: 'Log out' }).click()
    await expect(page).toHaveURL(/\/login/)
    await page.getByLabel('Email').fill(email)
    await page.getByLabel('Password').fill(PASSWORD)
    await page.getByRole('button', { name: 'Log in' }).click()
    await expect(page).not.toHaveURL(/\/login/)
  })
  const userId = await db.userId(email)

  await test.step('create a routine with catalog and custom exercises, then edit it', async () => {
    await page.goto('/workouts')
    await page.getByRole('button', { name: 'Create Workout' }).first().click()
    await page.getByLabel('Routine name').fill('Real Push')
    await page.getByRole('button', { name: 'Add exercises' }).click()
    await sheet(page).getByRole('button', { name: /^Chest\s*10 exercises/ }).click()
    await sheet(page).getByRole('checkbox', { name: /Barbell Bench Press/ }).check()
    await sheet(page).getByRole('checkbox', { name: /Push-up/ }).check()
    await sheet(page).getByRole('button', { name: 'Add (2)' }).click()
    await page.getByRole('button', { name: 'Add exercises' }).click()
    await sheet(page).getByRole('tab', { name: 'Create custom exercise' }).click()
    await sheet(page).getByLabel('Name').fill('Landmine Press')
    await sheet(page).getByLabel('Muscle group').selectOption('shoulders')
    await sheet(page).getByLabel('Loading', { exact: true }).selectOption('unilateral')
    await sheet(page).getByRole('button', { name: 'Create and select' }).click()
    await sheet(page).getByRole('button', { name: 'Add (1)' }).click()
    const bench = exercise(page, 'Barbell Bench Press')
    await bench.getByLabel('Weight (kg)').first().fill('40')
    await bench.getByLabel('Reps', { exact: true }).first().fill('8')
    await bench.getByRole('button', { name: 'Add set' }).click()
    await page.getByRole('button', { name: 'Save routine' }).click()
    await expect(page.getByText('Saved “Real Push”.')).toBeVisible()

    await page.getByRole('button', { name: 'Actions for Real Push' }).click()
    await page.getByRole('menuitem', { name: 'Edit' }).click()
    await page.getByLabel('Routine name').fill('Real Push A')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByText('Saved “Real Push A”.')).toBeVisible()
    await page.reload()
    await expect(page.getByRole('article', { name: 'Real Push A', exact: true })).toBeVisible()
    expect(await db.count('customexercises', userId)).toBe(1)
    expect(await db.count('workoutroutines', userId)).toBe(1)
  })

  await test.step('train: a timed set, a reload mid-workout, an offline set synced later, finish', async () => {
    await page.getByRole('button', { name: 'Start Workout: Real Push A' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Real Push A' })).toBeVisible()
    await expect(page.getByRole('heading', { level: 2, name: 'Barbell Bench Press' })).toBeVisible()
    await expect(page.getByLabel('Weight (kg)', { exact: true })).toHaveValue('40')
    await primary(page).click() // Start set
    await expect(page.getByTestId('set-timer')).toHaveText(/0:0[1-9]/)
    await primary(page).click() // Finish set
    await expect(page.getByTestId('rest-timer')).toBeVisible()
    await expect(status(page)).toHaveAttribute('data-status', 'saved')

    await page.reload()
    await expect(page.getByRole('heading', { level: 1, name: 'Real Push A' })).toBeVisible()
    await expect(page.getByTestId('rest-timer')).toBeVisible()
    await page.getByRole('button', { name: 'Skip rest' }).click()

    await context.setOffline(true)
    await page.getByRole('button', { name: 'Log without timer' }).click()
    await expect(status(page)).toHaveAttribute('data-status', 'offline')
    expect(await db.doneSets(userId)).toBe(1)
    await context.setOffline(false)
    await expect(status(page)).toHaveAttribute('data-status', 'saved', { timeout: 15_000 })
    expect(await db.doneSets(userId)).toBe(2)

    await finishWorkout(page)
    await expect(page.getByRole('article', { name: 'Barbell Bench Press' })).toContainText('Working sets2')
    await page.getByRole('button', { name: 'Back to workouts' }).click()
    await expect(page.getByTestId('resume-workout')).toHaveCount(0)
  })

  await test.step('a second, heavier workout sets a new record', async () => {
    await page.getByRole('button', { name: 'Start Workout: Real Push A' }).click()
    await page.getByLabel('Weight (kg)', { exact: true }).fill('50')
    await page.getByRole('button', { name: 'Log without timer' }).click()
    await expect(status(page)).toHaveAttribute('data-status', 'saved')
    await finishWorkout(page)
    expect(await db.count('workoutsessions', userId, { status: 'completed' })).toBe(2)
  })

  await test.step('history, details, records and weekly analytics', async () => {
    await page.goto('/workouts?tab=history')
    const cards = page.getByRole('list', { name: 'Completed workouts' }).getByRole('article')
    await expect(cards).toHaveCount(2)
    await cards.last().getByRole('link').click()
    const bench = page.getByRole('article', { name: 'Barbell Bench Press' })
    await expect(bench.getByRole('row').nth(1)).toContainText('40 kg × 8')
    await expect(bench.getByRole('row').nth(2)).toContainText('Untimed')
    await axe(page)

    await page.goto('/progress?tab=overview&exercise=catalog%3Achest.barbell-bench-press')
    await expect(page.getByRole('heading', { name: 'This week (so far)' })).toBeVisible()
    const exercises = page.getByRole('region', { name: 'Records and trends' })
    await expect(exercises.getByRole('term').filter({ hasText: /^Heaviest weight$/ }).locator('xpath=..')).toContainText('50 kg')
    await axe(page)
  })

  await test.step('deleting the heavier workout recalculates records and statistics', async () => {
    await page.goto('/workouts?tab=history')
    await page.getByRole('list', { name: 'Completed workouts' }).getByRole('article').first().getByRole('link').click()
    await page.getByRole('button', { name: 'Delete' }).click()
    await page.getByRole('alertdialog', { name: 'Delete this workout?' }).getByRole('button', { name: 'Delete workout' }).click()
    await expect(page.getByText('Workout deleted from your history.')).toBeVisible()
    await expect(page.getByRole('list', { name: 'Completed workouts' }).getByRole('article')).toHaveCount(1)
    expect(await db.count('workoutsessions', userId, { status: 'completed' })).toBe(1)

    await page.goto('/progress?tab=overview&exercise=catalog%3Achest.barbell-bench-press')
    const exercises = page.getByRole('region', { name: 'Records and trends' })
    await expect(exercises.getByRole('term').filter({ hasText: /^Heaviest weight$/ }).locator('xpath=..')).toContainText('40 kg')
    await expect(page.getByRole('region', { name: 'Weekly summary' })).toContainText(/Workouts\s*1/)
  })

  await test.step('deleting the account removes every workout record', async () => {
    await page.goto('/profile')
    await page.getByRole('button', { name: 'Delete account' }).click()
    const dialog = page.getByRole('alertdialog', { name: 'Delete your account?' })
    await dialog.getByLabel('Password').fill(PASSWORD)
    await dialog.getByRole('button', { name: 'Delete my account' }).click()
    await expect(page).toHaveURL(/\/login/)
    for (const collection of ['users', 'sessions', 'fitnessprofiles', 'customexercises', 'workoutroutines', 'workoutsessions'] as const) {
      expect(await db.count(collection, userId), collection).toBe(0)
    }
    expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.includes('workout')))).toEqual([])
  })

  expect(outside).toEqual([])
})
