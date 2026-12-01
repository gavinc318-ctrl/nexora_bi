// The report page's rules (LD-05 chapter 4, 2026-12-01): only the latest round of queries is shown -- a slow answer
// to earlier conditions never overwrites a newer one; changed conditions clear the old figures at once; no printing
// while updating; days whose data is not ready are listed as an incomplete result, not passed off as "no data". And
// the print layout: no navigation, the source note in the footer.
import { expect, test } from '@playwright/test'
import { goInApp, signIn, tableRows } from './lib'

const day = (n: number) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10)

test('a slow answer to earlier conditions does not overwrite the newer ones', async ({ page }) => {
  const fast = { from: day(10), to: day(7) }
  const slow = { from: day(20), to: day(17) }
  const newer = { from: day(5), to: day(2) }
  // Delay the answers for the slow range only, after the service has answered them
  await page.route('**/v1/query', async (route) => {
    const body = route.request().postDataJSON() as { range: { from: string } }
    const response = await route.fetch()
    if (body.range.from === slow.from) await new Promise((r) => setTimeout(r, 4000))
    await route.fulfill({ response })
  })
  await signIn(page, 'sup1', `/reports/R-01?from=${fast.from}&to=${fast.to}`)
  await expect(page.locator('.report-views .ant-table tbody tr.ant-table-row').first()).toBeVisible()
  expect((await tableRows(page))[0][0]).toBe(fast.from)

  // New conditions: the old figures go at once, and printing waits
  await goInApp(page, `/reports/R-01?from=${slow.from}&to=${slow.to}`)
  await expect(page.locator('.report-views .ant-table tbody tr.ant-table-row')).toHaveCount(0)
  await expect(page.locator('.report-toolbar button:has(.anticon-printer)')).toBeDisabled()

  // Newer conditions while the slow answer is still out; it arrives later and must be dropped
  await goInApp(page, `/reports/R-01?from=${newer.from}&to=${newer.to}`)
  await expect(page.locator('.report-views .ant-table tbody tr.ant-table-row').first()).toBeVisible()
  await page.waitForTimeout(5000)
  const dates = (await tableRows(page)).map((r) => r[0].slice(0, 10))
  expect(dates.every((d) => d >= newer.from && d < newer.to)).toBe(true)
  await expect(page.locator('.report-toolbar button:has(.anticon-printer)')).toBeEnabled()
})

test('a refresh under the same conditions keeps the figures, marked as updating', async ({ page }) => {
  await signIn(page, 'sup1', `/reports/R-01?from=${day(5)}&to=${day(2)}`)
  await expect(page.locator('.report-views .ant-table tbody tr.ant-table-row').first()).toBeVisible()
  await page.route('**/v1/query', async (route) => {
    const response = await route.fetch()
    await new Promise((r) => setTimeout(r, 2000))
    await route.fulfill({ response })
  })
  const before = await tableRows(page)
  await page.locator('.report-toolbar button:has(.anticon-reload)').click()
  await expect(page.getByText('Updating…')).toBeVisible()
  expect(await tableRows(page)).toEqual(before)
  await page.emulateMedia({ media: 'print' })
  await expect(page.locator('.updating-print-notice')).toBeVisible()
  await expect(page.locator('.report-views')).toBeHidden()
  await page.emulateMedia({ media: 'screen' })
  await expect(page.getByText('Updating…')).toHaveCount(0)
})

test('days whose data is not ready are an incomplete result, not "no data"', async ({ page }) => {
  // Long before the first data: every day is not built
  await signIn(page, 'sup1', '/reports/R-01?from=2025-01-01&to=2025-01-08')
  await expect(page.locator('.incomplete-note').first()).toBeVisible()
  await expect(page.locator('.incomplete-note').first()).toContainText('2025-01-01 – 2025-01-07')
  await expect(page.getByText('No data for this period')).toHaveCount(0)
  await page.emulateMedia({ media: 'print' })
  await expect(page.locator('.incomplete-note').first()).toBeVisible()
})

test('the print layout: no navigation, the report and its source note', async ({ page }) => {
  await signIn(page, 'sup1', '/reports/R-26?range=last_7_days')
  await expect(page.locator('.ant-skeleton')).toHaveCount(0)
  await page.emulateMedia({ media: 'print' })
  await expect(page.locator('.page-header')).toBeHidden()
  await expect(page.locator('.report-toolbar')).toBeHidden()
  await expect(page.locator('.report-title')).toBeVisible()
  await expect(page.locator('.print-footer')).toBeVisible()
  await expect(page.locator('article.report')).toHaveClass(/print-landscape/)
})
