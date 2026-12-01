// A chart view (reports/README.md) as an ECharts option. Pure: rows in, option out, so that it is tested without a
// browser. Rules carried here once rather than by each page (LD-05 3.1 · chapter 8 "chart wrapper"):
//   * right-to-left: time runs from right to left and the value axis stands on the right; horizontal bars grow
//     leftwards
//   * nothing computed: each point is a value the service returned; a missing value is a gap, never 0. There is no
//     percent stacking (it would compute shares in the browser, LD-05 5.2): a share chart stacks a ratio metric
//   * a target line (the registry's target_ parameter, DD-102 note 2026-12-01) is drawn dashed and labelled; the
//     value axis always reaches it
//   * provisional days (close_version 0) are drawn lighter and their axis label carries the provisional mark
//   * tooltips are drawn on the canvas (renderMode richText): the HTML tooltip writes style attributes, which the
//     portal's Content-Security-Policy refuses (src/antd-root.tsx)
import { formatValue } from './format.ts'
import { compareRows } from './table.ts'
import type { ChartView, Format, Lang, Row } from './types.ts'

export interface ChartInput {
  view: ChartView
  rows: Row[]
  formats: Record<string, Format>
  metricNames: Record<string, string>
  label: (dimension: string, member: Row[string]) => string
  provisionalDates: string[]
  provisionalMark: string
  lang: Lang
  dir: 'ltr' | 'rtl'
  fontFamily: string
  /** The target of view.target, resolved: its value and its label ("Target 90 % (provisional)") */
  target?: { value: number; label: string } | null
}

type Cell = number | null

export function chartOption(input: ChartInput): Record<string, unknown> {
  const { view, rows, formats, lang, dir } = input
  const DECIMAL: Format = { kind: 'decimal' }
  const metrics = view.series && view.series.length ? view.series : Object.keys(formats)
  const xKey = (r: Row) => String(r[view.x] ?? '')

  // Categories: in dimension order, or by the sort metric (only without split: one value per category)
  let categories = [...new Map(rows.map((r) => [xKey(r), r])).values()]
  if (view.sort && !view.split) {
    const by = view.sort.by
    const sign = view.sort.order === 'desc' ? -1 : 1
    categories.sort((a, b) => sign * (((a[by] as Cell) ?? -Infinity) - ((b[by] as Cell) ?? -Infinity)))
  } else {
    categories = categories.sort((a, b) => compareRows(a, b, [view.x]))
  }
  const catKeys = categories.map(xKey)
  const provisional = new Set(view.x === 'date' ? input.provisionalDates : [])
  const catLabels = categories.map((r) => {
    const text = input.label(view.x, r[view.x])
    return provisional.has(xKey(r)) ? `${text} ${input.provisionalMark}` : text
  })

  const point = (value: Cell, key: string) =>
    provisional.has(key) ? { value, itemStyle: { opacity: 0.45 } } : value

  const series: { name: string; format: Format; data: unknown[] }[] = []
  if (view.split) {
    const code = metrics[0]
    const members = [...new Map(rows.map((r) => [String(r[view.split!] ?? ''), r])).values()]
      .sort((a, b) => compareRows(a, b, [view.split!]))
    for (const m of members) {
      const mk = String(m[view.split] ?? '')
      const byX = new Map(rows.filter((r) => String(r[view.split!] ?? '') === mk).map((r) => [xKey(r), r[code] as Cell]))
      series.push({
        name: input.label(view.split, m[view.split]),
        format: formats[code] ?? DECIMAL,
        data: catKeys.map((k) => point(byX.get(k) ?? null, k)),
      })
    }
  } else {
    const byX = new Map(rows.map((r) => [xKey(r), r]))
    for (const code of metrics) {
      series.push({
        name: input.metricNames[code] ?? code,
        format: formats[code] ?? DECIMAL,
        data: catKeys.map((k) => point((byX.get(k)?.[code] as Cell) ?? null, k)),
      })
    }
  }

  const rtl = dir === 'rtl'
  const formatsUsed = [...new Map(series.map((s) => [JSON.stringify(s.format), s.format])).values()]
  const axisFormat: Format | null = formatsUsed.length === 1 ? formatsUsed[0] : null
  const target = input.target ?? null
  const valueAxis = {
    type: 'value',
    axisLabel: { formatter: (v: number) => (axisFormat ? formatValue(v, axisFormat, lang) : formatValue(v, DECIMAL, lang)) },
    position: view.horizontal ? undefined : rtl ? 'right' : 'left',
    inverse: view.horizontal ? rtl : false,
    // the target line stays in view even when every value is below it
    max: target ? (e: { max: number }) => Math.max(e.max, target.value) : undefined,
  }
  const categoryAxis = {
    type: 'category',
    data: catLabels,
    // vertical: time runs right to left in Arabic; horizontal: the first category at the top
    inverse: view.horizontal ? true : rtl,
    position: view.horizontal ? (rtl ? 'right' : 'left') : undefined,
    axisLabel: { hideOverlap: true },
  }
  const stacked = view.chart === 'bar' && view.stack === 'stacked'
  const formatOf = new Map(series.map((s) => [s.name, s.format]))

  return {
    textStyle: { fontFamily: input.fontFamily },
    animation: false,
    grid: { containLabel: true, left: 16, right: 16, top: series.length > 1 ? 40 : 16, bottom: 8 },
    legend: series.length > 1 ? { top: 0, [rtl ? 'right' : 'left']: 0, align: rtl ? 'right' : 'left' } : undefined,
    tooltip: {
      trigger: 'axis',
      renderMode: 'richText',
      axisPointer: { type: view.chart === 'line' ? 'line' : 'shadow' },
      formatter: (items: { axisValueLabel: string; seriesName: string; value: unknown }[]) => {
        const list = Array.isArray(items) ? items : [items]
        const head = list[0]?.axisValueLabel ?? ''
        const lines = list.map((it) => {
          const v = typeof it.value === 'object' && it.value !== null ? (it.value as { value: Cell }).value : (it.value as Cell)
          return `${it.seriesName}: ${formatValue(v, formatOf.get(it.seriesName) ?? DECIMAL, lang)}`
        })
        return [head, ...lines].join('\n')
      },
    },
    xAxis: view.horizontal ? valueAxis : categoryAxis,
    yAxis: view.horizontal ? categoryAxis : valueAxis,
    series: series.map((s, i) => ({
      name: s.name,
      type: view.chart,
      data: s.data,
      stack: stacked ? 'total' : undefined,
      connectNulls: false,
      showSymbol: view.chart === 'line' ? s.data.length <= 40 : undefined,
      // one target line, on the first series (with split, every series is the same metric)
      markLine: target && i === 0 ? {
        silent: true,
        symbol: 'none',
        lineStyle: { type: 'dashed' },
        label: { formatter: target.label, position: rtl ? 'insideStartTop' : 'insideEndTop' },
        data: [view.horizontal ? { xAxis: target.value } : { yAxis: target.value }],
      } : undefined,
    })),
  }
}
