import { expect, test } from '@playwright/test'
import { ACCOUNTS, mockApi } from '../support/mock-api'

/**
 * Loads the design-system page once on the development server before the dev projects run (see
 * playwright.config.ts): the server transforms every module of the page and pre-bundles its
 * dependencies on this first request. Allowed a cold-start budget; the tests themselves keep the
 * normal assertion timeouts.
 */
const COLD_START_BUDGET_MS = 120_000

test('warm up the development server', async ({ page }) => {
  test.setTimeout(COLD_START_BUDGET_MS)
  await mockApi(page, ACCOUNTS.standard)
  await page.route((url) => !url.pathname.startsWith('/api/'), (route) => route.continue())
  await page.goto('/design-system#muscle-diagrams', { timeout: COLD_START_BUDGET_MS })
  await expect(page.getByRole('heading', { level: 2, name: 'Muscle diagrams' })).toBeVisible({ timeout: COLD_START_BUDGET_MS })
  await page.getByRole('button', { name: 'Show all 80 exercises' }).click()
  await expect(page.locator('#muscle-diagrams div[data-exercise]')).toHaveCount(80, { timeout: COLD_START_BUDGET_MS })
})
