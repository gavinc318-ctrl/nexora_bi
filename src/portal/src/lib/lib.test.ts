// Unit tests of the portal's pure logic (node --test; no browser, no dependencies).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ageSeconds, checkParamInput, daysByState, dayState, effectiveFrom, humanSeconds, isSentinel, labelsToPost, saudiInput } from './admin.ts'
import type { LabelEntry } from './admin.ts'
import { chartOption } from './chart.ts'
import { labelsFromMembers, memberLabel } from './dimensions.ts'
import { displayFormat, formatDuration, formatMoment, formatValue, saudiDate } from './format.ts'
import { dateRuns, incompleteDates, summarise } from './meta.ts'
import { presetRange } from './range.ts'
import { Rounds } from './rounds.ts'
import { joinQueries } from './table.ts'
import type { ChartView, QueryMeta, QueryResult } from './types.ts'

test('numbers use Western Arabic digits in both languages', () => {
  for (const lang of ['ar', 'en'] as const) {
    assert.match(formatValue(1234567, { kind: 'integer' }, lang), /^1.234.567$/)
    assert.doesNotMatch(formatValue(0.873, { kind: 'percent' }, lang), /[٠-٩۰-۹]/)
    assert.match(formatValue(0.873, { kind: 'percent' }, lang), /87\.3/)
  }
})

test('missing values are a dash, never zero', () => {
  assert.equal(formatValue(null, { kind: 'integer' }, 'en'), '–')
  assert.equal(formatValue(undefined, { kind: 'percent' }, 'ar'), '–')
  assert.equal(formatValue(0, { kind: 'integer' }, 'en'), '0')
})

test('durations', () => {
  assert.equal(formatDuration(5), '0:05')
  assert.equal(formatDuration(125.4), '2:05')
  assert.equal(formatDuration(3725), '1:02:05')
  assert.equal(formatValue(61, { kind: 'duration' }, 'ar'), '1:01')
})

test('moments and days are Saudi time, year-month-day', () => {
  assert.equal(formatMoment('2026-11-28T22:30:00+00:00'), '2026-11-29 01:30')
  assert.equal(saudiDate(new Date('2026-11-28T21:00:00Z')), '2026-11-29')
  assert.equal(saudiDate(new Date('2026-11-28T20:59:00Z')), '2026-11-28')
})

test('ranges: latest includes today, as_closed ends yesterday', () => {
  const now = new Date('2026-11-29T09:00:00Z')
  assert.deepEqual(presetRange('today', 'latest', now), { from: '2026-11-29', to: '2026-11-30' })
  assert.deepEqual(presetRange('yesterday', 'as_closed', now), { from: '2026-11-28', to: '2026-11-29' })
  assert.deepEqual(presetRange('last_7_days', 'as_closed', now), { from: '2026-11-22', to: '2026-11-29' })
  assert.deepEqual(presetRange('last_30_days', 'latest', now), { from: '2026-10-31', to: '2026-11-30' })
})

const meta = (over: Partial<QueryMeta> = {}): QueryMeta => ({
  table: 't', data_version: 'latest', metrics: [], publication_seq: 1, data_as_of: null, days: [], unclosed_dates: [],
  in_progress_calls: null, has_unlinked: null, empty_reason: null, availability: [], row_scope: 'all', ...over,
})

test('tables join on equal dimensions without filling gaps', () => {
  const a: QueryResult = { rows: [{ date: '2026-11-02', 'M-C01': 10 }, { date: '2026-11-01', 'M-C01': 7 }], meta: meta() }
  const b: QueryResult = { rows: [{ date: '2026-11-01', 'M-C06': 21.5 }], meta: meta() }
  const t = joinQueries([a, b], ['date'], [['M-C01'], ['M-C06']])
  assert.deepEqual(t.metrics, ['M-C01', 'M-C06'])
  assert.deepEqual(t.rows, [{ date: '2026-11-01', 'M-C01': 7, 'M-C06': 21.5 }, { date: '2026-11-02', 'M-C01': 10, 'M-C06': null }])
  assert.deepEqual(joinQueries([a, b], ['date'], [['M-C01'], ['M-C06']], ['M-C06']).metrics, ['M-C06'])
})

test('meta summary: provisional days, unverified metrics, newest data time', () => {
  const s = summarise([
    { rows: [], meta: meta({ days: [{ date: '2026-11-29', status: 'published', close_version: 0, publication_seq: 3 },
                                    { date: '2026-11-28', status: 'published', close_version: 1, publication_seq: 2 }],
                             data_as_of: '2026-11-29T09:00:00+03:00', in_progress_calls: 4,
                             metrics: [{ code: 'M-C01', name: 'x', aggregation: 'count', depends_unverified: true,
                                         versions: [{ metric_version: 1, from: '2026-11-28', to: '2026-11-30' }] }] }) },
    { rows: [], meta: meta({ data_as_of: '2026-11-29T09:10:00+03:00', row_scope: 'self:101', has_unlinked: true }) },
  ])
  assert.deepEqual(s.provisionalDates, ['2026-11-29'])
  assert.deepEqual(s.unverified, ['M-C01'])
  assert.equal(s.dataAsOf, '2026-11-29T09:10:00+03:00')
  assert.equal(s.inProgressCalls, 4)
  assert.equal(s.hasUnlinked, true)
  assert.deepEqual(s.rowScopes, ['all', 'self:101'])
  assert.deepEqual(s.versions, { 'M-C01': [1] })
})

test('member labels', () => {
  const labels = labelsFromMembers([{ member: '101', agent_name_en: 'Ali', agent_name_ar: null }], ['agent_name_ar', 'agent_name_en'])
  assert.equal(memberLabel('agent', '101', labels), '101 · Ali')
  assert.equal(memberLabel('agent', 102, labels), '102')
  assert.equal(memberLabel('hour', 7, undefined), '07:00')
  assert.equal(memberLabel('queue', null, undefined), '–')
})

const base = {
  formats: { 'M-C01': { kind: 'integer' as const }, 'M-C02': { kind: 'integer' as const } },
  metricNames: { 'M-C01': 'Inbound', 'M-C02': 'Answered' },
  label: (_d: string, m: unknown) => String(m),
  provisionalDates: ['2026-11-02'],
  provisionalMark: '(P)',
  lang: 'en' as const,
  fontFamily: 'sans-serif',
}
const rows = [{ date: '2026-11-02', 'M-C01': 5, 'M-C02': null }, { date: '2026-11-01', 'M-C01': 3, 'M-C02': 2 }]

test('chart: categories in order, gaps stay null, provisional marked', () => {
  const view: ChartView = { kind: 'chart', query: 'q', chart: 'bar', x: 'date', series: ['M-C01', 'M-C02'] }
  const o = chartOption({ ...base, view, rows, dir: 'ltr' }) as any
  assert.deepEqual(o.xAxis.data, ['2026-11-01', '2026-11-02 (P)'])
  assert.equal(o.xAxis.inverse, false)
  assert.equal(o.series[1].data[1].value, null)
  assert.equal(o.series[1].data[0], 2)
  assert.equal(o.tooltip.renderMode, 'richText')
  assert.equal(o.series[0].stack, undefined)
})

test('chart: right to left mirrors the time axis and moves the value axis', () => {
  const view: ChartView = { kind: 'chart', query: 'q', chart: 'line', x: 'date' }
  const o = chartOption({ ...base, view, rows, dir: 'rtl' }) as any
  assert.equal(o.xAxis.inverse, true)
  assert.equal(o.yAxis.position, 'right')
})

test('chart: split, stack, horizontal sort', () => {
  const r = [{ agent: '101', released_by: 'A', 'M-C11': 0.4 }, { agent: '101', released_by: 'B', 'M-C11': 0.6 }]
  const split: ChartView = { kind: 'chart', query: 'q', chart: 'bar', x: 'agent', split: 'released_by', stack: 'stacked', series: ['M-C11'] }
  const o = chartOption({ ...base, formats: { 'M-C11': { kind: 'percent' } }, view: split, rows: r, dir: 'ltr' }) as any
  assert.deepEqual(o.series.map((s: any) => [s.name, s.stack, s.data]), [['A', 'total', [0.4]], ['B', 'total', [0.6]]])
  const sorted: ChartView = { kind: 'chart', query: 'q', chart: 'bar', x: 'date', horizontal: true, sort: { by: 'M-C01', order: 'desc' }, series: ['M-C01'] }
  const h = chartOption({ ...base, view: sorted, rows, dir: 'rtl' }) as any
  assert.deepEqual(h.yAxis.data, ['2026-11-02 (P)', '2026-11-01'])
  assert.equal(h.xAxis.inverse, true)
})

test('incomplete result: not built and missing versions, not unclosed days, as date runs', () => {
  const day = (date: string, status: 'not_built' | 'not_closed' | 'version_not_found') =>
    ({ date, status, close_version: null, publication_seq: null })
  const dates = incompleteDates([
    { rows: [], meta: meta({ days: [day('2026-11-03', 'not_built'), day('2026-11-01', 'not_built'),
                                    day('2026-11-02', 'not_built'), day('2026-11-06', 'not_closed')] }) },
    { rows: [], meta: meta({ days: [day('2026-11-05', 'version_not_found'), day('2026-11-01', 'not_built')] }) },
  ])
  assert.deepEqual(dates, ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-05'])
  assert.deepEqual(dateRuns(dates), [['2026-11-01', '2026-11-03'], ['2026-11-05', '2026-11-05']])
  assert.deepEqual(dateRuns(['2026-11-30', '2026-12-01']), [['2026-11-30', '2026-12-01']])   // across a month
})

test('rounds: a slow earlier round answering late is dropped', () => {
  const r = new Rounds()
  const first = r.start()
  const second = r.start()           // the conditions changed while the first was still out
  assert.equal(r.isLatest(first), false)
  assert.equal(r.isLatest(second), true)
})

test('display follows the unit; a report chooses decimals only', () => {
  assert.deepEqual(displayFormat('seconds', 'avg'), { kind: 'duration' })
  assert.deepEqual(displayFormat('ratio', 'ratio'), { kind: 'percent' })
  assert.deepEqual(displayFormat('ratio', 'avg'), { kind: 'percent' })        // occupancy: a share, averaged
  assert.deepEqual(displayFormat('count', 'count'), { kind: 'integer' })
  assert.deepEqual(displayFormat('count', 'avg', 1), { kind: 'decimal', decimals: 1 })   // agents on duty per hour
  assert.deepEqual(displayFormat('code', 'n/a'), { kind: 'code' })
  assert.deepEqual(displayFormat(null, 'ratio'), { kind: 'percent' })            // a registry before change 0019
  assert.equal(formatValue(3.25, { kind: 'decimal', decimals: 1 }, 'en'), '3.3')
  assert.equal(formatValue('A2', { kind: 'code' }, 'ar'), 'A2')
})

test('chart: a target line, kept in view', () => {
  const view: ChartView = { kind: 'chart', query: 'q', chart: 'line', x: 'date', series: ['M-C01'] }
  const o = chartOption({ ...base, view, rows, dir: 'rtl', target: { value: 9, label: 'Target 9 (provisional)' } }) as any
  assert.deepEqual(o.series[0].markLine.data, [{ yAxis: 9 }])
  assert.equal(o.series[0].markLine.label.formatter, 'Target 9 (provisional)')
  assert.equal(o.yAxis.max({ max: 5 }), 9)
  assert.equal(o.yAxis.max({ max: 12 }), 12)
  const none = chartOption({ ...base, view, rows, dir: 'ltr' }) as any
  assert.equal(none.series[0].markLine, undefined)
})

test('coded members are named by the service, in the interface language', () => {
  const ms: Record<string, string | null>[] = [{ member: 'caller', label_en: 'Caller', label_ar: 'المتصل' }, { member: 'odd' }]
  assert.equal(memberLabel('released_by', 'caller', labelsFromMembers(ms, [], 'ar')), 'المتصل')
  assert.equal(memberLabel('released_by', 'caller', labelsFromMembers(ms, [], 'en')), 'Caller')
  assert.equal(memberLabel('released_by', 'odd', labelsFromMembers(ms, [], 'en')), 'odd')
})

test('admin: a hot-tuned value as typed is checked against the shown bounds only', () => {
  const p = { min: 15, max: 1440 }
  assert.equal(checkParamInput('30', p), 'ok')
  assert.equal(checkParamInput(' 15 ', p), 'ok')
  assert.equal(checkParamInput('14', p), 'out_of_range')
  assert.equal(checkParamInput('1441', p), 'out_of_range')
  for (const bad of ['', '3.5', '-30', '30m', '١٥']) assert.equal(checkParamInput(bad, p), 'not_integer', bad)
  assert.equal(ageSeconds(null), null)
  assert.equal(ageSeconds('2026-12-01T10:00:00Z', new Date('2026-12-01T10:30:00Z')), 1800)
})

test('admin: spans of time say their units; one alert per source with its count', () => {
  const u = { d: 'd', h: 'h', min: 'min', s: 's' }
  assert.equal(humanSeconds(15273, u), '4 h 14 min')
  assert.equal(humanSeconds(1200, u), '20 min')
  assert.equal(humanSeconds(81.7, u), '1 min 22 s')
  assert.equal(humanSeconds(3024000 + 4 * 3600 + 60, u), '35 d 4 h')
  assert.equal(humanSeconds(0, u), '0 s')
  assert.equal(humanSeconds(4200, u), '1 h 10 min')
})

test('a release dialog names the worst state of each day: frozen before correctable before open', () => {
  const m = (state: 'open' | 'correctable' | 'frozen') => ({ mart_table: `mart.${state}`, state, close_version: null })
  assert.equal(dayState({ day: '2026-12-01', marts: [m('open'), m('frozen'), m('correctable')] }), 'frozen')
  assert.equal(dayState({ day: '2026-12-01', marts: [m('open'), m('correctable')] }), 'correctable')
  assert.equal(dayState({ day: '2026-12-01', marts: [m('open')] }), 'open')
  assert.equal(dayState({ day: '2026-12-01', marts: [] }), null)
  assert.deepEqual(daysByState([
    { day: '2026-12-01', marts: [m('frozen')] }, { day: '2026-12-02', marts: [m('correctable')] },
    { day: '2026-12-03', marts: [m('correctable')] }, { day: '2026-12-04', marts: [m('open')] },
  ]), { frozen: ['2026-12-01'], correctable: ['2026-12-02', '2026-12-03'], open: ['2026-12-04'] })
})

test('a translation dialog writes what changed, and what waits for reconfirmation', () => {
  const held = (text: string, state: 'confirmed' | 'pending_reconfirm') =>
    ({ text, state, source_text_at_confirm: 'x', confirmed_at: '2026-12-01T00:00:00Z', flagged_at: null })
  const entry: LabelEntry = { dimension: 'dim_agent', key: '101', site_code: 'MKK', source_text: 'Ali', status: 'missing',
                              flagged_at: null, labels: { ar: held('علي', 'confirmed'), en: null } }
  assert.deepEqual(labelsToPost(entry, { ar: 'علي', en: '' }), [])                 // nothing typed, nothing changed
  assert.deepEqual(labelsToPost(entry, { ar: ' علي ', en: 'Ali' }), ['en'])
  assert.deepEqual(labelsToPost(entry, { ar: 'علي ب', en: 'Ali' }), ['ar', 'en'])
  const pending = { ...entry, labels: { ar: held('علي', 'pending_reconfirm'), en: held('Ali', 'confirmed') } }
  assert.deepEqual(labelsToPost(pending, { ar: 'علي', en: 'Ali' }), ['ar'])       // the same text, confirmed again
})

test('a mark takes effect at the later of the time asked and the catch-up point', () => {
  assert.equal(saudiInput('2026-12-20T08:30'), '2026-12-20T08:30:00+03:00')
  const catchUp = '2026-12-20T06:00:01Z'
  assert.equal(effectiveFrom('2026-12-20T08:30:00+03:00', catchUp), catchUp)
  assert.equal(effectiveFrom('2026-12-20T09:30:00+03:00', catchUp), '2026-12-20T09:30:00+03:00')
  assert.ok(isSentinel('1970-01-01T03:00:00+03:00') && !isSentinel('1970-01-01T00:00:01Z'))
})
