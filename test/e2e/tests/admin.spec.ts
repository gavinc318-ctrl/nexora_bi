// The administration consoles, step 11 block one (LD-06 3.1 · 2.3 · 2.4): the administrator's home is the run status;
// a source's page changes a hot-tuned value behind a confirmation that says what it will do and asks why; the change
// is in the source's history; other roles are refused by the service, not by the portal.
//
// Safe on the development machine: the stop dialog is opened and cancelled, never confirmed (a stop during a
// re-sweep leaves a day to re-run by hand); the lookback is raised -- reading further back loses nothing -- and the
// override removed again, so the source ends as it started.
import { expect, test } from '@playwright/test'
import { bearerOf, goInApp, signIn, watchCsp } from './lib'

const SOURCE = 'icp_cdr_voice'

test('the administrator\'s home is the run status', async ({ page }) => {
  await signIn(page, 'adm1')
  await expect(page.getByRole('heading', { name: 'Run status' })).toBeVisible()
  // Alerts: either the list (or "No alerts") or the plain statement that they are unknown -- never silence
  await expect(page.locator('.alert-item, .alerts-none, .alerts-unknown').first()).toBeVisible()
  const rows = page.locator('.admin-status .ant-table-tbody tr.ant-table-row')
  await expect(rows.first()).toBeVisible()
  await expect(page.locator(`a[href="/admin/sources/${SOURCE}"]`)).toBeVisible()
})

test('a hot-tuned value: confirmation with its effect and a reason, recorded, then removed', async ({ page }) => {
  await signIn(page, 'adm1', `/admin/sources/${SOURCE}`)
  const row = page.locator('.admin-params tr.ant-table-row').filter({ hasText: 'lookback_minutes' })
  await expect(row).toBeVisible()
  if (await row.getByRole('button', { name: 'Remove' }).count()) {
    test.skip(true, 'lookback_minutes already holds a hot-tuned value here; not touching what someone else set')
  }

  await row.getByRole('button', { name: 'Change' }).click()
  const dialog = page.locator('.ant-modal')
  await expect(dialog.locator('.admin-impact')).toContainText('reads further back')
  const ok = dialog.getByRole('button', { name: 'Confirm' })
  await dialog.locator('.admin-value').fill('20')
  await expect(ok).toBeDisabled()                                   // no reason yet
  await dialog.locator('.admin-value').fill('5')
  await dialog.locator('.admin-reason').fill('end-to-end test')
  await expect(ok).toBeDisabled()                                   // below the contract value: shown, not sent
  await dialog.locator('.admin-value').fill('20')
  await ok.click()
  await expect(dialog).toBeHidden()
  await expect(row).toContainText('20')
  await expect(page.locator('.ant-card').filter({ hasText: 'Change history' }).locator('tr.ant-table-row').first())
    .toContainText('lookback_minutes: — → 20')

  await row.getByRole('button', { name: 'Remove' }).click()
  await expect(dialog.locator('.admin-impact')).toContainText("contract's value applies again")
  await dialog.locator('.admin-reason').fill('end-to-end test, restoring')
  await dialog.getByRole('button', { name: 'Confirm' }).click()
  await expect(dialog).toBeHidden()
  await expect(row.getByRole('button', { name: 'Remove' })).toHaveCount(0)
})

test('the stop dialog says what stopping does, and needs a reason', async ({ page }) => {
  await signIn(page, 'adm1', `/admin/sources/${SOURCE}`)
  await page.locator('.admin-switch').getByRole('button', { name: 'Stop' }).click()
  const dialog = page.locator('.ant-modal')
  await expect(dialog.locator('.admin-impact')).toContainText('watermark stays')
  await expect(dialog.locator('.admin-impact')).toContainText('catches up the days owed by itself')
  await expect(dialog.locator('.admin-impact')).toContainText('daily digest says how many days')
  await expect(dialog.getByRole('button', { name: 'Confirm' })).toBeDisabled()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
})

test('a stale page cannot overwrite a newer value', async ({ page }) => {
  // The page shows "no hot-tuned value"; meanwhile the value is set through the API; the page's change is refused
  await signIn(page, 'adm1', `/admin/sources/${SOURCE}`)
  const row = page.locator('.admin-params tr.ant-table-row').filter({ hasText: 'lookback_minutes' })
  await expect(row).toBeVisible()
  if (await row.getByRole('button', { name: 'Remove' }).count()) test.skip(true, 'a hot-tuned value is already set here')
  const auth = await bearerOf(page, () => page.reload())
  const set = (value: string | null, expected: string | null) => page.request.post(
    `/v1/admin/sources/${SOURCE}/params/lookback_minutes`,
    { headers: { Authorization: auth }, data: { value, expected, reason: 'end-to-end test (meanwhile)' } })
  await expect(row).toBeVisible()
  try {
    expect((await set('25', null)).status()).toBe(200)
    await row.getByRole('button', { name: 'Change' }).click()
    const dialog = page.locator('.ant-modal')
    await dialog.locator('.admin-value').fill('30')
    await dialog.locator('.admin-reason').fill('from the stale page')
    await dialog.getByRole('button', { name: 'Confirm' }).click()
    await expect(page.getByText('Someone changed this meanwhile')).toBeVisible()
    await expect(row).toContainText('25')                            // reloaded: what is really there
  } finally {
    expect((await set(null, '25')).status()).toBe(200)
  }
})

test('other roles are refused by the service', async ({ page }) => {
  await signIn(page, 'sup1', `/admin/sources/${SOURCE}`)
  await expect(page.getByText('Only administrators may use the consoles')).toBeVisible()
  const auth = await bearerOf(page, () => page.reload())
  const r = await page.request.get('/v1/admin/status', { headers: { Authorization: auth } })
  expect(r.status()).toBe(403)
  expect((await r.json()).error).toBe('admin_only')
})

test('the console pages hold the content security policy', async ({ page }) => {
  const violations = await watchCsp(page)
  await signIn(page, 'adm1')
  await expect(page.locator('.admin-status .ant-table').first()).toBeVisible()
  await goInApp(page, `/admin/sources/${SOURCE}`)
  await expect(page.locator('.admin-params')).toBeVisible()
  await page.waitForTimeout(500)
  const unknown = (await violations()).filter((v) => !(v.directive === 'style-src-elem' && v.blocked === 'inline'))
  expect(unknown).toEqual([])
})

// ---- step 11 block two: M-03 (LD-06 3.3). Read only here: release and discard are final, so this machine's
// batches are never decided by a test; the decisions themselves are tested against a throwaway database
// (src/svc/tests/test_admin_quality_db.py). Block four adds a batch made for the purpose.
test('the quarantine and the clarification queue are reached from the run status', async ({ page }) => {
  await signIn(page, 'adm1')
  await page.locator('.admin-status').getByRole('link', { name: 'Quarantine' }).click()
  await expect(page.getByRole('heading', { name: 'Quarantine' })).toBeVisible()
  await expect(page.locator('.quarantine-table')).toBeVisible()
  await page.getByText('Decided', { exact: true }).click()
  await expect(page).toHaveURL(/state=handled/)
  await expect(page.locator('.quarantine-table')).toBeVisible()
  await page.getByRole('link', { name: 'Clarification queue' }).click()
  await expect(page.getByRole('heading', { name: 'Clarification queue' })).toBeVisible()
  await expect(page.locator('.clarification-table')).toBeVisible()
})

test('a quarantined batch shows what releasing it would touch before anything can be decided', async ({ page }) => {
  // A waiting batch if there is one (its release dialog is opened and cancelled), else a decided one
  await signIn(page, 'adm1', '/admin/quarantine')
  const links = page.locator('.quarantine-table a[href^="/admin/quarantine/"]')
  await expect(page.locator('.quarantine-table')).toBeVisible()
  if (!(await links.count())) {
    await goInApp(page, '/admin/quarantine?state=handled')
    await expect(page.locator('.quarantine-table')).toBeVisible()
  }
  if (!(await links.count())) test.skip(true, 'no batch has ever been quarantined here')
  await links.first().click()
  await expect(page.locator('.batch-impact')).toContainText(/rows? go(es)? downstream/)
  await expect(page.locator('.batch-impact')).toContainText(/feeds \d+ metric|not known yet|snapshot/)
  if (await page.locator('.batch-actions').count()) {
    await page.locator('.batch-actions').getByRole('button', { name: 'Release' }).click()
    const dialog = page.locator('.ant-modal')
    await expect(dialog.locator('.admin-impact')).toContainText('The decision is final')
    await dialog.locator('.admin-reason').fill('end-to-end test: never confirmed')
    await expect(dialog.getByRole('button', { name: 'Confirm' })).toBeDisabled()   // no basis yet
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()
  }
})

test('other roles are refused the quarantine rows', async ({ page }) => {
  await signIn(page, 'sup1', '/admin/quarantine')
  await expect(page.getByText('Only administrators may use the consoles')).toBeVisible()
  const auth = await bearerOf(page, () => page.reload())
  const r = await page.request.get('/v1/admin/clarifications', { headers: { Authorization: auth } })
  expect(r.status()).toBe(403)
})
