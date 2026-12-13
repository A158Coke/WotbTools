import { defineConfig } from '@playwright/test'
import { join, dirname } from 'node:path'

const task = process.env.WOTB_E2E_TASK
if (!task) throw new Error('Launch via npm run test:e2e so the worker belongs to the supervised Windows Job')

export default defineConfig({
  testDir: join(import.meta.dirname, 'e2e'),
  testMatch: 'replay-interaction.spec.mjs',
  outputDir: join(dirname(task), 'playwright-private'),
  workers: 1,
  retries: 0,
  forbidOnly: true,
  timeout: 360000,
  expect: { timeout: 15000 },
  reporter: 'dot',
  use: { trace: 'off', screenshot: 'off', video: 'off' },
})
