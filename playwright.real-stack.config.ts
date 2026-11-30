import { defineConfig, devices } from '@playwright/test'
import { APP_URL } from './e2e-real-stack/stack'

/**
 * Real-stack browser tests (FIT-45): the real frontend, Worker, API and an isolated database, started
 * by e2e-real-stack/global-setup.ts. No API mocks. Serial (one stack, shared rate limits), no retries.
 *
 * Needs a MongoDB binary: mongodb-memory-server downloads one on first use, or set MONGOMS_SYSTEM_BINARY.
 * Run: `npm run test:real-stack`.
 */
const mobile = { ...devices['Pixel 7'], isMobile: true, hasTouch: true }
const desktop = { ...devices['Desktop Chrome'], isMobile: false, hasTouch: false }

export default defineConfig({
  testDir: './e2e-real-stack',
  globalSetup: './e2e-real-stack/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  timeout: 120_000,
  reporter: process.env.CI ? 'list' : [['list']],
  use: {
    baseURL: APP_URL,
    // Same as the mocked suite: tests drive the network themselves (offline), not the service worker.
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'real-mobile-light', use: { ...mobile, colorScheme: 'light' } },
    { name: 'real-desktop-dark', use: { ...desktop, colorScheme: 'dark' } },
  ],
})
