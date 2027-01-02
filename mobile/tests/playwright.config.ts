import { fileURLToPath } from 'node:url'
import { defineConfig } from '@playwright/test'
import site from '../../playwright.config'

const root = fileURLToPath(new URL('../..', import.meta.url))

/** Clicks through the Android app on a connected phone or emulator, with the same local Supabase as the browser tests. */
export default defineConfig({
  ...site,
  testDir: '.',
  outputDir: `${root}test-results`,
  timeout: 240_000,
  expect: { timeout: 30_000 },
  workers: 1,
  webServer: [site.webServer ?? []].flat().map((server) => ({ ...server, cwd: root })),
})
