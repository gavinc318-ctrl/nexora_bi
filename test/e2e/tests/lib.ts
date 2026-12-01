// Shared pieces of the end-to-end tests: signing in through Keycloak's own form, what the definitions in reports/
// say each role should see, the bearer token the page uses (to call the API directly as that user), and the
// Content-Security-Policy violations a page produced.
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, type Page } from '@playwright/test'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

/** The password of a test user, from KC_TEST_<user> (run.sh reads /etc/oss911/keycloak-test-users.env) */
export function password(user: string): string {
  const value = process.env[`KC_TEST_${user}`]
  if (!value) throw new Error(`KC_TEST_${user} is not set: run the tests through test/e2e/run.sh`)
  return value
}

/** Opens path and signs in on Keycloak's login form; returns when the portal's frame is shown. */
export async function signIn(page: Page, user: string, path = '/'): Promise<void> {
  await page.goto(path)
  await page.locator('#username').fill(user)
  await page.locator('#password').fill(password(user))
  await page.locator('#kc-login').click()
  await expect(page.locator('.page-header')).toBeVisible()
}

/** Counts every load of Keycloak's login form on this page from now on */
export function countLoginForms(page: Page): () => Promise<number> {
  let n = 0
  page.on('load', async () => {
    try {
      if (await page.locator('#kc-form-login').count()) n += 1
    } catch {
      // the page navigated on; the next load is counted on its own
    }
  })
  return async () => n
}

/** The bearer token the portal sends, taken from its own next API request */
export async function bearerOf(page: Page, trigger: () => Promise<unknown>): Promise<string> {
  const req = page.waitForRequest((r) => r.url().includes('/v1/') && !!r.headers()['authorization'])
  await trigger()
  return (await req).headers()['authorization']
}

/** Reports and dashboards each role should find in its catalogue: published, and the role among their roles */
export function catalogueOf(role: string): string[] {
  const dir = join(REPO, 'reports')
  return readdirSync(dir).filter((f) => /^[RD]-\d{2}\.yaml$/.test(f)).flatMap((f) => {
    const text = readFileSync(join(dir, f), 'utf-8')
    const roles = /^roles:\s*\[([^\]]*)\]/m.exec(text)?.[1].split(',').map((s) => s.trim()) ?? []
    const published = /^published:\s*true\b/m.test(text)
    return published && roles.includes(role) ? [f.slice(0, -5)] : []
  }).sort()
}

/** Collects the page's CSP violations (installed before any script of the page runs) */
export async function watchCsp(page: Page): Promise<() => Promise<{ directive: string; blocked: string; sample: string }[]>> {
  await page.addInitScript(() => {
    const w = window as unknown as { __csp: { directive: string; blocked: string; sample: string }[] }
    w.__csp = []
    document.addEventListener('securitypolicyviolation', (e) => {
      w.__csp.push({ directive: e.effectiveDirective, blocked: e.blockedURI, sample: e.sample })
    })
  })
  return () => page.evaluate(() => (window as unknown as { __csp: { directive: string; blocked: string; sample: string }[] }).__csp)
}

/** Moves the single-page app to another address without a reload (as its own links do) */
export async function goInApp(page: Page, path: string): Promise<void> {
  await page.evaluate((p) => {
    history.pushState(null, '', p)
    dispatchEvent(new PopStateEvent('popstate'))
  }, path)
}

/** The data rows of the first table on the page, cell texts */
export async function tableRows(page: Page, index = 0): Promise<string[][]> {
  return page.locator('.report-views .ant-table').nth(index).locator('tbody tr.ant-table-row')
    .evaluateAll((rows) => rows.map((r) => [...r.querySelectorAll('td')].map((c) => c.textContent ?? '')))
}
