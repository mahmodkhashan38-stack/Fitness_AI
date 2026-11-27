import { fileURLToPath, URL } from 'node:url'
import { defineConfig, mergeConfig } from 'vitest/config'
import viteConfig from './vite.config.ts'

export default defineConfig((env) =>
  mergeConfig(
    viteConfig(env),
    defineConfig({
      test: {
        environment: 'jsdom',
        include: ['src/**/*.test.{ts,tsx}', 'pwa.config.test.ts', 'deploy/**/*.test.ts', 'worker/**/*.test.ts'],
        setupFiles: ['src/test/setup.ts'],
        restoreMocks: true,
        // vite-plugin-pwa's virtual module id can't be loaded by Vitest on Windows; see the double.
        alias: { 'virtual:pwa-register': fileURLToPath(new URL('./src/test/pwa-register.ts', import.meta.url)) },
      },
    }),
  ),
)
