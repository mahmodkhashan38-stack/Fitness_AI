import { defineConfig, devices } from '@playwright/test'

/**
 * Browser tests (layout regressions that jsdom can't measure). They run against the production build
 * served by `vite preview`, with the API mocked per test (e2e/support/mock-api.ts): no backend,
 * database or network access needed.
 *
 * First run on a machine: `npx playwright install chromium`.
 */
const PORT = 4173
/**
 * The development server, for development-only pages (the design system, FIT-32). They are not in
 * the production build, so these tests can't use `vite preview`.
 */
const DEV_PORT = 5175
const DEV_ONLY = /design-system\/.*\.spec\.ts$/
const DEV_URL = `http://localhost:${DEV_PORT}`

/** Phones and small tablets in portrait (mobile emulation); tablets and desktops (desktop emulation). */
export const MOBILE_WIDTHS = [320, 360, 375, 390, 414] as const
export const DESKTOP_WIDTHS = [768, 1024, 1280, 1440] as const
/** Phone, tablet and desktop widths for the development-only pages. */
export const DEV_PAGE_WIDTHS = { mobile: [360, 390], desktop: [768, 1024, 1440] } as const

const mobile = { ...devices['Pixel 7'], isMobile: true, hasTouch: true }
const desktop = { ...devices['Desktop Chrome'], isMobile: false, hasTouch: false }

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // No retries anywhere, CI included: a test that fails once is a failure to fix, not to hide (FIT-27).
  retries: 0,
  reporter: process.env.CI ? 'list' : [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    // The app's service worker would answer requests itself and bypass the API mocks.
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'mobile-light', testIgnore: DEV_ONLY, use: { ...mobile, colorScheme: 'light' }, metadata: { widths: MOBILE_WIDTHS } },
    { name: 'mobile-dark', testIgnore: DEV_ONLY, use: { ...mobile, colorScheme: 'dark' }, metadata: { widths: MOBILE_WIDTHS } },
    { name: 'desktop-light', testIgnore: DEV_ONLY, use: { ...desktop, colorScheme: 'light' }, metadata: { widths: DESKTOP_WIDTHS } },
    { name: 'desktop-dark', testIgnore: DEV_ONLY, use: { ...desktop, colorScheme: 'dark' }, metadata: { widths: DESKTOP_WIDTHS } },
    /*
     * The dev server transforms modules and pre-bundles dependencies on first request. Cold (e.g.
     * after `npm ci`, which clears node_modules/.vite) and hit by several workers at once, the first
     * page load can take longer than a test's assertions allow. This setup project makes that
     * one-time cost a single serial step before the dev projects run.
     */
    { name: 'dev-warm-up', testMatch: /design-system\/warm-up\.setup\.ts$/, use: { ...desktop, baseURL: DEV_URL } },
    ...(['light', 'dark'] as const).flatMap((colorScheme) => [
      {
        name: `dev-mobile-${colorScheme}`,
        testMatch: DEV_ONLY,
        dependencies: ['dev-warm-up'],
        use: { ...mobile, colorScheme, baseURL: DEV_URL },
        metadata: { widths: DEV_PAGE_WIDTHS.mobile },
      },
      {
        name: `dev-desktop-${colorScheme}`,
        testMatch: DEV_ONLY,
        dependencies: ['dev-warm-up'],
        use: { ...desktop, colorScheme, baseURL: DEV_URL },
        metadata: { widths: DEV_PAGE_WIDTHS.desktop },
      },
    ]),
  ],
  webServer: [
    {
      command: `npm run build && npx vite preview --port ${PORT} --strictPort`,
      url: `http://localhost:${PORT}`,
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
    },
    {
      command: `npx vite --port ${DEV_PORT} --strictPort`,
      // Same-origin API path, answered by the test's API mock (no backend needed).
      env: { VITE_API_BASE_URL: '/api' },
      url: DEV_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
})
