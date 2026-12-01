// Signing in and staying signed in (DD-102 note 2026-11-25, item six): tokens live in memory only, so a reload goes
// back to Keycloak in a full-page redirect -- and comes straight back while the Keycloak session lasts, without the
// login form. The address (report, range, filters) survives the round trip. Signing out ends the session.
import { expect, test } from '@playwright/test'
import { countLoginForms, signIn } from './lib'

test('a reload goes through Keycloak without the login form and keeps the address', async ({ page }) => {
  const path = '/reports/R-01?range=last_7_days&version=latest'
  await signIn(page, 'sup1', path)
  await expect(page.locator('.report-views')).toBeVisible()
  const forms = countLoginForms(page)

  for (const p of [path, '/reports/R-09?range=last_30_days', '/metrics']) {
    if (p !== path) await page.goto(p)
    await expect(page.locator('.page-header')).toBeVisible()
    await page.reload()
    await expect(page.locator('.page-header')).toBeVisible()
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(p)
  }
  expect(await forms()).toBe(0)
  // no token left behind in the browser's storage
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }))
  expect(stored).not.toMatch(/access_token|refresh_token|eyJ[A-Za-z0-9_-]{20,}\./)
})

test('signing out ends the session: the next visit asks for the password', async ({ page }) => {
  await signIn(page, 'sup1')
  await page.locator('.user-button').click()
  await page.getByText('Sign out').click()
  // Keycloak ends the session and sends the browser back to the portal, which has no session to return to
  await expect(page.locator('#kc-form-login')).toBeVisible()
  await page.goto('/')
  await expect(page.locator('#kc-form-login')).toBeVisible()
})
