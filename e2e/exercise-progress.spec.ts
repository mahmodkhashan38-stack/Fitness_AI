import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { BENCH, comparisonAnswers, PUSH_UP } from './support/comparison-fixtures'
import { ACCOUNTS, mockApi, type MockAccount } from './support/mock-api'

/**
 * Exercise progress (FIT-56, FIT-57) in a real browser: period, routine and exercise choices, the
 * comparison table (sideways scrolling with a fixed metric column) and the four charts. Behaviour in
 * the light projects; appearance (accessibility, overflow, keyboard focus) on phone and desktop,
 * light and dark. The comparison answers are fixed fixtures.
 */
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const NOW = new Date('2026-11-26T12:00:00.000Z')
const account = (): MockAccount => ({ ...ACCOUNTS.standard, exerciseComparison: comparisonAnswers })

async function axe(page: Page) {
  await page.evaluate(() => window.scrollTo(0, 0))
  const results = await new AxeBuilder({ page }).withTags(WCAG).analyze()
  expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`)).toEqual([])
}

async function expectNoHorizontalOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
}

const table = (page: Page) => page.getByRole('table', { name: /^Barbell Bench Press: the last/ })
const headers = (page: Page) => table(page).locator('thead th')
const analytics = (page: Page) => page.getByRole('region', { name: 'Performance analytics' })

async function open(page: Page, path = '/progress') {
  await page.clock.install({ time: NOW })
  const api = await mockApi(page, account())
  await page.goto(path)
  await expect(page.getByRole('heading', { name: 'Workout by workout' })).toBeVisible()
  return api
}

test.describe('behaviour', () => {
  test.skip(({ colorScheme }) => colorScheme === 'dark', 'theme-independent')

  test('periods give 2, 3 and 6 columns, latest on the right; routine and exercise choices update everything and stay in the URL', async ({ page }) => {
    const api = await open(page)
    await expect(page.getByRole('tab', { name: 'Exercise progress' })).toHaveAttribute('aria-selected', 'true')
    await expect(headers(page)).toHaveCount(4)
    for (const [label, count] of [['Last workout', 2], ['Last 6 workouts', 6], ['Last 3 workouts', 3]] as const) {
      await page.getByRole('button', { name: label }).click()
      await expect(headers(page)).toHaveCount(count + 1)
      await expect(page).toHaveURL(new RegExp(`workouts=${count}`))
      await expect(headers(page).last()).toContainText('Latest')
    }
    await expect(page.getByLabel('Summary')).toContainText('Strength change')

    await page.getByLabel('Exercise', { exact: true }).selectOption(PUSH_UP)
    await expect(page).toHaveURL(new RegExp(`exerciseKey=${encodeURIComponent(PUSH_UP).replace(/%/g, '%')}`))
    await expect(page.getByLabel('Summary')).toContainText('Not estimated for bodyweight exercises.')
    await expect(page.getByText('at bodyweight (+20%)')).toBeVisible()

    await page.reload()
    await expect(page.getByLabel('Exercise', { exact: true })).toHaveValue(PUSH_UP)
    await expect(page.getByRole('button', { name: 'Last 3 workouts' })).toHaveAttribute('aria-pressed', 'true')

    await page.getByLabel('Routine').selectOption({ label: 'Old Legs (deleted)' })
    await expect(page.getByText('This routine was deleted; its completed workouts are kept and compared here.')).toBeVisible()
    expect(api.unexpected).toEqual([])
  })

  test('six columns on a 320 px phone: the table scrolls sideways inside itself and the metric column stays put', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 720 })
    await open(page, '/progress?workouts=6')
    await expectNoHorizontalOverflow(page)
    const region = page.getByRole('region', { name: 'Comparison table (scrolls sideways)' })
    const overflow = await region.evaluate((element) => element.scrollWidth - element.clientWidth)
    expect(overflow).toBeGreaterThan(100)
    const metric = table(page).getByRole('rowheader').filter({ hasText: /^Set 1/ })
    const before = (await metric.boundingBox())!.x
    // Keyboard: the region takes focus and scrolls with the arrow keys.
    await region.focus()
    for (let n = 0; n < 12; n += 1) await page.keyboard.press('ArrowRight')
    await expect.poll(() => region.evaluate((element) => element.scrollLeft)).toBeGreaterThan(50)
    expect(Math.abs((await metric.boundingBox())!.x - before)).toBeLessThan(1)
    // The latest column can be scrolled fully into view.
    await region.evaluate((element) => element.scrollTo({ left: element.scrollWidth }))
    const last = (await headers(page).last().boundingBox())!
    expect(last.x + last.width).toBeLessThanOrEqual(321)
    // Every workout column keeps a readable width.
    for (const box of await headers(page).evaluateAll((cells) => cells.slice(1).map((cell) => cell.getBoundingClientRect().width))) expect(box).toBeGreaterThanOrEqual(100)
  })

  test('charts: area, bar with metric choice, radar and lines with show/hide; hover and keyboard readouts; data tables', async ({ page }) => {
    await open(page, '/progress?workouts=6')
    const charts = analytics(page)
    await expect(charts.getByRole('tab', { name: 'Area' })).toHaveAttribute('aria-selected', 'true')
    const latestColumn = charts.getByRole('button', { name: /^Nov 24 \(latest\): Estimated 1RM/ })
    await latestColumn.focus()
    await expect(charts.getByText('· latest')).toBeVisible()
    await latestColumn.blur()

    await charts.getByRole('tab', { name: 'Area' }).focus()
    await page.keyboard.press('ArrowRight')
    await expect(charts.getByRole('tab', { name: 'Bar' })).toHaveAttribute('aria-selected', 'true')
    await charts.getByLabel('Metric').selectOption({ label: 'Volume' })
    await expect(charts.locator('svg rect')).toHaveCount(6)
    await charts.getByText('Show data').click()
    await expect(charts.getByRole('table', { name: 'Volume by workout' }).getByRole('row')).toHaveCount(7)

    await charts.getByRole('tab', { name: 'Radar' }).click()
    await expect(charts.getByRole('img', { name: /first and latest workout/ })).toBeVisible()
    await charts.getByRole('tab', { name: 'Lines' }).click()
    await expect(charts.getByRole('img', { name: /Trends, first workout = 100/ })).toBeVisible()
    await charts.getByRole('button', { name: 'Volume', exact: true }).click()
    await expect(charts.getByRole('button', { name: 'Volume', exact: true })).toHaveAttribute('aria-pressed', 'false')
    await expect(charts.getByRole('img', { name: /Trends/ })).not.toHaveAccessibleName(/Volume/)
  })

  test('nothing trained yet: an empty state that leads to workouts', async ({ page }) => {
    await page.clock.install({ time: NOW })
    await mockApi(page, { ...ACCOUNTS.standard })
    await page.goto('/progress')
    await expect(page.getByRole('heading', { name: 'Nothing to compare yet' })).toBeVisible()
    await page.getByRole('link', { name: 'Go to workouts' }).click()
    await expect(page).toHaveURL(/\/workouts$/)
  })
})

test('appearance: accessible in every chart, no page overflow, focus never hidden, in both themes', async ({ page }) => {
  await open(page, '/progress?workouts=6')
  await expectNoHorizontalOverflow(page)
  await axe(page)
  for (const name of ['Bar', 'Radar', 'Lines']) {
    await analytics(page).getByRole('tab', { name }).click()
    await axe(page)
  }
  await page.getByLabel('Exercise', { exact: true }).selectOption(PUSH_UP)
  await expect(page.getByText('at bodyweight (+20%)')).toBeVisible()
  await axe(page)
  await page.getByRole('tab', { name: 'Overview' }).click()
  await expect(page).toHaveURL(/tab=overview/)
  await expect(page.getByRole('heading', { name: 'No progress to show yet' })).toBeVisible()
  await page.getByRole('tab', { name: 'Exercise progress' }).click()
  await expect(page.getByLabel('Exercise', { exact: true })).toHaveValue(PUSH_UP)
  void BENCH
})
