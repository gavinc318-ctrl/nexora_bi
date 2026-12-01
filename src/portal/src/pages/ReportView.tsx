// One report or dashboard, rendered from its definition (DD-102 item four: the portal has no page per report).
//
// The definition (GET /v1/reports/<id>) says what to query and how to lay it out; each of its queries is one
// POST /v1/query, under the same permissions as any other query -- holding a definition is not holding its data. The
// page shows what the service returned and nothing it computed itself (LD-05 5.2), and the meta fields as LD-05
// chapter 4 grades them (lib/meta.ts).
//
// State that defines what is shown -- range, data version, filters -- is in the address (search parameters), so a
// page can be bookmarked, reloaded and printed as it was.
//
// Results are kept with the conditions they answer (LD-05 chapter 4, 2026-12-01). When the conditions change, the
// old results are not shown at all -- never the old figures under the new range. A refresh under the same conditions
// keeps them on screen marked "updating"; printing is refused until it is done. Each round of queries is numbered and
// only the latest round's answers are taken (lib/rounds.ts).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Alert, Button, DatePicker, Empty, Flex, Select, Skeleton, Table, Tag, Tooltip, Typography } from 'antd'
import { InfoCircleOutlined, PrinterOutlined, ReloadOutlined } from '@ant-design/icons'
import dayjs, { type Dayjs } from 'dayjs'
import { ApiError } from '../app/api'
import { Link, navigate, useLocation } from '../app/router'
import { useSession } from '../app/session'
import { Bidi } from '../components/Bidi'
import { Chart } from '../components/Chart'
import { PanelBoundary } from '../components/PanelBoundary'
import { chartOption } from '../lib/chart'
import { labelAttributes, labelsFromMembers, memberLabel, namedByAttributes, type MemberLabels } from '../lib/dimensions'
import { displayFormat, formatMoment, formatValue } from '../lib/format'
import { dateRuns, incompleteDates, summarise } from '../lib/meta'
import { addDays, lastDay, presetRange, type DateRange } from '../lib/range'
import { Rounds } from '../lib/rounds'
import { joinQueries } from '../lib/table'
import type { ChartView, DataVersion, QueryResult, RangePreset, ReportDefinition, Row, TableView } from '../lib/types'

const PRESETS: RangePreset[] = ['today', 'yesterday', 'last_7_days', 'last_30_days']
// Agent names are sensitive (metrics/marts.yaml): asked for only when GET /v1/me lists them as visible
const SENSITIVE = /^agent_name_/

type Outcome = { result: QueryResult } | { error: ApiError | Error }

interface Props {
  reportId: string
  /** Home pages open a report on another default range (e.g. a call taker's own day) */
  rangeOverride?: RangePreset
  embedded?: boolean
}

export function ReportView({ reportId, rangeOverride, embedded }: Props) {
  const { t } = useTranslation()
  const { api, lang, me } = useSession()
  const loc = useLocation()
  const [def, setDef] = useState<ReportDefinition | null>(null)
  const [defError, setDefError] = useState<ApiError | Error | null>(null)
  const [answered, setAnswered] = useState<{ key: string; outcomes: Record<string, Outcome> } | null>(null)
  const rounds = useRef(new Rounds())
  const [labels, setLabels] = useState<Record<string, MemberLabels>>({})
  const [options, setOptions] = useState<Record<string, { value: string; label: string }[]>>({})
  const [loading, setLoading] = useState(false)
  const [tick, setTick] = useState(0)

  // ---- the definition, in the interface language
  useEffect(() => {
    let live = true
    setDef(null)
    setDefError(null)
    api.get<ReportDefinition>(`/reports/${encodeURIComponent(reportId)}`, { locale: lang })
      .then((d) => live && setDef(d))
      .catch((e: Error) => live && setDefError(e))
    return () => {
      live = false
    }
  }, [api, reportId, lang])

  // ---- what to show, from the address or the defaults
  const search = embedded ? new URLSearchParams() : loc.search
  const version: DataVersion =
    search.get('version') === 'latest' || search.get('version') === 'as_closed'
      ? (search.get('version') as DataVersion)
      : rangeOverride === 'today' ? 'latest' : (def?.defaults.data_version ?? 'as_closed')
  const asked = search.get('range')
  const preset: RangePreset = PRESETS.includes(asked as RangePreset)
    ? (asked as RangePreset) : (rangeOverride ?? def?.defaults.range ?? 'yesterday')
  const range: DateRange | null = useMemo(() => {
    if (!def) return null
    const from = search.get('from')
    const to = search.get('to')
    if (from && to && /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from < to) return { from, to }
    return presetRange(preset, version, new Date())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [def, search.toString(), preset, version, tick])
  const filters: Record<string, string[]> = useMemo(() => {
    const out: Record<string, string[]> = {}
    for (const dim of def?.filters ?? []) {
      const v = search.get(`filter.${dim}`)
      if (v) out[dim] = v.split(',').filter(Boolean)
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [def, search.toString()])

  // What the results must answer to be shown
  const conditions = JSON.stringify([reportId, range, version, filters, lang])
  const outcomes: Record<string, Outcome> = useMemo(
    () => (answered && answered.key === conditions ? answered.outcomes : {}), [answered, conditions])

  const setParams = (change: Record<string, string | null>) => {
    if (embedded) return
    const next = new URLSearchParams(loc.search)
    for (const [k, v] of Object.entries(change)) {
      if (v === null || v === '') next.delete(k)
      else next.set(k, v)
    }
    const qs = next.toString()
    navigate(`${loc.path}${qs ? `?${qs}` : ''}`, true)
  }

  // ---- the queries: all at once, each panel on its own
  const run = useCallback(async () => {
    if (!def || !range) return
    const round = rounds.current.start()
    const key = conditions
    setLoading(true)
    const entries = await Promise.all(Object.entries(def.queries).map(async ([name, q]): Promise<[string, Outcome]> => {
      const qFilters = Object.fromEntries(Object.entries(filters).filter(([, v]) => v.length))
      try {
        const result = await api.post<QueryResult>('/query', {
          metrics: q.metrics, dimensions: q.dimensions, granularity: q.granularity ?? 'day',
          range, data_version: version, filters: qFilters, locale: lang,
        })
        return [name, { result }]
      } catch (e) {
        return [name, { error: e as Error }]
      }
    }))
    if (!rounds.current.isLatest(round)) return       // a newer round has started: these answers are stale
    setAnswered({ key, outcomes: Object.fromEntries(entries) })
    setLoading(false)
  }, [api, def, range, version, filters, lang, conditions])

  useEffect(() => {
    void run()
  }, [run])

  // "today so far" pages fetch again on their interval (LD-05 5.2), showing the data time each time
  useEffect(() => {
    if (!def || def.refresh.mode !== 'interval') return
    const id = window.setInterval(() => setTick((n) => n + 1), def.refresh.seconds * 1000)
    return () => window.clearInterval(id)
  }, [def])

  // ---- member labels (agents, queues) for what the queries returned, and the filters' choices
  useEffect(() => {
    if (!def || !range) return
    let live = true
    const wanted = new Map<string, { metric: string; table: string | null }>()
    for (const [name, q] of Object.entries(def.queries)) {
      const out = outcomes[name]
      const table = out && 'result' in out ? out.result.meta.table : null
      // agents and queues by their attributes; coded dimensions come with their names (released_by)
      for (const d of q.dimensions) {
        if (!wanted.has(d) && d !== 'date' && d !== 'hour' && (labelAttributes(d, lang).length || !namedByAttributes(d))) {
          wanted.set(d, { metric: q.metrics[0], table })
        }
      }
    }
    for (const d of def.filters) {
      if (!wanted.has(d)) {
        const q = Object.values(def.queries).find((x) => x.dimensions.includes(d)) ?? Object.values(def.queries)[0]
        wanted.set(d, { metric: q.metrics[0], table: null })
      }
    }
    void Promise.all([...wanted.entries()].map(async ([dim, { metric, table }]) => {
      const visible = new Set(me.tables.find((x) => x.table === table)?.visible_sensitive_fields ?? [])
      const attrs = labelAttributes(dim, lang).filter((a) => !SENSITIVE.test(a) || visible.has(a))
      try {
        const res = await api.get<{ members: Record<string, string | null>[] }>(
          `/dimensions/${encodeURIComponent(dim)}/members`, { metric, from: range.from, to: range.to, attributes: attrs })
        return [dim, labelsFromMembers(res.members, attrs, lang), res.members.map((m) => String(m.member))] as const
      } catch {
        return [dim, new Map() as MemberLabels, [] as string[]] as const
      }
    })).then((all) => {
      if (!live) return
      setLabels(Object.fromEntries(all.map(([d, l]) => [d, l])))
      setOptions(Object.fromEntries(all.filter(([d]) => def.filters.includes(d))
        .map(([d, l, ms]) => [d, ms.map((m) => ({ value: m, label: memberLabel(d, m, l) }))])))
    })
    return () => {
      live = false
    }
  }, [api, def, range, lang, me, outcomes])

  // ---- refusal or failure of the definition itself
  if (defError) {
    const refused = defError instanceof ApiError && defError.status === 403
    return (
      <Alert
        type={refused ? 'warning' : 'error'}
        showIcon
        title={refused ? t('report.refused') : t('report.failed')}
        description={refused ? t('report.refusedDetail') : defError.message}
      />
    )
  }
  if (!def || !range) return <Skeleton active />

  const results = Object.values(outcomes).flatMap((o) => ('result' in o ? [o.result] : []))
  const meta = summarise(results)
  const label = (dim: string, m: Row[string]) => memberLabel(dim, m, labels[dim])
  const fontFamily = getComputedStyle(document.documentElement).getPropertyValue('--oss911-font-family').trim() || 'sans-serif'
  // A metric's parameters belong to its name: "Answered within X seconds (X = 20 s)" (registry params, DD-97).
  // Targets (target_*) are goals, not part of the computation: drawn as a chart's target line, not named here
  const metricName = (code: string) => {
    const m = def.metrics[code]
    if (!m) return code
    const pending = new Set(m.params_pending ?? [])
    const params = Object.entries(m.params ?? {}).filter(([k]) => !k.startsWith('target_'))
      .map(([k, v]) => t(`param.${k}`, { value: String(v), defaultValue: `${k} = ${String(v)}` })
        + (pending.has(k) ? ` ${t('meta.provisionalMark')}` : ''))
    return params.length ? `${m.name} (${params.join(lang === 'ar' ? '، ' : ', ')})` : m.name
  }
  // How each number is shown: from the metric's unit and aggregation (registry); the definition adds decimals only
  const formatOf = (code: string) =>
    displayFormat(def.metrics[code]?.unit, def.metrics[code]?.aggregation, def.formats[code]?.decimals)
  const ownOnly = meta.rowScopes.some((s) => s.startsWith('self:'))

  const header = (
    <div className="report-header">
      <Typography.Title level={embedded ? 4 : 3} className="report-title">
        {embedded ? <Link to={`/reports/${def.id}`}>{def.title}</Link> : def.title}{' '}
        <Tag className="report-id"><Bidi>{def.id}</Bidi></Tag>
        {lang === 'ar' && def.title_ar_state === 'draft' && <Tag color="gold">{t('common.draftTranslation')}</Tag>}
      </Typography.Title>
      {def.source_note && <Alert className="source-note" type="info" showIcon title={def.source_note} />}
    </div>
  )

  const toolbar = !embedded && (
    <Flex className="report-toolbar no-print" wrap gap={8} align="center">
      <Select
        aria-label={t('report.range')}
        className="w-preset"
        value={search.get('from') ? 'custom' : preset}
        onChange={(v) => setParams({ from: null, to: null, range: v === def.defaults.range ? null : v })}
        options={[...PRESETS.map((p) => ({ value: p, label: t(`range.${p}`) })), { value: 'custom', label: t('range.custom'), disabled: true }]}
      />
      <DatePicker.RangePicker
        aria-label={t('report.range')}
        allowClear={false}
        value={[dayjs(range.from), dayjs(lastDay(range))]}
        onChange={(v) => {
          const [a, b] = (v ?? []) as [Dayjs | null, Dayjs | null]
          if (a && b) setParams({ from: a.format('YYYY-MM-DD'), to: addDays(b.format('YYYY-MM-DD'), 1) })
        }}
      />
      <Select
        aria-label={t('report.version')}
        className="w-version"
        value={version}
        onChange={(v) => setParams({ version: v === def.defaults.data_version ? null : v })}
        options={[{ value: 'as_closed', label: t('version.as_closed') }, { value: 'latest', label: t('version.latest') }]}
      />
      {def.filters.map((dim) => (
        <Select
          key={dim}
          mode="multiple"
          allowClear
          className="w-filter"
          aria-label={t(`dimension.${dim}`)}
          placeholder={t(`dimension.${dim}`)}
          value={filters[dim] ?? []}
          options={options[dim] ?? []}
          optionFilterProp="label"
          maxTagCount="responsive"
          onChange={(v: string[]) => setParams({ [`filter.${dim}`]: v.join(',') || null })}
        />
      ))}
      <Button icon={<ReloadOutlined />} onClick={() => setTick((n) => n + 1)} loading={loading}>{t('report.reload')}</Button>
      <Tooltip title={loading ? t('meta.updatingNoPrint') : undefined}>
        <Button icon={<PrinterOutlined />} disabled={loading} onClick={() => window.print()}>{t('report.print')}</Button>
      </Tooltip>
    </Flex>
  )

  const metaBar = (
    <Flex className="report-meta" wrap gap={8} align="center">
      {loading && Object.keys(outcomes).length > 0 && <Tag color="blue" className="no-print">{t('meta.updating')}</Tag>}
      <Typography.Text type="secondary">
        <Bidi>{range.from}</Bidi> – <Bidi>{lastDay(range)}</Bidi> · {t(`version.${version}`)}
      </Typography.Text>
      {meta.provisionalDates.length > 0 && (
        <Tooltip title={t('meta.provisionalDetail')}>
          <Tag color="orange">{t('meta.provisional')}</Tag>
        </Tooltip>
      )}
      {meta.unverified.length > 0 && (
        <Tooltip title={t('meta.unverifiedDetail')}>
          <Tag color="purple">{t('meta.unverified')}: <Bidi>{meta.unverified.join(', ')}</Bidi></Tag>
        </Tooltip>
      )}
      {ownOnly && <Tag>{t('meta.ownRows')}</Tag>}
      {meta.inProgressCalls > 0 && <Tag>{t('meta.inProgress', { count: meta.inProgressCalls })}</Tag>}
      {meta.hasUnlinked && <Tooltip title={t('meta.unlinkedDetail')}><Tag>{t('meta.unlinked')}</Tag></Tooltip>}
      {meta.unclosedDates.length > 0 && version === 'as_closed' && (
        <Tag>{t('meta.notClosed', { count: meta.unclosedDates.length })}</Tag>
      )}
      <Typography.Text type="secondary" className="data-as-of">
        {meta.dataAsOf ? <>{t('meta.dataAsOf')} <Bidi>{formatMoment(meta.dataAsOf)}</Bidi></> : t('meta.noDataTime')}
        {def.refresh.mode === 'interval' && <> · {t('meta.refreshEvery', { count: Math.round(def.refresh.seconds / 60) })}</>}
      </Typography.Text>
    </Flex>
  )

  // Dates whose data is not ready, for a panel's queries: listed on the panel, on screen and in print
  const incompleteNote = (names: string[]) => {
    const res = names.flatMap((n) => { const o = outcomes[n]; return o && 'result' in o ? [o.result] : [] })
    const runs = dateRuns(incompleteDates(res))
    if (!runs.length) return null
    const sep = lang === 'ar' ? '، ' : ', '
    return (
      <Alert className="incomplete-note" type="warning" showIcon title={t('meta.incomplete')}
             description={<>{t('meta.incompleteDetail')}{' '}
               {runs.map(([a, b], i) => (
                 <span key={a}>{i > 0 && sep}<Bidi>{a === b ? a : `${a} – ${b}`}</Bidi></span>
               ))}</>} />
    )
  }

  const panelState = (names: string[]) => {
    const outs = names.map((n) => outcomes[n])
    if (outs.some((o) => !o)) return <Skeleton active />
    const err = outs.find((o) => 'error' in o) as { error: Error } | undefined
    if (err) {
      const e = err.error
      const code = e instanceof ApiError ? e.body.error : ''
      return <Alert type={e instanceof ApiError && e.status === 403 ? 'warning' : 'error'} showIcon
                    title={t(`error.${code}`, { defaultValue: t('report.panelFailed') })} description={e.message} />
    }
    const res = outs.map((o) => (o as { result: QueryResult }).result)
    if (res.every((r) => r.rows.length === 0)) {
      const out = res.find((r) => r.meta.empty_reason === 'out_of_availability')
      if (out) {
        const cols = [...new Set(out.meta.availability.map((a) => a.limiting_column).filter(Boolean))].join(', ')
        return <Alert type="info" showIcon title={t('meta.outOfAvailability')} description={cols ? t('meta.limitedBy', { columns: cols }) : undefined} />
      }
      // Nothing came back because the data is not ready -- that is not "no records"
      return incompleteNote(names) ?? <Empty description={t('meta.noData')} />
    }
    return null
  }

  const metricHeader = (code: string) => (
    <span className="metric-header">
      {metricName(code)}{' '}
      <Tooltip title={<>{t('meta.metricVersion', { version: (meta.versions[code] ?? [def.metrics[code]?.metric_version]).join(', ') })} · <Link to={`/metrics#${code}`}>{t('meta.inDictionary')}</Link></>}>
        <InfoCircleOutlined className="metric-info" aria-label={`${code} ${t('meta.versionLabel')}`} />
      </Tooltip>
    </span>
  )

  const renderTable = (view: TableView, i: number) => {
    const state = panelState(view.queries)
    const specs = view.queries.map((q) => def.queries[q])
    const dims = specs[0].dimensions
    const joined = state ? null : joinQueries(view.queries.map((q) => (outcomes[q] as { result: QueryResult }).result), dims,
                                              specs.map((s) => s.metrics), view.columns)
    const provisional = new Set(meta.provisionalDates)
    const columns = [
      ...dims.map((d) => ({
        key: d, dataIndex: d, title: t(`dimension.${d}`),
        render: (v: Row[string]) => (
          <span className="dim-cell">
            <Bidi>{label(d, v)}</Bidi>
            {d === 'date' && provisional.has(String(v)) && <Tag color="orange" className="cell-tag">{t('meta.provisionalShort')}</Tag>}
          </span>
        ),
      })),
      ...(joined?.metrics ?? []).map((code) => ({
        key: code, dataIndex: code, title: metricHeader(code), align: 'end' as const,
        render: (v: number | null) => <Bidi>{formatValue(v, formatOf(code), lang)}</Bidi>,
      })),
    ]
    return (
      <section key={`v${i}`} className="report-panel">
        {view.title && <Typography.Title level={5}>{view.title}</Typography.Title>}
        {!state && incompleteNote(view.queries)}
        {state ?? (
          <Table
            size="small"
            bordered
            pagination={false}
            rowKey={(r) => JSON.stringify(dims.map((d) => r[d]))}
            columns={columns}
            dataSource={joined!.rows}
          />
        )}
      </section>
    )
  }

  const renderChart = (view: ChartView, i: number) => {
    const state = panelState([view.query])
    let body = state
    if (!state) {
      const result = (outcomes[view.query] as { result: QueryResult }).result
      const series = view.series && view.series.length ? view.series : def.queries[view.query].metrics
      const formats = Object.fromEntries(series.map((c) => [c, formatOf(c)]))
      // The target line: the registry's value, marked provisional while it awaits confirmation
      const tm = view.target ? def.metrics[view.target.metric] : undefined
      const tv = view.target && tm ? tm.params?.[view.target.param] : undefined
      const target = view.target && typeof tv === 'number' ? {
        value: tv,
        label: t('meta.target', { value: formatValue(tv, formatOf(view.target.metric), lang) })
          + (tm!.params_pending?.includes(view.target.param) ? ` ${t('meta.targetPending')}` : ''),
      } : null
      const option = chartOption({
        view: { ...view, series }, rows: result.rows, formats,
        metricNames: Object.fromEntries(series.map((c) => [c, metricName(c)])), label,
        provisionalDates: meta.provisionalDates, provisionalMark: t('meta.provisionalMark'),
        lang, dir: lang === 'ar' ? 'rtl' : 'ltr', fontFamily, target,
      })
      body = <Chart option={option} label={view.title ?? series.map(metricName).join(', ')} />
    }
    return (
      <section key={`v${i}`} className="report-panel">
        {view.title && <Typography.Title level={5}>{view.title}</Typography.Title>}
        {!state && incompleteNote([view.query])}
        {body}
      </section>
    )
  }

  return (
    <article className={`report report-${def.kind} print-${def.print.orientation}${loading ? ' report-updating' : ''}`}>
      {/* Printed instead of the panels when the browser's own print is used during an update (theme/print.css) */}
      {loading && <p className="print-only updating-print-notice">{t('meta.updatingPrinted')}</p>}
      {header}
      {toolbar}
      {metaBar}
      <Flex vertical gap="large" className="report-views">
        {def.views.map((v, i) => (
          <PanelBoundary key={`${def.id}-${i}-${lang}`} message={t('report.panelFailed')}>
            {v.kind === 'table' ? renderTable(v, i) : renderChart(v, i)}
          </PanelBoundary>
        ))}
      </Flex>
      {def.source_note && <footer className="print-only print-footer">{def.source_note}</footer>}
    </article>
  )
}

