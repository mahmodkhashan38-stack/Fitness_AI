/**
 * Test double for `virtual:pwa-register` (aliased in vitest.config.ts).
 *
 * vite-plugin-pwa serves its virtual modules under the id `/@vite-plugin-pwa/virtual:pwa-register`.
 * On Windows, Vitest's module runner turns that root-relative id into the file URL
 * `file:///@vite-plugin-pwa/virtual:pwa-register`, which has no drive letter and cannot be loaded,
 * so any test that renders the app shell failed there. In development and tests the real module's
 * `registerSW` does nothing (the service worker is registered in production builds only), and this
 * double does the same on every platform. Tests that check registration mock it with `vi.mock`.
 */
type RegisterSW = (typeof import('virtual:pwa-register'))['registerSW']

export const registerSW: RegisterSW = () => () => Promise.resolve()
