import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { ACCOUNTS, mockApi, sampleRoutine, startedSession, type MockAccount } from './support/mock-api'

/**
 * Active workout milestone (FIT-39–41) in a real browser against the stateful mock API: start from
 * a routine, the guided set flow, timers that survive reloads, offline saving, finishing and
 * discarding, the Resume banner. Runs on phone and desktop, light and dark (accessibility in both).
 */
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const T0 = new Date('2026-11-28T09:00:00.000Z')

async function axe(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG).analyze()
  expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`)).toEqual([])
}

async function expectTouchTarget(locator: Locator) {
  const box = await locator.boundingBox()
  expect(box, 'element is visible').not.toBeNull()
  expect(Math.round(box!.height)).toBeGreaterThanOrEqual(44)
  expect(Math.round(box!.width)).toBeGreaterThanOrEqual(44)
}

const withRoutine = (): MockAccount => ({ ...ACCOUNTS.standard, routines: [sampleRoutine('Push Day', 2)] })
const primary = (page: Page) => page.getByTestId('primary-action')
const status = (page: Page) => page.getByTestId('sync-status')
const setRow = (page: Page, n: number) => page.locator('li[data-set]').nth(n - 1)

async function startWorkout(page: Page) {
  await page.goto('/workouts')
  await page.getByRole('button', { name: 'Start Workout: Push Day' }).click()
  await expect(page).toHaveURL(/\/workouts\/session$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Push Day' })).toBeVisible()
}

test.describe('behaviour', () => {
  test.skip(({ colorScheme }) => colorScheme === 'dark', 'theme-independent behaviour')

  test('start from a routine, log sets with the set and rest timers, correct one, then finish and see the summary', async ({ page }) => {
    await page.clock.install({ time: T0 })
    const api = await mockApi(page, withRoutine())
    await startWorkout(page)
    expect(api.writes[0]).toMatchObject({ call: 'POST /api/users/me/workout-sessions', body: { routineId: api.account()!.routines![0]!.id, timeZone: expect.any(String) } })
    await expect(page.getByRole('heading', { level: 2, name: 'Barbell Bench Press' })).toBeVisible()
    await expect(page.getByText('First time with this exercise.')).toBeVisible()

    // The next set comes pre-filled with the plan: 40 kg × 10.
    await expect(page.getByLabel('Weight (kg)', { exact: true })).toHaveValue('40')
    await expect(page.getByLabel('Reps', { exact: true })).toHaveValue('10')
    await expectTouchTarget(page.getByRole('button', { name: 'Reps: plus 1' }))
    await page.getByRole('button', { name: 'Reps: minus 1' }).click()
    await expect(page.getByLabel('Reps', { exact: true })).toHaveValue('9')

    await primary(page).click()
    await expect(primary(page)).toHaveText('Finish Set')
    await page.clock.fastForward(45_000)
    await expect(page.getByTestId('set-timer')).toHaveText(/0:4[5-6]/)
    await primary(page).click()
    await expect(page.getByTestId('rest-timer')).toBeVisible()
    await expect(page.getByTestId('rest-remaining')).toHaveText('1:30')
    await page.getByRole('button', { name: '+15 s of rest' }).click()
    await expect(page.getByTestId('rest-remaining')).toHaveText('1:45')
    await page.clock.fastForward(30_000)
    await expect(page.getByTestId('rest-remaining')).toHaveText(/1:1[45]/)
    await expect(status(page)).toHaveAttribute('data-status', 'saved')

    // Set 2 without the timer, set 3 started then finished; the rest is skipped first.
    await page.getByRole('button', { name: 'Skip rest' }).click()
    await expect(page.getByTestId('rest-timer')).toHaveCount(0)
    await page.getByRole('button', { name: 'Log without timer' }).click()
    await expect(setRow(page, 2)).toHaveAttribute('data-state', 'done')
    await primary(page).click()
    await page.clock.fastForward(20_000)
    await primary(page).click()
    await expect(page.getByTestId('exercise-summary')).toContainText('Barbell Bench Press done')

    // Correcting a recorded set: the server marks it as corrected.
    await setRow(page, 1).getByRole('button', { name: 'Actions for set 1' }).click()
    await page.getByRole('menuitem', { name: 'Correct weight or reps' }).click()
    await page.getByRole('dialog', { name: 'Correct set 1' }).getByLabel('Reps').fill('8')
    await page.getByRole('dialog', { name: 'Correct set 1' }).getByRole('button', { name: 'Save' }).click()
    await expect(setRow(page, 1)).toContainText('40 kg × 8')
    await expect(setRow(page, 1).getByText('Corrected')).toBeVisible()

    await primary(page).click()
    await expect(page.getByRole('heading', { level: 2, name: 'Flat Dumbbell Press' })).toBeVisible()
    await page.getByRole('button', { name: 'Workout actions' }).click()
    await page.getByRole('menuitem', { name: 'Finish workout' }).click()
    const finish = page.getByRole('alertdialog', { name: 'Finish this workout?' })
    await expect(finish).toContainText('3 sets are recorded. 3 sets weren’t done and won’t be recorded.')
    await finish.getByRole('button', { name: 'Finish workout' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Workout complete' })).toBeVisible()
    await expect(page.getByRole('article', { name: 'Barbell Bench Press' })).toContainText('Working sets3')

    const complete = api.writes.find((write) => write.call.endsWith('/complete'))
    expect(complete?.body).toMatchObject({ revision: expect.any(Number), finishedAt: expect.any(String) })
    const stored = api.account()!.completedSessions![0]!
    expect(stored.exercises[0]!.sets.map((set) => [set.reps, set.startedAt !== undefined, set.endedAt !== undefined, set.corrected])).toEqual([
      [8, true, true, true],
      [10, false, true, false],
      [10, true, true, false],
    ])
    await page.getByRole('button', { name: 'Back to workouts' }).click()
    await expect(page.getByRole('article', { name: 'Push Day', exact: true })).toContainText('Last performed')
    await expect(page.getByTestId('resume-workout')).toHaveCount(0)
    expect(api.unexpected).toEqual([])
  })

  test('timers are right after a reload mid-set and mid-rest, including a paused rest', async ({ page }) => {
    await page.clock.install({ time: T0 })
    await mockApi(page, withRoutine())
    await startWorkout(page)
    await primary(page).click()
    await page.clock.fastForward(30_000)
    await page.reload()
    await expect(page.getByTestId('set-timer')).toHaveText(/0:3[01]/)
    await expect(page.getByTestId('workout-timer')).toHaveText(/0:3[01]/)

    await primary(page).click()
    await page.clock.fastForward(20_000)
    await page.reload()
    await expect(page.getByTestId('rest-remaining')).toHaveText(/1:1[01]/)
    await page.getByRole('button', { name: 'Pause' }).click()
    await page.clock.fastForward(60_000)
    await page.reload()
    await expect(page.getByText('Rest paused')).toBeVisible()
    await expect(page.getByTestId('rest-remaining')).toHaveText(/1:1[01]/)
    await page.getByRole('button', { name: 'Resume' }).click()
    await page.clock.fastForward(10_000)
    await expect(page.getByTestId('rest-remaining')).toHaveText(/(1:00|0:59)/)
  })

  test('offline: changes are kept on the device and sent once the connection is back; finishing offline is queued', async ({ page, context }) => {
    const api = await mockApi(page, withRoutine())
    await startWorkout(page)
    await context.setOffline(true)
    await page.getByRole('button', { name: 'Log without timer' }).click()
    await expect(status(page)).toHaveAttribute('data-status', 'offline')
    await expect(status(page)).toContainText('Offline · kept on this device')
    await context.setOffline(false)
    await expect(status(page)).toHaveAttribute('data-status', 'saved', { timeout: 10_000 })
    expect(api.account()!.activeSession!.exercises[0]!.sets[0]!.endedAt).toBeDefined()

    await context.setOffline(true)
    await page.getByRole('button', { name: 'Workout actions' }).click()
    await page.getByRole('menuitem', { name: 'Finish workout' }).click()
    await page.getByRole('alertdialog', { name: 'Finish this workout?' }).getByRole('button', { name: 'Finish workout' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Workout finished' })).toBeVisible()
    await expect(page.getByText('Saved on this device.')).toBeVisible()
    await context.setOffline(false)
    await expect(page.getByRole('heading', { level: 1, name: 'Workout complete' })).toBeVisible({ timeout: 10_000 })
    expect(api.account()!.completedSessions).toHaveLength(1)
    expect(api.account()!.activeSession).toBeNull()
  })

  test('reopened while the server can’t be reached, the stored workout can be continued and syncs later', async ({ page }) => {
    const api = await mockApi(page, withRoutine())
    await startWorkout(page)
    let reachable = false
    await page.route('**/api/**', (route) => (reachable ? route.fallback() : route.abort('internetdisconnected')))
    await page.reload()
    await expect(page.getByRole('heading', { level: 1, name: 'Can’t reach Fitness AI' })).toBeVisible()
    await page.getByRole('button', { name: 'Continue workout' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Push Day' })).toBeVisible()
    await page.getByRole('button', { name: 'Log without timer' }).click()
    await expect(status(page)).toHaveAttribute('data-status', 'offline')
    reachable = true
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(() => api.account()!.activeSession!.exercises[0]!.sets[0]!.endedAt ?? null, { timeout: 10_000 }).not.toBeNull()
  })

  test('the Resume banner shows on other screens; a second tab follows; going to the background saves at once; discard asks first', async ({ page, context }) => {
    // One server for both tabs.
    const api = await mockApi(context, withRoutine())
    await startWorkout(page)
    await page.goto('/profile')
    const banner = page.getByTestId('resume-workout')
    await expect(banner).toContainText('Workout in progress')
    await expect(banner).toContainText('Push Day')
    await banner.getByRole('button', { name: 'Resume' }).click()
    await expect(page).toHaveURL(/\/workouts\/session$/)

    const second = await context.newPage()
    await second.goto('/workouts/session')
    await page.getByRole('button', { name: 'Log without timer' }).click()
    await expect(second.locator('[data-state="done"]')).toHaveCount(1)
    await second.close()

    // Background: sent at once (keepalive), not after the 2 s delay.
    const saves = api.writes.filter((write) => write.call.startsWith('PUT')).length
    await page.getByRole('button', { name: 'Reps: plus 1' }).click()
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect.poll(() => api.writes.filter((write) => write.call.startsWith('PUT')).length, { timeout: 1_500 }).toBeGreaterThan(saves)
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    })

    await page.getByRole('button', { name: 'Workout actions' }).click()
    await page.getByRole('menuitem', { name: 'Discard workout' }).click()
    const dialog = page.getByRole('alertdialog', { name: 'Discard this workout?' })
    await dialog.getByRole('button', { name: 'Keep workout' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Push Day' })).toBeVisible()
    await page.getByRole('button', { name: 'Workout actions' }).click()
    await page.getByRole('menuitem', { name: 'Discard workout' }).click()
    await dialog.getByRole('button', { name: 'Discard workout' }).click()
    await expect(page).toHaveURL(/\/workouts$/)
    await expect.poll(() => api.account()!.activeSession ?? null).toBeNull()
    await expect(page.getByTestId('resume-workout')).toHaveCount(0)
    expect(api.account()!.routines![0]!.exercises).toEqual(withRoutine().routines![0]!.exercises)
  })

  test('a workout changed on another device asks which version to keep', async ({ page }) => {
    const api = await mockApi(page, withRoutine())
    await startWorkout(page)
    // Another device saves first.
    const account = api.account()!
    account.activeSession!.revision = 9
    await page.getByRole('button', { name: 'Log without timer' }).click()
    const dialog = page.getByRole('alertdialog', { name: 'This workout changed on another device' })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: 'Keep this device’s version' }).click()
    await expect(status(page)).toHaveAttribute('data-status', 'saved')
    expect(api.writes.filter((write) => write.call.startsWith('PUT')).at(-1)!.body).toMatchObject({ revision: 9 })
  })

  test('add, reorder, replace and remove exercises during the workout', async ({ page }) => {
    await mockApi(page, withRoutine())
    await startWorkout(page)
    await page.getByRole('button', { name: 'Workout actions' }).click()
    await page.getByRole('menuitem', { name: 'Exercises' }).click()
    const list = page.getByRole('dialog', { name: 'Exercises' })
    await list.getByRole('button', { name: /^Move Barbell Bench Press down$/ }).click()
    await expect(list.getByRole('listitem').first()).toContainText('Flat Dumbbell Press')
    await list.getByRole('button', { name: 'Replace Flat Dumbbell Press' }).click()
    const sheet = page.getByRole('dialog', { name: 'Add exercises' })
    await sheet.getByLabel('Search exercises').fill('push-up')
    await sheet.getByRole('checkbox', { name: /Push-up/ }).first().check()
    await sheet.getByRole('button', { name: 'Add (1)' }).click()
    await page.getByRole('button', { name: 'Workout actions' }).click()
    await page.getByRole('menuitem', { name: 'Exercises' }).click()
    await expect(list.getByRole('listitem').first()).toContainText('Push-up')
    await list.getByRole('button', { name: 'Remove Barbell Bench Press' }).click()
    await expect(list.getByRole('listitem')).toHaveCount(1)
    await list.getByRole('button', { name: 'Done' }).last().click()
  })
})

test('accessibility: the workout screen with a running set and with the rest timer', async ({ page }) => {
  await page.clock.install({ time: T0 })
  const routine = sampleRoutine('Push Day', 2)
  await mockApi(page, { ...ACCOUNTS.standard, routines: [routine], activeSession: startedSession(routine, T0.toISOString()) })
  await page.goto('/workouts/session')
  await expect(page.getByRole('heading', { level: 1, name: 'Push Day' })).toBeVisible()
  await axe(page)
  await primary(page).click()
  await axe(page)
  await primary(page).click()
  await expect(page.getByTestId('rest-timer')).toBeVisible()
  await axe(page)
  await page.getByRole('button', { name: 'Workout actions' }).click()
  await page.getByRole('menuitem', { name: 'Finish workout' }).click()
  await axe(page)
})
