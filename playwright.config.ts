import { defineConfig } from '@playwright/test'

/**
 * Clicks through the real app against a local Supabase, so `supabase start` comes first. docs/SUPABASE_SETUP.md says how.
 * It can only reach a Supabase on this computer, never the live project.
 */
const api = process.env.API_URL ?? 'http://127.0.0.1:54321'
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(api)) throw new Error('The browser tests only run against a local Supabase.')

export default defineConfig({
  testDir: 'tests/browser',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: process.env.CI ? 2 : undefined,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: 'http://127.0.0.1:5188',
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'npx vite --host 127.0.0.1 --port 5188 --strictPort',
    url: 'http://127.0.0.1:5188',
    env: { VITE_SUPABASE_URL: api, VITE_SUPABASE_PUBLISHABLE_KEY: process.env.PUBLISHABLE_KEY ?? '' },
  },
})
