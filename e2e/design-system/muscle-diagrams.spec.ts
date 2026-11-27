import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { ACCOUNTS, mockApi } from '../support/mock-api'

/**
 * FIT-32 muscle diagrams on the development design-system page (dev server; see
 * playwright.config.ts). Runs in light and dark themes, at phone, tablet and desktop widths.
 */

const section = (page: Page) => page.locator('#muscle-diagrams')

/** Opens the section and records every request that leaves the local server. */
async function open(page: Page, width?: number) {
  const external: string[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (!['localhost', '127.0.0.1'].includes(url.hostname) && !url.protocol.startsWith('data') && !url.protocol.startsWith('blob')) external.push(request.url())
  })
  const api = await mockApi(page, ACCOUNTS.standard)
  // The dev server serves source modules one by one (e.g. /src/services/api/client.ts): let every
  // request outside /api/ through (later routes take precedence over the API mock).
  await page.route((url) => !url.pathname.startsWith('/api/'), (route) => route.continue())
  if (width) await page.setViewportSize({ width, height: 900 })
  await page.goto('/design-system#muscle-diagrams')
  await expect(page.getByRole('heading', { level: 2, name: 'Muscle diagrams' })).toBeVisible()
  return { external, api }
}

test('renders the legend, 8 group cards, the examples and all 80 exercises without network requests', async ({ page }) => {
  const { external, api } = await open(page)
  const root = section(page)
  await expect(root.getByRole('list', { name: 'Diagram key' }).getByRole('listitem')).toHaveCount(4)
  await expect(root.locator('button[data-group]')).toHaveCount(8)
  await expect(root.locator('article[data-exercise]')).toHaveCount(4)
  // The full list is drawn on request.
  await expect(root.locator('div[data-exercise]')).toHaveCount(0)
  const showAll = root.getByRole('button', { name: 'Show all 80 exercises' })
  await expect(showAll).toHaveAttribute('aria-expanded', 'false')
  await showAll.click()
  await expect(root.getByRole('button', { name: 'Hide all 80 exercises' })).toHaveAttribute('aria-expanded', 'true')
  await expect(root.locator('div[data-exercise]')).toHaveCount(80)
  await expect(root.getByText('One side at a time').first()).toBeVisible()
  await expect(
    root.locator('article[data-exercise="back.one-arm-dumbbell-row"]').getByRole('img', { name: 'One-Arm Dumbbell Row. Primary: Lats and Upper back. Secondary: Rear delts and Biceps.' }),
  ).toBeVisible()
  expect(await root.locator('img, image, use, foreignObject').count()).toBe(0)
  await page.waitForLoadState('networkidle')
  expect(external).toEqual([])
  expect(api.unexpected).toEqual([])
})

test('uses no id twice anywhere on the page', async ({ page }) => {
  await open(page)
  await section(page).getByRole('button', { name: 'Show all 80 exercises' }).click()
  await expect(section(page).locator('div[data-exercise]')).toHaveCount(80)
  const duplicates = await page.evaluate(() => {
    const seen = new Map<string, number>()
    for (const element of document.querySelectorAll('[id]')) seen.set(element.id, (seen.get(element.id) ?? 0) + 1)
    return [...seen].filter(([, count]) => count > 1).map(([id]) => id)
  })
  expect(duplicates).toEqual([])
  // Every pattern reference resolves inside its own diagram.
  const broken = await section(page).evaluate((root) =>
    [...root.querySelectorAll('[fill^="url("]')].filter((element) => !element.closest('svg')?.querySelector(`[id="${element.getAttribute('fill')!.slice(5, -1)}"]`)).length,
  )
  expect(broken).toBe(0)
})

test('has no axe violations (WCAG 2.2 A and AA)', async ({ page }) => {
  await open(page)
  await section(page).getByRole('button', { name: 'Show all 80 exercises' }).click()
  await expect(section(page).locator('div[data-exercise]')).toHaveCount(80)
  const results = await new AxeBuilder({ page })
    .include('#muscle-diagrams')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.length}`)).toEqual([])
  expect(results.passes.length).toBeGreaterThan(5)
})

test('muscle selection: one tab stop, arrow keys, Enter and Space, visible focus', async ({ page }) => {
  await open(page)
  const listbox = section(page).getByRole('listbox', { name: 'Muscle' })
  const status = section(page).getByTestId('muscle-selection-status')
  await expect(status).toHaveText(/^Lats selected/)

  // Tab from the last group card's neighbourhood reaches the listbox once, then leaves it.
  await listbox.focus()
  await expect(listbox).toBeFocused()
  const outline = await listbox.evaluate((element) => getComputedStyle(element).outlineStyle)
  expect(outline).not.toBe('none')
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await expect(status).toHaveText(/^Chest selected: \d+ exercises/)
  await expect(section(page).getByRole('option', { name: 'Chest', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(section(page).locator('[data-muscle-selector] svg[data-view="front"] g[data-selected="chest"]')).toHaveCount(1)
  await expect(section(page).locator('[data-muscle-selector] svg[data-view="front"] path[data-active="chest"]')).toHaveCount(1)
  await page.keyboard.press(' ')
  await expect(status).toHaveText('No muscle selected.')
  await page.keyboard.press('Tab')
  await expect(listbox).not.toBeFocused()

  // Pointer: clicking a muscle on the back view selects it.
  // The path holds both glutes; click inside the left one (its box's centre is between them).
  const glutes = section(page).locator('[data-muscle-selector] svg[data-view="back"] path[data-muscle="glutes"]')
  const box = (await glutes.boundingBox())!
  await glutes.click({ position: { x: box.width * 0.2, y: box.height * 0.5 } })
  await expect(status).toHaveText(/^Glutes selected/)
})

test('group cards are toggle buttons with visible focus', async ({ page }) => {
  await open(page)
  const legs = section(page).getByRole('button', { name: /^Legs/ })
  await legs.focus()
  expect(await legs.evaluate((element) => getComputedStyle(element).outlineStyle)).not.toBe('none')
  await expect(legs).toHaveAttribute('aria-pressed', 'false')
  await page.keyboard.press('Enter')
  await expect(legs).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Space')
  await expect(legs).toHaveAttribute('aria-pressed', 'false')
})

test('fits every phone, tablet and desktop width, with recognisable card thumbnails', async ({ page }, testInfo) => {
  const widths = (testInfo.project.metadata as { widths: readonly number[] }).widths
  for (const width of widths) {
    await open(page, width)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow, `${width}px`).toBeLessThanOrEqual(0)
    // Each card's front thumbnail is drawn at least 48 px tall.
    const heights = await section(page)
      .locator('button[data-group] svg[data-view="front"]')
      .evaluateAll((svgs) => svgs.map((svg) => svg.getBoundingClientRect().height))
    expect(heights).toHaveLength(8)
    for (const height of heights) expect(height, `${width}px`).toBeGreaterThanOrEqual(48)
  }
})

test('screenshots for review', async ({ page }, testInfo) => {
  const widths = (testInfo.project.metadata as { widths: readonly number[] }).widths
  await open(page, widths[widths.length - 1])
  await section(page).scrollIntoViewIfNeeded()
  await section(page).screenshot({ path: testInfo.outputPath('muscle-diagrams.png') })
})
