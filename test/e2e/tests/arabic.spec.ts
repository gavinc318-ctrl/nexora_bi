// The Arabic interface (LD-05 chapter 3 · DD-102 item nine): the whole page mirrored, Western Arabic digits, dates
// year-month-day, and the draft notice while the Arabic texts await their review (Gavin 2026-12-01). Screenshots of
// the mirrored pages are attached to the report (playwright-report) for a person to look at; the assertions check
// the structure, not pixels -- the data changes from day to day.
import { expect, test } from '@playwright/test'
import { goInApp, signIn } from './lib'

const EASTERN_DIGITS = /[٠-٩۰-۹]/

test('Arabic mirrors the page and keeps Western digits', async ({ page }, info) => {
  await signIn(page, 'sup1')
  await page.locator('.lang-switch').getByText('العربية').click()
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar')
  await expect(page.locator('.draft-arabic')).toBeVisible()

  const width = page.viewportSize()!.width
  for (const path of ['/', '/reports/R-09?range=last_7_days', '/reports/R-04?range=last_7_days', '/reports/R-05?range=last_7_days', '/metrics']) {
    await goInApp(page, path)
    await expect(page.locator('.ant-skeleton')).toHaveCount(0)
    // The brand at the right, the user menu at the left
    const brand = await page.locator('.brand').boundingBox()
    const user = await page.locator('.user-button').boundingBox()
    expect(brand!.x).toBeGreaterThan(width / 2)
    expect(user!.x).toBeLessThan(width / 2)
    // A table's first column at the right
    const heads = page.locator('.ant-table-thead th')
    if (await heads.count() > 1) {
      const first = await heads.first().boundingBox()
      const last = await heads.last().boundingBox()
      expect(first!.x).toBeGreaterThan(last!.x)
    }
    // No Eastern Arabic digit anywhere in the page's text (LD-05 3.3)
    expect(await page.locator('body').innerText()).not.toMatch(EASTERN_DIGITS)
    await info.attach(`ar ${path}`, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' })
  }

  // The language is remembered by this browser; switching back restores left to right
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
  await page.locator('.lang-switch').getByText('English').click()
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr')
  await expect(page.locator('.draft-arabic')).toHaveCount(0)
})

test('the Arabic date picker starts on Sunday and uses Western digits', async ({ page }) => {
  await signIn(page, 'sup1', '/reports/R-01')
  await page.locator('.lang-switch').getByText('العربية').click()
  await page.locator('.ant-picker-range').click()
  const days = await page.locator('.ant-picker-panel').first().locator('thead th').allTextContents()
  expect(days[0]).toBe('أحد')
  const cells = await page.locator('.ant-picker-panel').first().locator('td .ant-picker-cell-inner').allTextContents()
  expect(cells.join(' ')).not.toMatch(EASTERN_DIGITS)
  expect(cells).toContain('1')
})
