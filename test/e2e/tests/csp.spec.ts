// The Content-Security-Policy holds on every page (DD-102 note 2026-11-25, item seven): nothing is refused except
// the one known injection -- each Ant Design table measures the scrollbar with an inline <style> (an empty one and
// one ::-webkit-scrollbar rule), which the policy refuses and the table does without (src/portal/src/antd-root.tsx).
// The assertion is exact: those two per table, nothing else. A new refusal means a component started injecting
// styles or scripts, and must be looked at, not allowed.
import { expect, test } from '@playwright/test'
import { catalogueOf, signIn, watchCsp } from './lib'

const PAGES = ['/', '/reports', '/metrics', ...catalogueOf('supervisor').map((id) => `/reports/${id}?range=last_7_days`)]

test('the response carries the policy', async ({ request }) => {
  const r = await request.get('/')
  const csp = r.headers()['content-security-policy']
  expect(csp).toContain("default-src 'none'")
  expect(csp).toContain("script-src 'self'")
  expect(csp).toContain("style-src 'self'")
  expect(csp).not.toContain('unsafe-inline')
  expect(csp).not.toContain('unsafe-eval')
  expect(r.headers()['x-content-type-options']).toBe('nosniff')
})

for (const path of PAGES) {
  test(`only the known refusals on ${path}`, async ({ page }) => {
    const violations = await watchCsp(page)
    await signIn(page, 'sup1', path)
    await expect(page.locator('.ant-skeleton')).toHaveCount(0)
    await page.waitForTimeout(500)
    const tables = await page.locator('.ant-table').count()
    const seen = await violations()
    const unknown = seen.filter((v) => !(v.directive === 'style-src-elem' && v.blocked === 'inline'))
    expect(unknown).toEqual([])
    expect(seen.length).toBe(2 * tables)
  })
}
