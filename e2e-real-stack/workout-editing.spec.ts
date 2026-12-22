import AxeBuilder from '@axe-core/playwright'
import { expect, request, test, type Page } from '@playwright/test'
import { APP_URL } from './stack'
import { openDatabase, type Database } from './database'

/**
 * Editing finished workouts (FIT-52) on the real stack: real frontend, Worker, API and an isolated
 * database. Two workouts set a record; correcting and removing sets moves the record to the next best;
 * correcting a set's times changes the stored time split. Start, finish and routine never change.
 */
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const PASSWORD = 'a long and private passphrase'

// Times typed into the editor are in the workout's time zone: fix the browser's so the test can compute them.
test.use({ timezoneId: 'UTC' })

let db: Database
test.beforeAll(async () => {
  db = await openDatabase()
  // Same shared-IP rate limit as the lifecycle spec: wait for a fresh window if this run would exceed it.
  const api = await request.newContext({ baseURL: APP_URL })
  const header = (await api.get('/api/auth/me')).headers()['ratelimit'] ?? ''
  await api.dispose()
  const remaining = Number(/r=(\d+)/.exec(header)?.[1] ?? Infinity)
  const reset = Number(/t=(\d+)/.exec(header)?.[1] ?? 0)
  if (remaining < 100) await new Promise((resolve) => setTimeout(resolve, (reset + 1) * 1000))
})
test.afterAll(async () => {
  await db.close()
})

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
  // From the top: a control scrolled under the sticky app header would be reported as an obscured target.
  await page.evaluate(() => window.scrollTo(0, 0))
  const results = await new AxeBuilder({ page }).withTags(WCAG).analyze()
  expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`)).toEqual([])
}

const sheet = (page: Page) => page.getByRole('dialog', { name: 'Add exercises' })
const benchSets = (page: Page) => page.getByRole('list', { name: 'Sets of Barbell Bench Press' }).getByRole('listitem')
const heaviest = (page: Page) =>
  page.getByRole('region', { name: 'Records and trends' }).getByRole('term').filter({ hasText: /^Heaviest weight$/ }).locator('xpath=..')
const clock = (date: Date) => date.toISOString().slice(11, 19)

async function train(page: Page, weight: string) {
  await page.goto('/workouts')
  await page.getByRole('button', { name: 'Start Workout: Real Bench' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Real Bench' })).toBeVisible()
  await page.getByLabel('Weight (kg)', { exact: true }).fill(weight)
  // Leave whole seconds between the start and the set, so the set's time can be corrected afterwards.
  await page.waitForTimeout(2_500)
  await page.getByRole('button', { name: 'Log without timer' }).click()
  await expect(page.getByTestId('sync-status')).toHaveAttribute('data-status', 'saved')
  await page.getByRole('button', { name: 'Workout actions' }).click()
  await page.getByRole('menuitem', { name: 'Finish workout' }).click()
  await page.getByRole('alertdialog', { name: 'Finish this workout?' }).getByRole('button', { name: 'Finish workout' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Workout complete' })).toBeVisible()
}

async function openEditor(page: Page, index: 'first' | 'last') {
  await page.goto('/workouts?tab=history')
  await page.getByRole('list', { name: 'Completed workouts' }).getByRole('article')[index]().getByRole('link').click()
  await page.getByRole('button', { name: 'Edit workout' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Edit workout' })).toBeVisible()
}

async function saveEdit(page: Page) {
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Workout updated. Totals, records and statistics were recalculated.')).toBeVisible()
}

async function expectHeaviest(page: Page, weight: string) {
  await page.goto('/progress?tab=overview&exercise=catalog%3Achest.barbell-bench-press')
  await expect(heaviest(page)).toContainText(weight)
}

test.setTimeout(180_000)

test('correct finished workouts: records move to the next best, times change the time split, start and finish stay', async ({ page }, info) => {
  const outside = await localOnly(page)
  const email = `edit-${info.project.name}-${Date.now()}@example.com`

  await test.step('register and create a routine', async () => {
    await page.goto('/register')
    await page.getByLabel('Name').fill('Real Editor')
    await page.getByLabel('Email').fill(email)
    await page.getByLabel('Password').fill(PASSWORD)
    await page.getByRole('button', { name: 'Next' }).click()
    await page.getByText('Male', { exact: true }).click()
    await page.getByLabel('Birth year').fill('1990')
    await page.getByLabel('Height').fill('180')
    await page.getByLabel('Weight').fill('80')
    await page.getByRole('button', { name: 'Next' }).click()
    await page.getByText('Muscle Gain', { exact: true }).click()
    await page.getByRole('group', { name: 'Training days per week' }).getByText('3', { exact: true }).click()
    await page.getByRole('button', { name: 'Next' }).click()
    await page.getByRole('button', { name: 'Create account' }).click()
    await expect(page).not.toHaveURL(/\/register/)

    await page.goto('/workouts')
    await page.getByRole('button', { name: 'Create Workout' }).first().click()
    await page.getByLabel('Routine name').fill('Real Bench')
    await page.getByRole('button', { name: 'Add exercises' }).click()
    await sheet(page).getByRole('button', { name: /^Chest\s*10 exercises/ }).click()
    await sheet(page).getByRole('checkbox', { name: /Barbell Bench Press/ }).check()
    await sheet(page).getByRole('button', { name: 'Add (1)' }).click()
    const bench = page.getByRole('article', { name: /Barbell Bench Press$/ })
    await bench.getByLabel('Weight (kg)').first().fill('40')
    await bench.getByLabel('Reps', { exact: true }).first().fill('8')
    await page.getByRole('button', { name: 'Save routine' }).click()
    await expect(page.getByText('Saved “Real Bench”.')).toBeVisible()
  })
  const userId = await db.userId(email)

  await test.step('two workouts: 40 kg, then a 60 kg record', async () => {
    await train(page, '40')
    await train(page, '60')
    await expectHeaviest(page, '60 kg')
  })
  const [first, second] = await db.completedSessions(userId)
  expect(first && second).toBeTruthy()

  await test.step('correct the record set to 45 kg and add a 50 kg set: the record follows', async () => {
    await openEditor(page, 'first') // newest first
    await benchSets(page).nth(0).getByLabel('Weight (kg)', { exact: true }).fill('45')
    await page.getByRole('button', { name: 'Add set to Barbell Bench Press' }).click()
    await expect(benchSets(page)).toHaveCount(2)
    await benchSets(page).nth(1).getByLabel('Weight (kg)', { exact: true }).fill('50')
    await axe(page)
    await saveEdit(page)
    const rows = page.getByRole('article', { name: 'Barbell Bench Press' }).getByRole('row')
    await expect(rows.nth(1)).toContainText('45 kg × 8')
    await expect(rows.nth(2)).toContainText('50 kg × 8')

    const edited = (await db.completedSessions(userId))[1]!
    expect(edited.summary).toMatchObject({ completedSets: 2, volumeKg: 45 * 8 + 50 * 8, totalReps: 16 })
    expect(edited.exercises[0]!.sets.map((set) => set.corrected)).toEqual([true, true])
    expect([edited.startedAt, edited.finishedAt, edited.revision]).toEqual([second!.startedAt, second!.finishedAt, second!.revision + 1])
    expect(String(edited.routineId)).toBe(String(second!.routineId))
    await expectHeaviest(page, '50 kg')
  })

  await test.step('remove the 50 kg set: the record falls back to the next best, 45 kg', async () => {
    await openEditor(page, 'first')
    await benchSets(page).nth(1).getByRole('button', { name: 'Remove set 2' }).click()
    await page.getByRole('alertdialog', { name: 'Remove set 2?' }).getByRole('button', { name: 'Remove' }).click()
    await saveEdit(page)
    expect((await db.completedSessions(userId))[1]!.summary).toMatchObject({ completedSets: 1, volumeKg: 360 })
    await expectHeaviest(page, '45 kg')
  })

  await test.step('time the untimed set of the first workout: the time split moves from unattributed to active', async () => {
    const before = (await db.completedSessions(userId))[0]!
    expect(before.summary.activeSetMs).toBe(0)
    const set = before.exercises[0]!.sets[0]!
    const start = new Date(Math.ceil(before.startedAt.getTime() / 1000) * 1000)
    expect(start.getTime()).toBeLessThan(set.endedAt!.getTime())

    await openEditor(page, 'last')
    await benchSets(page).nth(0).getByRole('button', { name: 'Correct time of set 1' }).click()
    const dialog = page.getByRole('dialog', { name: 'Correct the time of set 1 of Barbell Bench Press' })
    await expect(dialog.getByLabel('Started')).toHaveValue('')
    await dialog.getByLabel('Started').fill(clock(start))
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(benchSets(page).nth(0)).toContainText(`${clock(start)}–${clock(set.endedAt!)}`)
    await saveEdit(page)
    await expect(page.getByRole('article', { name: 'Barbell Bench Press' }).getByRole('row').nth(1)).not.toContainText('Untimed')

    const after = (await db.completedSessions(userId))[0]!
    const timed = after.exercises[0]!.sets[0]!
    expect([timed.startedAt?.getTime(), timed.endedAt?.getTime(), timed.corrected]).toEqual([start.getTime(), set.endedAt!.getTime(), true])
    expect(after.summary.activeSetMs).toBe(set.endedAt!.getTime() - start.getTime())
    expect(after.summary.untimedSets).toBe(0)
    const { durationMs, activeSetMs, restMs, transitionMs, unattributedMs } = after.summary as Record<string, number>
    expect(activeSetMs! + restMs! + transitionMs! + unattributedMs!).toBe(durationMs)
    expect(durationMs).toBe(before.summary.durationMs)
    expect([after.startedAt, after.finishedAt]).toEqual([before.startedAt, before.finishedAt])
  })

  await test.step('history and weekly analytics still count two workouts; the record stays 45 kg', async () => {
    await page.goto('/workouts?tab=history')
    await expect(page.getByRole('list', { name: 'Completed workouts' }).getByRole('article')).toHaveCount(2)
    await page.goto('/progress?tab=overview&exercise=catalog%3Achest.barbell-bench-press')
    await expect(page.getByRole('region', { name: 'Weekly summary' })).toContainText(/Workouts\s*2/)
    await expect(heaviest(page)).toContainText('45 kg')
    await axe(page)
  })

  await test.step('clean up: delete the test account and every record of it', async () => {
    await page.goto('/profile')
    await page.getByRole('button', { name: 'Delete account' }).click()
    const dialog = page.getByRole('alertdialog', { name: 'Delete your account?' })
    await dialog.getByLabel('Password').fill(PASSWORD)
    await dialog.getByRole('button', { name: 'Delete my account' }).click()
    await expect(page).toHaveURL(/\/login/)
    for (const collection of ['users', 'workoutroutines', 'workoutsessions'] as const) {
      expect(await db.count(collection, userId), collection).toBe(0)
    }
  })

  expect(outside).toEqual([])
})
