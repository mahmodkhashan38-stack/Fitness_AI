import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Locator, type Page, type Route } from '@playwright/test'
import { ACCOUNTS, completedWorkout, mockApi, sampleRoutine, type MockAccount } from './support/mock-api'

/**
 * Workout editing (FIT-52) in a real browser against the stateful mock API: correcting a finished
 * workout from its details (values, set type, times, sets, exercises, notes), the safety around it
 * (unsaved changes, offline, failed saves) and corrections during an active workout. Runs on phone
 * and desktop, light and dark (accessibility in both).
 */
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const NOW = new Date('2026-11-26T12:00:00.000Z')
const STARTED = '2026-11-25T10:00:00.000Z'

async function axe(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG).analyze()
  expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`)).toEqual([])
}

async function expectNoHorizontalOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
}

async function expectTouchTarget(locator: Locator) {
  const box = await locator.boundingBox()
  expect(box, 'element is visible').not.toBeNull()
  expect(Math.round(box!.height)).toBeGreaterThanOrEqual(44)
}

const routine = sampleRoutine('Push Day', 2)
/** One finished workout: bench and dumbbell press, three timed sets each (set n: 1:30 + 2:10 × (n − 1) after the start, 40 s). */
const withWorkout = (): MockAccount => ({ ...ACCOUNTS.standard, routines: [routine], completedSessions: [completedWorkout(routine, STARTED)] })
const benchSets = (page: Page) => page.getByRole('list', { name: 'Sets of Barbell Bench Press' }).getByRole('listitem')
const abortRequest = (route: Route) => route.abort('internetdisconnected')

async function openEditor(page: Page) {
  await page.goto('/workouts?tab=history')
  await page.getByRole('list', { name: 'Completed workouts' }).getByRole('article').first().getByRole('link').click()
  await expect(page.getByRole('heading', { level: 1, name: 'Push Day' })).toBeVisible()
  await page.getByRole('button', { name: 'Edit workout' }).click()
  await expect(page).toHaveURL(/\/workouts\/history\/[0-9a-f]+\/edit$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Edit workout' })).toBeVisible()
}

test.describe('behaviour', () => {
  test.skip(({ colorScheme }) => colorScheme === 'dark', 'theme-independent behaviour')

  test('corrects a finished workout: values, set type, time, an added set, a removed set, notes; details and history follow', async ({ page }) => {
    await page.clock.install({ time: NOW })
    const api = await mockApi(page, withWorkout())
    await openEditor(page)

    const sets = benchSets(page)
    await expect(sets).toHaveCount(3)
    await expect(sets.nth(0)).toContainText('Target 10 reps · 40 kg')
    await expect(sets.nth(0)).toContainText('10:01:30–10:02:10 · 0:40')
    await expect(sets.nth(1).getByLabel('Weight (kg)', { exact: true })).toHaveAttribute('inputmode', 'decimal')
    await expect(sets.nth(1).getByLabel('Reps', { exact: true })).toHaveAttribute('inputmode', 'numeric')
    await expectTouchTarget(sets.nth(1).getByRole('button', { name: 'Reps: plus 1' }))

    await sets.nth(1).getByLabel('Reps', { exact: true }).fill('8')
    await expect(sets.nth(1).getByText('Corrected')).toBeVisible()
    await sets.nth(2).getByLabel('Type').selectOption('warmup')

    await sets.nth(0).getByRole('button', { name: 'Correct time of set 1' }).click()
    const timeDialog = page.getByRole('dialog', { name: 'Correct the time of set 1 of Barbell Bench Press' })
    await timeDialog.getByLabel('Started').fill('10:00:30')
    await expect(timeDialog).toContainText('Set time 1:40.')
    await timeDialog.getByRole('button', { name: 'Save' }).click()
    await expect(sets.nth(0)).toContainText('10:00:30–10:02:10 · 1:40')

    await page.getByRole('button', { name: 'Add set to Barbell Bench Press' }).click()
    await expect(sets).toHaveCount(4)
    await expect(sets.nth(3)).toContainText('Untimed · logged')
    await page.getByRole('article', { name: 'Barbell Bench Press' }).getByLabel('Notes').fill('Pause longer')

    await page.getByRole('list', { name: 'Sets of Flat Dumbbell Press' }).getByRole('listitem').nth(2).getByRole('button', { name: 'Remove set 3' }).click()
    const confirm = page.getByRole('alertdialog', { name: 'Remove set 3?' })
    await expect(confirm).toContainText('recalculated')
    await confirm.getByRole('button', { name: 'Remove' }).click()

    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page).toHaveURL(/\/workouts\/history\/[0-9a-f]+$/)
    await expect(page.getByText('Workout updated. Totals, records and statistics were recalculated.')).toBeVisible()
    const bench = page.getByRole('article', { name: 'Barbell Bench Press' })
    await expect(bench.getByRole('row')).toHaveCount(5)
    await expect(bench.getByRole('row').nth(1)).toContainText('1:40')
    await expect(bench.getByRole('row').nth(2)).toContainText('40 kg × 8')
    await expect(bench.getByRole('row').nth(3)).toContainText('Warm-up')
    await expect(bench.getByText('Corrected')).toHaveCount(4)
    await expect(bench).toContainText('Notes: Pause longer')
    await expect(page.getByRole('article', { name: 'Flat Dumbbell Press' }).getByRole('row')).toHaveCount(3)

    const edit = api.writes.find((write) => write.call.startsWith('PUT'))
    expect(edit?.body).toMatchObject({ revision: 5 })
    expect(Object.keys(edit!.body as object).sort()).toEqual(['exercises', 'revision'])
    const stored = api.account()!.completedSessions![0]!
    expect([stored.status, stored.startedAt, stored.revision]).toEqual(['completed', STARTED, 6])
    // The added set copies the last set (now a warm-up): two working sets, 10 + 8 reps.
    expect(stored.exercises[0]!.summary).toMatchObject({ completedSets: 2, warmupSets: 2, reps: 18 })

    // History shows the recalculated totals.
    await page.getByRole('button', { name: 'History' }).click()
    await expect(page.getByRole('list', { name: 'Completed workouts' }).getByRole('article').first()).toContainText('Push Day')
    expect(api.unexpected).toEqual([])
  })

  test('cancel, unsaved-changes warning, offline and a failed save keep the edits safe', async ({ page, context }) => {
    await page.clock.install({ time: NOW })
    const api = await mockApi(page, withWorkout())
    await openEditor(page)
    // No changes: Cancel goes straight back.
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Push Day' })).toBeVisible()
    await page.getByRole('button', { name: 'Edit workout' }).click()

    await benchSets(page).nth(0).getByLabel('Reps', { exact: true }).fill('9')
    await page.getByRole('button', { name: 'Cancel' }).click()
    const leave = page.getByRole('alertdialog', { name: 'Leave without saving?' })
    await leave.getByRole('button', { name: 'Keep editing' }).click()
    await expect(benchSets(page).nth(0).getByLabel('Reps', { exact: true })).toHaveValue('9')

    // Offline: says so, can't save; the edit stays.
    await context.setOffline(true)
    await page.route('**/api/**', abortRequest)
    await expect(page.getByText('A finished workout can be changed only online. Your edits stay here until you save.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Save changes' })).toBeDisabled()
    await context.setOffline(false)
    await page.unroute('**/api/**', abortRequest)

    // A failed save keeps everything; the next one works.
    let failures = 1
    await page.route('**/api/users/me/workout-sessions/*?status=completed', async (route) => {
      if (route.request().method() === 'PUT' && failures > 0) {
        failures -= 1
        return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: 'x' } } })
      }
      return route.fallback()
    })
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByText('Couldn’t save your changes. They are still here: try again.')).toBeVisible()
    await expect(benchSets(page).nth(0).getByLabel('Reps', { exact: true })).toHaveValue('9')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByText('Workout updated. Totals, records and statistics were recalculated.')).toBeVisible()
    expect(api.account()!.completedSessions![0]!.exercises[0]!.sets[0]!).toMatchObject({ reps: 9, corrected: true })
  })

  test('during a workout: correct a recorded set’s time and type; the server marks it corrected', async ({ page }) => {
    const T0 = new Date('2026-11-28T09:00:00.000Z')
    await page.clock.install({ time: T0 })
    const api = await mockApi(page, { ...ACCOUNTS.standard, routines: [routine] })
    await page.goto('/workouts')
    await page.getByRole('button', { name: 'Start Workout: Push Day' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Push Day' })).toBeVisible()
    const primary = page.getByTestId('primary-action')
    await page.clock.fastForward(60_000)
    await primary.click()
    await page.clock.fastForward(45_000)
    await primary.click()
    await expect(page.getByTestId('rest-timer')).toBeVisible()
    await expect(page.getByTestId('sync-status')).toHaveAttribute('data-status', 'saved')

    const first = page.locator('li[data-set]').nth(0)
    const recordedEnd = api.account()!.activeSession!.exercises[0]!.sets[0]!.endedAt
    await first.getByRole('button', { name: 'Actions for set 1' }).click()
    await page.getByRole('menuitem', { name: 'Correct time' }).click()
    const dialog = page.getByRole('dialog', { name: 'Correct the time of set 1' })
    await expect(dialog.getByLabel('Started')).toHaveValue(/^09:01:0[01]$/)
    await dialog.getByLabel('Started').fill('09:01:15')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(first).toContainText(/· 0:3[01]/)
    await expect(first.getByText('Corrected')).toBeVisible()
    // The rest countdown keeps running from the set's end.
    await expect(page.getByTestId('rest-timer')).toBeVisible()

    await first.getByRole('button', { name: 'Actions for set 1' }).click()
    await page.getByRole('menuitem', { name: 'Make a warm-up set' }).click()
    await expect(first).toContainText('Warm-up')
    await expect(page.getByTestId('sync-status')).toHaveAttribute('data-status', 'saved')
    const stored = api.account()!.activeSession!.exercises[0]!.sets[0]!
    expect(stored).toMatchObject({ type: 'warmup', startedAt: '2026-11-28T09:01:15.000Z', corrected: true })
    // The finish was left as it was: its exact recorded time is kept.
    expect(stored.endedAt).toBe(recordedEnd)
  })
})

test.describe('appearance', () => {
  test('the editor and the time dialog: accessible, no horizontal overflow, in both themes', async ({ page }) => {
    await page.clock.install({ time: NOW })
    await mockApi(page, withWorkout())
    await openEditor(page)
    await expectNoHorizontalOverflow(page)
    await axe(page)
    await expectTouchTarget(page.getByRole('button', { name: 'Save changes' }))
    await benchSets(page).nth(1).getByLabel('Reps', { exact: true }).fill('')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByText('Check the highlighted sets and try again.')).toBeVisible()
    await axe(page)
    await benchSets(page).nth(0).getByRole('button', { name: 'Correct time of set 1' }).click()
    await expect(page.getByRole('dialog', { name: /Correct the time/ })).toBeVisible()
    await axe(page)
    await expectNoHorizontalOverflow(page)
  })
})
