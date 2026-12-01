// What a role may not have is refused by the query API, not hidden by the portal (LD-05 2.2 · DD-99 · DD-102 item
// nine). A call taker changes the address, or calls the API directly with their own token: the service refuses or
// limits, and says so with its own error code. The token is the one the portal itself sends.
import { expect, test, type APIRequestContext } from '@playwright/test'
import { bearerOf, goInApp, signIn, tableRows } from './lib'

const day = (n: number) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10)
const RANGE = { from: day(8), to: day(1) }

async function asUser(request: APIRequestContext, token: string) {
  const headers = { Authorization: token }
  return {
    query: (body: Record<string, unknown>) => request.post('/v1/query', { headers, data: { range: RANGE, ...body } }),
    get: (path: string) => request.get(path, { headers }),
  }
}

test('a call taker: other reports, other agents and other tables are refused by the service', async ({ page, request }) => {
  await signIn(page, 'ct101', '/reports')
  const token = await bearerOf(page, () => goInApp(page, '/metrics'))
  const api = await asUser(request, token)

  // The address bar: a report not in their catalogue -- the service answers 403, the page says "not available"
  await goInApp(page, '/reports/R-21')
  await expect(page.getByText('This report is not available')).toBeVisible()
  expect((await (await api.get('/v1/reports/R-21')).json()).error).toBe('report_not_permitted')
  // ... the same answer as for a report that does not exist: nothing to learn from the refusal
  const none = await api.get('/v1/reports/R-99')
  expect([none.status(), (await none.json()).error]).toEqual([403, 'report_not_permitted'])

  // Another agent's rows, asked for in the address: the portal sends no such filter, and the service would not obey it
  await goInApp(page, `/reports/R-04?from=${RANGE.from}&to=${RANGE.to}&filter.agent=102`)
  await expect(page.locator('.report-views .ant-table tbody tr.ant-table-row').first()).toBeVisible()
  expect((await tableRows(page)).every((row) => row[0].trim() === '101')).toBe(true)
  const other = await api.query({ metrics: ['M-C09'], dimensions: ['agent'], filters: { agent: ['102'] } })
  expect(other.status()).toBe(200)
  const body = await other.json()
  expect(body.rows.filter((r: { agent: string }) => r.agent !== '101')).toEqual([])
  expect(body.meta.row_scope).toBe('self:101')

  // A centre-level metric, an unknown one, an unimplemented one: one answer, no table names (Gavin 2026-12-01)
  for (const code of ['M-C01', 'M-Z99', 'M-C08']) {
    const r = await api.query({ metrics: [code], dimensions: ['date'] })
    const b = await r.json()
    expect([r.status(), b.error]).toEqual([403, 'metric_not_permitted'])
    expect(JSON.stringify(b)).not.toContain('mart.')
  }

  // A sensitive attribute of their own table: refused by name
  const names = await api.get(`/v1/dimensions/agent/members?metric=M-C09&from=${RANGE.from}&to=${RANGE.to}&attributes=agent_name_en`)
  expect([names.status(), (await names.json()).error]).toEqual([403, 'field_not_permitted'])

  // /v1/me answers what they can see, never what they cannot
  const me = await (await api.get('/v1/me')).json()
  expect(me.role).toBe('call_taker')
  expect(me.tables.map((t: { table: string }) => t.table)).not.toContain('mart.calls__day__volume')
  expect(me.tables.every((t: Record<string, unknown>) => !('readable' in t))).toBe(true)
})

test('a dispatcher reads none of the call marts', async ({ page, request }) => {
  await signIn(page, 'disp1')
  const token = await bearerOf(page, () => goInApp(page, '/metrics'))
  const api = await asUser(request, token)
  const r = await api.query({ metrics: ['M-C09'], dimensions: ['agent'] })
  expect([r.status(), (await r.json()).error]).toEqual([403, 'metric_not_permitted'])
  expect((await (await api.get('/v1/reports')).json()).reports).toEqual([])
})

test('a call taker whose agent number matches no agent gets a refusal, not an empty page', async ({ page }) => {
  await signIn(page, 'ct_unknown', `/reports/R-04?from=${RANGE.from}&to=${RANGE.to}`)
  await expect(page.getByText('Your account is not linked to an agent number').first()).toBeVisible()
  await expect(page.locator('.report-views .ant-table tbody tr.ant-table-row')).toHaveCount(0)
})

test('without a token the API answers 401', async ({ request }) => {
  const r = await request.post('/v1/query', { data: { metrics: ['M-C01'], range: RANGE } })
  expect([r.status(), (await r.json()).error]).toEqual([401, 'unauthenticated'])
})
