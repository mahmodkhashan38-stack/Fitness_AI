import { expect, test, type Page, type Request } from '@playwright/test'
import { ACCOUNTS, mockApi } from './support/mock-api'

/**
 * Recovery when the API can't be reached (installed iPhone app after the Render free instance went
 * to sleep, network switches, outages), in a real browser against the production build.
 * The session check is the first request the app makes; the API mock answers everything else.
 */
test.skip(({ colorScheme }) => colorScheme === 'dark', 'theme-independent behaviour')

/** The production build's VITE_API_WAKE_URL (.env.production). */
const WAKE_URL = 'https://fitness-ai-api-5te2.onrender.com/api/health'

/** What the Worker answers while Render serves its loading page instead of the API. */
const UPSTREAM_UNAVAILABLE = {
  status: 503,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Retry-After': '10', 'Cache-Control': 'no-store' },
  body: JSON.stringify({ error: { code: 'UPSTREAM_UNAVAILABLE', message: 'Fitness AI is temporarily unavailable. Please try again in a moment.' } }),
}

/** Lets the session check fail with `answer` until `server.awake` is set; records the wake requests. */
async function sleepingServer(page: Page) {
  const server = { awake: false, checks: 0, wakeRequests: [] as Request[] }
  await page.route('**/api/auth/me', async (route) => {
    server.checks += 1
    if (server.awake) return route.fallback()
    return route.fulfill(UPSTREAM_UNAVAILABLE)
  })
  await page.route(WAKE_URL, async (route) => {
    server.wakeRequests.push(route.request())
    server.awake = true
    await route.fulfill({ status: 200, body: '{"status":"ok"}', headers: { 'Content-Type': 'application/json' } })
  })
  return server
}

test('cold start: says the server is waking up, wakes the API host once, and opens the page by itself', async ({ page }) => {
  const api = await mockApi(page, ACCOUNTS.standard)
  const server = await sleepingServer(page)
  await page.goto('/profile')

  await expect(page.getByRole('heading', { level: 1, name: 'Waking up Fitness AI…' })).toBeVisible()
  await expect(page.getByText(/You haven’t been logged out/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Try again' })).toBeEnabled()
  await expect(page.getByText(/Next automatic check in \d+ seconds?\./)).toBeVisible()

  // The wake request: the public health check, sent directly, without cookies or a referrer.
  await expect.poll(() => server.wakeRequests.length).toBe(1)
  const wake = server.wakeRequests[0]!
  expect(wake.method()).toBe('GET')
  expect(await wake.headerValue('cookie')).toBeNull()
  expect(await wake.headerValue('referer')).toBeNull()

  // The next automatic check (Retry-After: 10) finds the server up: no click needed.
  await expect(page.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible({ timeout: 15_000 })
  expect(server.wakeRequests).toHaveLength(1)
  expect(api.writes).toEqual([]) // never logged out
})

test('Try again checks at once during a cold start instead of waiting for the next automatic check', async ({ page }) => {
  await mockApi(page, ACCOUNTS.standard)
  const server = await sleepingServer(page)
  await page.route(WAKE_URL, (route) => route.fulfill({ status: 200, body: '' })) // this time the wake-up takes longer
  await page.goto('/profile')
  await expect(page.getByRole('heading', { level: 1, name: 'Waking up Fitness AI…' })).toBeVisible()
  const checks = server.checks

  server.awake = true
  await page.waitForTimeout(2_100) // the minimum gap between two checks
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible({ timeout: 5_000 })
  expect(server.checks).toBe(checks + 1)
})

test('network loss and recovery: says when offline and reconnects as soon as the connection is back', async ({ page, context }) => {
  await mockApi(page, ACCOUNTS.standard)
  let reachable = false
  await page.route('**/api/auth/me', (route) => (reachable ? route.fallback() : route.abort('internetdisconnected')))
  await page.goto('/profile')
  await expect(page.getByRole('heading', { level: 1, name: 'Can’t reach Fitness AI' })).toBeVisible()

  await context.setOffline(true)
  await expect(page.getByRole('heading', { level: 1, name: 'You’re offline' })).toBeVisible()

  // Back online (e.g. Wi-Fi → mobile data): the app re-checks immediately, without a click and
  // without waiting for its back-off.
  reachable = true
  await context.setOffline(false)
  await expect(page.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible({ timeout: 3_000 })
})

test('returning to the app re-checks a failed session at once', async ({ page }) => {
  await mockApi(page, ACCOUNTS.standard)
  let reachable = false
  await page.route('**/api/auth/me', (route) => (reachable ? route.fallback() : route.abort('connectionreset')))
  await page.goto('/profile')
  await expect(page.getByRole('heading', { level: 1, name: 'Can’t reach Fitness AI' })).toBeVisible()
  // Automatic checks run at about 0, 2 and 6 seconds, then 14. At ~9.5 s the last check is over
  // 3 seconds old (foreground events re-check at most that often) and the next one is far away.
  await page.waitForTimeout(9_500)

  reachable = true
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
  await expect(page.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible({ timeout: 1_500 })
})
