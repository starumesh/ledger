import { defineConfig } from '@playwright/test'
import site from '../../playwright.config'

/** Clicks through the Android app on a connected phone or emulator, with the same local Supabase as the browser tests. */
export default defineConfig({ ...site, testDir: '.', outputDir: '../../test-results', timeout: 240_000, expect: { timeout: 30_000 }, workers: 1 })
