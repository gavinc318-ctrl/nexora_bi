// Each role sees what is its own and nothing else (LD-05 2.2 · DD-102 item nine): its home page, its catalogue -- as
// reports/*.yaml give the roles, so these tests follow the definitions -- and its metric dictionary.
import { expect, test } from '@playwright/test'
import { catalogueOf, goInApp, signIn, tableRows } from './lib'

const ROLES = [
  { user: 'ct101', role: 'call_taker', home: 'My day so far', homeReports: ['R-04', 'R-26'] },
  { user: 'sup1', role: 'supervisor', home: 'Centre performance', homeReports: ['D-06'] },
  { user: 'disp1', role: 'dispatcher', home: null, homeReports: [] },
  { user: 'adm1', role: 'admin', home: 'Run status', homeReports: [] },   // step 11: the run status page
]

for (const r of ROLES) {
  test(`${r.user} (${r.role}): home page, catalogue and metric dictionary`, async ({ page }) => {
    await signIn(page, r.user)
    const expected = catalogueOf(r.role)

    // Home: a page of its own for call takers, supervisors and administrators; the catalogue for the others
    if (r.home) {
      await expect(page.getByRole('heading', { name: r.home })).toBeVisible()
      for (const id of r.homeReports) await expect(page.locator(`.report-title a[href="/reports/${id}"]`)).toBeVisible()
    } else {
      await expect(page.getByRole('heading', { name: 'Reports and dashboards' })).toBeVisible()
    }

    // Catalogue: exactly the reports the definitions give this role
    await goInApp(page, '/reports')
    await expect(page.getByRole('heading', { name: 'Reports and dashboards' })).toBeVisible()
    if (expected.length) {
      await expect(page.locator('.catalogue-link .report-id')).toHaveCount(expected.length)
      const ids = (await page.locator('.catalogue-link .report-id').allTextContents()).map((s) => s.trim()).sort()
      expect(ids).toEqual(expected)
    } else {
      await expect(page.getByText('No reports are available for your role yet.')).toBeVisible()
    }

    // Metric dictionary: only what the role may read (no greyed-out entries, Gavin 2026-12-01)
    await goInApp(page, '/metrics')
    await expect(page.getByRole('heading', { name: 'Metric dictionary' })).toBeVisible()
    if (r.role === 'dispatcher') {
      await expect(page.getByText('No metrics are available for your role yet.')).toBeVisible()
    } else {
      await expect(page.locator('.ant-table-tbody tr.ant-table-row').first()).toBeVisible()
    }
    await expect(page.getByRole('columnheader', { name: /Readable/ })).toHaveCount(0)
  })
}

test('a call taker sees only their own row; a supervisor sees every agent', async ({ browser }) => {
  const since = new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 10)
  const today = new Date().toISOString().slice(0, 10)
  const path = `/reports/R-04?range=last_7_days&from=${since}&to=${today}`

  const ct = await browser.newPage()
  await signIn(ct, 'ct101', path)
  await expect(ct.locator('.report-views .ant-table tbody tr.ant-table-row').first()).toBeVisible()
  const own = (await tableRows(ct)).map((row) => row[0])
  expect(own.length).toBeGreaterThan(0)
  expect(own.every((cell) => cell.trim() === '101')).toBe(true)          // the number only: names are not for them
  await expect(ct.getByText('Your own records only')).toBeVisible()

  const sup = await browser.newPage()
  await signIn(sup, 'sup1', path)
  await expect(sup.locator('.report-views .ant-table tbody tr.ant-table-row').first()).toBeVisible()
  const all = (await tableRows(sup)).map((row) => row[0])
  expect(new Set(all.map((c) => c.split(' · ')[0])).size).toBeGreaterThan(1)
  expect(all.some((c) => c.includes(' · '))).toBe(true)                    // supervisors see agent names
})

