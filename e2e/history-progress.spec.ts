import AxeBuilder from '@axe-core/playwright'
import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test'
import { ACCOUNTS, completedWorkout, mockApi, sampleRoutine, type MockAccount } from './support/mock-api'

/**
 * History (FIT-42), exercise progress and records (FIT-43), weekly analytics (FIT-44) and the
 * sign-out guard for unsaved workouts (FIT-39–41 stabilisation), against the stateful mock API.
 * Runs on phone and desktop, light and dark (accessibility in both).
 */
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const NOW = new Date('2026-11-26T12:00:00.000Z') // a Thursday

async function axe(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG).analyze()
  expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`)).toEqual([])
}

/**
 * Offline as the app meets it: the browser reports offline AND requests fail. Playwright's offline
 * emulation alone still lets routed (mocked) requests through, so a retry could "save" while offline.
 */
async function setNetwork(page: Page, context: BrowserContext, online: boolean) {
  await context.setOffline(!online)
  if (online) await page.unroute('**/api/**', abortRequest)
  else await page.route('**/api/**', abortRequest)
}
const abortRequest = (route: Route) => route.abort('internetdisconnected')

const routine = sampleRoutine('Push Day', 3)
/** 23 workouts, every 3 days back from today, heavier over time (newest = heaviest). */
function withHistory(count = 23): MockAccount {
  const completedSessions = Array.from({ length: count }, (_, index) => completedWorkout(routine, new Date(NOW.getTime() - (index * 3 + 1) * 86_400_000 + 3_600_000).toISOString(), (count - index) * 0.5))
  return { ...ACCOUNTS.standard, routines: [routine], completedSessions }
}

test.describe('behaviour', () => {
  test.skip(({ colorScheme }) => colorScheme === 'dark', 'theme-independent behaviour')

  test('history: newest first, 20 at a time, details with every set, delete after confirmation', async ({ page }) => {
    await page.clock.install({ time: NOW })
    const api = await mockApi(page, withHistory())
    await page.goto('/workouts?tab=history')
    const cards = page.getByRole('list', { name: 'Completed workouts' }).getByRole('article')
    await expect(cards).toHaveCount(20)
    await expect(cards.first()).toContainText('Push Day')
    await expect(cards.first()).toContainText('Total reps')
    await page.getByRole('button', { name: 'Show older workouts' }).click()
    await expect(cards).toHaveCount(23)
    await expect(page.getByRole('button', { name: 'Show older workouts' })).toHaveCount(0)

    await cards.first().getByRole('link').click()
    await expect(page).toHaveURL(/\/workouts\/history\/[0-9a-f]+$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Push Day' })).toBeVisible()
    const bench = page.getByRole('article', { name: 'Barbell Bench Press' })
    await expect(bench.getByRole('row')).toHaveCount(4)
    await expect(bench.getByRole('row').nth(1)).toContainText('51.5 kg × 10')
    await expect(bench.getByRole('row').nth(2)).toContainText('1:30')

    await page.getByRole('button', { name: 'Delete' }).click()
    const dialog = page.getByRole('alertdialog', { name: 'Delete this workout?' })
    await dialog.getByRole('button', { name: 'Delete workout' }).click()
    await expect(page).toHaveURL(/\/workouts\?tab=history$/)
    await expect(page.getByText('Workout deleted from your history.')).toBeVisible()
    await expect(cards).toHaveCount(20)
    expect(api.account()!.completedSessions).toHaveLength(22)
    expect(api.writes.at(-1)!.call).toMatch(/^DELETE \/api\/users\/me\/workout-sessions\/[0-9a-f]+$/)
    expect(api.unexpected).toEqual([])
  })

  test('progress: weekly summary with this week so far, ranges in the URL, exercise records and trend', async ({ page }) => {
    await page.clock.install({ time: NOW })
    const api = await mockApi(page, withHistory())
    // FIT-56: the weekly summary, records and trends are the Overview tab.
    await page.goto('/progress?tab=overview')
    await expect(page.getByRole('heading', { name: 'This week (so far)' })).toBeVisible()
    await expect(page.getByRole('button', { name: '12 weeks' })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('region', { name: 'Weekly summary' }).getByRole('img')).toHaveCount(1)
    await page.getByRole('button', { name: '4 weeks' }).click()
    await expect(page).toHaveURL(/range=4/)
    await page.getByRole('region', { name: 'Weekly summary' }).getByText('Show data').click()
    await expect(page.getByRole('table', { name: 'Volume by week' }).getByRole('row')).toHaveCount(5)

    const exercises = page.getByRole('region', { name: 'Records and trends' })
    await exercises.getByLabel('Exercise', { exact: true }).selectOption({ label: 'Barbell Bench Press' })
    await expect(page).toHaveURL(/exercise=catalog%3Achest\.barbell-bench-press/)
    await expect(exercises.getByRole('term').filter({ hasText: /^Heaviest weight$/ })).toBeVisible()
    await expect(exercises.getByText('51.5 kg').first()).toBeVisible()
    await expect(exercises.getByText('Recent workouts')).toBeVisible()
    // Reload keeps the selection and the range.
    await page.reload()
    await expect(exercises.getByLabel('Exercise', { exact: true })).toHaveValue('catalog:chest.barbell-bench-press')
    await expect(page.getByRole('button', { name: '4 weeks' })).toHaveAttribute('aria-pressed', 'true')
    expect(api.unexpected).toEqual([])
  })

  test('progress without workouts shows one empty state', async ({ page }) => {
    const api = await mockApi(page, { ...ACCOUNTS.standard, routines: [routine] })
    await page.goto('/progress?tab=overview')
    await expect(page.getByRole('heading', { name: 'No progress to show yet' })).toBeVisible()
    await page.getByRole('link', { name: 'Go to workouts' }).click()
    await expect(page).toHaveURL(/\/workouts$/)
    expect(api.unexpected).toEqual([])
  })

  test('signing out with unsaved workout changes asks first: stay keeps them, discard signs out', async ({ page, context }) => {
    const api = await mockApi(page, { ...ACCOUNTS.standard, routines: [routine] })
    await page.goto('/workouts')
    await page.getByRole('button', { name: 'Start Workout: Push Day' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Push Day' })).toBeVisible()
    await setNetwork(page, context, false)
    await page.getByRole('button', { name: 'Log without timer' }).click()
    await expect(page.getByTestId('sync-status')).toHaveAttribute('data-status', 'offline')

    await page.getByRole('button', { name: /^Account menu for/ }).click()
    await page.getByRole('button', { name: 'Log out' }).click()
    const dialog = page.getByRole('alertdialog', { name: 'Your workout isn’t saved yet' })
    await expect(dialog).toBeVisible()
    await axe(page)
    await dialog.getByRole('button', { name: 'Save and sign out' }).click()
    await expect(dialog.getByText(/Couldn’t save right now/)).toBeVisible()
    await dialog.getByRole('button', { name: 'Stay signed in' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByTestId('sync-status')).toHaveAttribute('data-status', 'offline')

    await setNetwork(page, context, true)
    await expect(page.getByTestId('sync-status')).toHaveAttribute('data-status', 'saved', { timeout: 10_000 })
    await setNetwork(page, context, false)
    await page.getByRole('button', { name: 'Log without timer' }).click()
    await page.getByRole('button', { name: /^Account menu for/ }).click()
    await page.getByRole('button', { name: 'Log out' }).click()
    await setNetwork(page, context, true)
    await page.getByRole('alertdialog', { name: 'Your workout isn’t saved yet' }).getByRole('button', { name: 'Discard and sign out' }).click()
    await expect(page).toHaveURL(/\/login/)
    expect(api.writes.some((write) => write.call === 'POST /api/auth/logout')).toBe(true)
    // The unsaved set was not sent; nothing of it stays on the device.
    expect(api.account()).toBeNull()
    expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.includes('workout')))).toEqual([])
  })
})

test('accessibility: history, workout details and progress', async ({ page }) => {
  await page.clock.install({ time: NOW })
  await mockApi(page, withHistory(3))
  await page.goto('/workouts?tab=history')
  await expect(page.getByRole('list', { name: 'Completed workouts' }).getByRole('article')).toHaveCount(3)
  await axe(page)
  await page.getByRole('list', { name: 'Completed workouts' }).getByRole('article').first().getByRole('link').click()
  await expect(page.getByRole('heading', { level: 1, name: 'Push Day' })).toBeVisible()
  await axe(page)
  await page.goto('/progress?tab=overview&exercise=catalog%3Achest.barbell-bench-press')
  await expect(page.getByText('Recent workouts')).toBeVisible()
  await page.getByText('Show data').first().click()
  await axe(page)
})
