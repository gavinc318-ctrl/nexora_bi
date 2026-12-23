// The administration consoles, step 11 block four: the dangerous actions confirmed for real, on the deployed path
// (browser -> HAProxy -> admin API -> database). LD-06 chapter 7: every dangerous action has a case where it is
// refused without permission and one where, with permission, its trail is complete -- who (a person, not a service
// account), when (the server's time), what (field, old and new value), why (the reason, required) and from where
// (the client: the portal).
//
// Each case leaves the development machine as it found it: a source is stopped and started again; a supervisor mark
// is put on a day after tomorrow, ended and cancelled -- it never takes effect, makes no version of the agent, and
// dbt ignores it (0023); a translation is changed and changed back. What stays is history, which is the point.
//
// M-03's release, discard and clarification statuses are final, so they are confirmed only against a throwaway
// database (src/svc/tests/test_admin_quality_db.py); here they are only refused (Gavin 2026-12-23).
import { expect, test, type Page } from '@playwright/test'
import { bearerOf, signIn, tableRows } from './lib'

const SOURCE = 'icp_cdr_voice'
const ZERO_RUN = '00000000-0000-0000-0000-000000000000'

/** A tag that makes this run's reasons findable in the history */
const tag = () => `end-to-end ${new Date().toISOString()}`

/** Saudi wall-clock time (UTC+3, no daylight saving) `days` from now, on the hour, as a datetime-local value */
function saudiLocal(days: number): string {
  const t = new Date(Date.now() + days * 86400_000 + 3 * 3600_000)
  t.setUTCMinutes(0, 0, 0)
  return t.toISOString().slice(0, 16)
}

async function adminToken(page: Page): Promise<string> {
  return bearerOf(page, () => page.reload())
}

test('every write of the consoles is refused to another role, and to no one at all', async ({ page }) => {
  await signIn(page, 'sup1', '/')
  const auth = await bearerOf(page, () => page.reload())
  const reason = 'end-to-end test: must be refused'
  const from = new Date(Date.now() + 2 * 86400_000).toISOString()
  const writes: [string, object][] = [
    [`/v1/admin/sources/${SOURCE}/enabled`, { enabled: false, expected: true, reason }],
    [`/v1/admin/sources/${SOURCE}/params/lookback_minutes`, { value: '20', expected: null, reason }],
    [`/v1/admin/quarantine/${ZERO_RUN}/1/release`, { basis: 'accepted', reason }],
    [`/v1/admin/quarantine/${ZERO_RUN}/1/discard`, { reason }],
    ['/v1/admin/clarifications/1/status', { status: 'asked', expected: 'open', reason }],
    ['/v1/admin/labels/dim_agent/101', { source_text: 'x', labels: { en: { text: 'x', expected: null } }, reason }],
    ['/v1/admin/agents/101/marks', { valid_from: from, expected_effective_from: from, reason }],
    ['/v1/admin/agents/101/marks/1/end', { reason }],
    ['/v1/admin/agents/101/marks/1/cancel', { reason }],
  ]
  for (const [path, data] of writes) {
    const r = await page.request.post(path, { headers: { Authorization: auth }, data })
    expect(r.status(), path).toBe(403)
    expect((await r.json()).error, path).toBe('admin_only')
    const none = await page.request.post(path, { data })
    expect(none.status(), `${path} without a token`).toBe(401)
  }
})

test('M-01: a source stopped and started again, each step in its history with who, why and from where', async ({ page }) => {
  await signIn(page, 'adm1', `/admin/sources/${SOURCE}`)
  const toggle = page.locator('.admin-switch')
  await expect(toggle).toBeVisible()
  if (!(await toggle.getByRole('button', { name: 'Stop' }).count())) {
    test.skip(true, `${SOURCE} is stopped here; not starting what someone else stopped`)
  }
  const auth = await adminToken(page)
  const why = tag()
  const history = page.locator('.ant-card').filter({ hasText: 'Change history' }).locator('tr.ant-table-row')
  const dialog = page.locator('.ant-modal')
  try {
    await toggle.getByRole('button', { name: 'Stop' }).click()
    await dialog.locator('.admin-reason').fill(`${why}: stop`)
    await dialog.getByRole('button', { name: 'Confirm' }).click()
    await expect(dialog).toBeHidden()
    await expect(toggle).toContainText('Stopped')
    await expect(history.first()).toContainText('enabled: true → false')
    await expect(history.first()).toContainText(`${why}: stop`)

    await toggle.getByRole('button', { name: 'Start' }).click()
    await dialog.locator('.admin-reason').fill(`${why}: start`)
    await dialog.getByRole('button', { name: 'Confirm' }).click()
    await expect(dialog).toBeHidden()
    await expect(toggle.getByRole('button', { name: 'Stop' })).toBeVisible()
    await expect(history.first()).toContainText('enabled: false → true')
  } finally {
    // Whatever failed above, the source is running again when the test ends
    const now = await (await page.request.get(`/v1/admin/sources/${SOURCE}`, { headers: { Authorization: auth } })).json()
    if (!now.enabled) {
      const r = await page.request.post(`/v1/admin/sources/${SOURCE}/enabled`, {
        headers: { Authorization: auth }, data: { enabled: true, expected: false, reason: `${why}: restoring` } })
      expect(r.status()).toBe(200)
    }
  }

  const detail = await (await page.request.get(`/v1/admin/sources/${SOURCE}`, { headers: { Authorization: auth } })).json()
  const mine = detail.changes.filter((c: { reason: string }) => c.reason.startsWith(why))
  expect(mine.map((c: { old_value: string; new_value: string }) => `${c.old_value}→${c.new_value}`).sort())
    .toEqual(['false→true', 'true→false'])
  for (const c of mine) {
    expect(c.param_name).toBe('enabled')
    expect(c.client_kind).toBe('portal')
    expect(c.changed_by).toBeTruthy()
    expect(Math.abs(Date.parse(c.changed_at) - Date.now())).toBeLessThan(10 * 60_000)   // the server's clock
  }
})

test('M-10: a supervisor mark put on a coming day, ended and cancelled -- each step recorded, no effect', async ({ page }) => {
  await signIn(page, 'adm1', '/admin/agents')
  const auth = await adminToken(page)
  const api = (path: string, data?: object) => data
    ? page.request.post(path, { headers: { Authorization: auth }, data })
    : page.request.get(path, { headers: { Authorization: auth } })

  type Agent = { agent_no: string; role_code: string; marks: unknown[]; catch_up_from: string }
  const agents: Agent[] = (await (await api('/v1/admin/agents')).json()).agents
  const agent = agents.find((a) => a.role_code !== 'supervisor' && a.marks.length === 0)
  if (!agent) test.skip(true, 'no agent here without a mark')
  const no = agent!.agent_no
  const why = tag()
  const from = saudiLocal(2)

  const row = page.locator('.agents-table tr.ant-table-row')
    .filter({ has: page.getByRole('cell', { name: no, exact: true }) })
  const dialog = page.locator('.ant-modal')
  await row.getByRole('button', { name: 'Mark as supervisor' }).click()
  await dialog.locator('.mark-from').fill(from)
  await expect(dialog.locator('.mark-effective')).toContainText('Takes effect from')
  await expect(dialog.locator('.mark-effective')).not.toContainText('Later than asked')    // a coming day: as asked
  await dialog.locator('.admin-reason').fill(`${why}: mark`)
  await dialog.getByRole('button', { name: 'Confirm' }).click()
  await expect(dialog).toBeHidden()
  await expect(row.getByRole('button', { name: 'Cancel the mark' })).toBeVisible()          // coming: cancel, not end

  type Mark = { override_id: number; valid_from: string; valid_to: string | null; cancelled_at: string | null;
                cancelled_by: string | null; changed_by: string; reason: string }
  type Detail = { marks: Mark[]; history: { field_name: string; old_value: string | null; new_value: string | null;
                  changed_by: string; reason: string | null; client_kind: string | null; changed_at: string }[];
                  versions: { valid_from: string; role_code: string }[] }
  const before: Detail = await (await api(`/v1/admin/agents/${no}`)).json()
  const mark = before.marks.find((m) => m.reason === `${why}: mark`)!
  expect(mark).toBeTruthy()
  expect(Date.parse(mark.valid_from)).toBe(Date.parse(`${from}:00+03:00`))
  try {
    // Ending a coming mark: the page offers only cancel for it, so the end is sent as the page would send it
    const end = new Date(Date.parse(mark.valid_from) + 3600_000).toISOString()
    const ended = await api(`/v1/admin/agents/${no}/marks/${mark.override_id}/end`, { valid_to: end, reason: `${why}: end` })
    expect(ended.status()).toBe(200)

    await page.reload()
    await row.getByRole('button', { name: 'Cancel the mark' }).click()
    await expect(dialog.locator('.mark-dialog')).toContainText('→')
    await expect(dialog.getByRole('button', { name: 'Confirm' })).toBeDisabled()            // no reason yet
    await dialog.locator('.admin-reason').fill(`${why}: cancel`)
    await dialog.getByRole('button', { name: 'Confirm' }).click()
    await expect(dialog).toBeHidden()
    await expect(row.getByRole('button', { name: 'Mark as supervisor' })).toBeVisible()
  } finally {
    // Whatever failed above, the mark does not stay to take effect the day after tomorrow
    const now: Detail = await (await api(`/v1/admin/agents/${no}`)).json()
    const left = now.marks.find((m) => m.override_id === mark.override_id)
    if (left && !left.cancelled_at) {
      expect((await api(`/v1/admin/agents/${no}/marks/${mark.override_id}/cancel`, { reason: `${why}: restoring` })).status()).toBe(200)
    }
  }

  const after: Detail = await (await api(`/v1/admin/agents/${no}`)).json()
  const done = after.marks.find((m) => m.override_id === mark.override_id)!
  expect(done.cancelled_at).not.toBeNull()
  expect(done.cancelled_by).toBeTruthy()
  expect(done.valid_to).not.toBeNull()
  expect(after.versions).toEqual(before.versions)                                          // no version was cut

  const mine = after.history.filter((h) => h.reason?.startsWith(why))
  const fields = mine.map((h) => `${h.field_name}:${h.reason!.slice(why.length + 2)}`)
  expect(fields).toEqual(expect.arrayContaining(['valid_from:mark', 'valid_to:end', 'cancelled_at:cancel']))
  for (const h of mine) {
    expect(h.client_kind).toBe('portal')
    expect(h.changed_by).toBeTruthy()
    expect(h.new_value).toBeTruthy()
  }
  expect(mine.find((h) => h.reason === `${why}: end`)!.old_value).toBe('infinity')
})

test('M-10: a translation confirmed reaches the supervisor\'s report, and is changed back', async ({ browser }) => {
  const since = new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 10)
  const today = new Date().toISOString().slice(0, 10)
  const report = `/reports/R-04?range=last_7_days&from=${since}&to=${today}`
  const sup = await browser.newPage()
  await signIn(sup, 'sup1', report)
  const cells = sup.locator('.report-views .ant-table').first().locator('tbody tr.ant-table-row td:first-child')
  await expect(cells.first()).toBeVisible()
  const shown = [...new Set((await tableRows(sup)).map((r) => r[0].split(' · ')[0].trim()))]
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))

  const adm = await browser.newPage()
  await signIn(adm, 'adm1', '/admin/labels')
  const auth = await adminToken(adm)
  const api = (path: string, data?: object) => data
    ? adm.request.post(path, { headers: { Authorization: auth }, data })
    : adm.request.get(path, { headers: { Authorization: auth } })

  // An agent in the report whose English name is unconfirmed or confirmed -- not one waiting for reconfirmation,
  // which changing back would quietly reconfirm
  type Held = { text: string; state: string } | null
  type Detail = { key: string; source_text: string | null; status: string; labels: { ar: Held; en: Held };
                  history: { field_name: string; old_value: string | null; new_value: string | null;
                             changed_by: string; reason: string | null; client_kind: string | null }[] }
  let target: Detail | null = null
  for (const no of shown) {
    const r = await api(`/v1/admin/labels/dim_agent/${encodeURIComponent(no)}`)
    if (r.status() !== 200) continue
    const d: Detail = await r.json()
    if (d.source_text && d.labels.en?.state !== 'pending_reconfirm') { target = d; break }
  }
  if (!target) test.skip(true, 'no agent in the report with an English name to translate')
  const no = target!.key
  const original = target!.labels.en?.text ?? target!.source_text!
  const changed = `${original} (e2e)`
  const why = tag()

  await adm.goto(`/admin/labels?view=${target!.status === 'confirmed' ? 'confirmed' : 'todo'}`)
  const row = adm.locator('.labels-table tr.ant-table-row')
    .filter({ has: adm.getByRole('cell', { name: no, exact: true }) })
  await row.getByRole('button', { name: /^(Translate|Reconfirm)$/ }).click()
  const dialog = adm.locator('.ant-modal')
  await dialog.locator('.label-en input').fill(changed)
  await dialog.locator('.admin-reason').fill(`${why}: change`)
  try {
    await dialog.getByRole('button', { name: 'Confirm' }).click()
    await expect(dialog).toBeHidden()

    // Applied at presentation (DD-104 note): the next load of the report shows it, no mart rebuilt
    await sup.reload()
    await expect(cells.filter({ hasText: `${no} · ${changed}` })).toHaveCount(1)
  } finally {
    const now: Detail = await (await api(`/v1/admin/labels/dim_agent/${encodeURIComponent(no)}`)).json()
    if (now.labels.en?.text === changed) {
      const r = await api(`/v1/admin/labels/dim_agent/${encodeURIComponent(no)}`, {
        source_text: now.source_text, reason: `${why}: changing back`,
        labels: { en: { text: original, expected: { text: changed, state: now.labels.en.state } } } })
      expect(r.status()).toBe(200)
    }
  }
  await sup.reload()
  await expect(cells.filter({ hasText: `${no} · ${original}` })).toHaveCount(1)

  const after: Detail = await (await api(`/v1/admin/labels/dim_agent/${encodeURIComponent(no)}`)).json()
  expect(after.labels.ar).toEqual(target!.labels.ar)                                       // one language sent, one written
  const mine = after.history.filter((h) => h.reason?.startsWith(why))
  expect(mine.map((h) => h.new_value)).toEqual(expect.arrayContaining([changed, original]))
  const change = mine.find((h) => h.new_value === changed)!
  expect(change.old_value).toBe(target!.labels.en?.text ?? null)
  expect(change.client_kind).toBe('portal')
  expect(change.changed_by).toBeTruthy()
  expect(mine.every((h) => h.field_name !== '' && h.client_kind === 'portal')).toBe(true)
})
