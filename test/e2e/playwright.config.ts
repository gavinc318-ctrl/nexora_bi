// End-to-end tests of the portal (DD-102 item nine): the browser, the portal, Keycloak and the query API as deployed
// on the development machine -- the same origin split, the same tokens, the same permissions. Run through run.sh,
// which puts the test users' passwords into this process's environment (infra/runbook/27-portal-e2e.md).
//
// E2E_BASE_URL: the portal (default http://127.0.0.1:8000, HAProxy's portal front end). One worker: the tests log in
// as shared test users, and a run must not depend on another run's sessions.
import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  outputDir: 'test-results',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:8000',
    viewport: { width: 1280, height: 900 },
    locale: 'en-GB',
    timezoneId: 'Asia/Riyadh',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 900 } } }],
})
