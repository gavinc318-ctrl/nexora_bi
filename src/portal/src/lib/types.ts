// Shapes of the service layer's answers the portal reads (contracts/openapi/v1.json is the authority).

export type Lang = 'ar' | 'en'
/** What one unit of a metric's number is (the registry, DD-102 note 2026-12-01) */
export type Unit = 'count' | 'seconds' | 'ratio' | 'score' | 'code'
/** How a number is shown: derived from the unit and the aggregation (lib/format.ts displayFormat) */
export interface Format {
  kind: 'integer' | 'decimal' | 'percent' | 'duration' | 'code'
  decimals?: number
}
export type DataVersion = 'latest' | 'as_closed'
export type RangePreset = 'today' | 'yesterday' | 'last_7_days' | 'last_30_days'

export interface ApiErrorBody {
  error: string
  message: string
  detail?: Record<string, unknown>
}

export interface TableAccess {
  table: string
  readable: boolean
  row_filter: string
  row_scope: string | null
  visible_sensitive_fields: string[]
}

export interface Me {
  user: string
  subject: string
  role: string
  agent_no: string | null
  department: string | null
  problems: string[]
  tables: TableAccess[]
}

export interface ReportSummary {
  id: string
  kind: 'report' | 'dashboard'
  domain: string
  title: string
  title_ar_state: 'draft' | 'confirmed'
}

export interface QuerySpec {
  metrics: string[]
  dimensions: string[]
  granularity?: string
}

export interface TableView {
  kind: 'table'
  title?: string | null
  queries: string[]
  columns?: string[]
}

export interface ChartView {
  kind: 'chart'
  title?: string | null
  query: string
  chart: 'bar' | 'line'
  stack?: 'none' | 'stacked'
  horizontal?: boolean
  x: string
  split?: string
  series?: string[]
  sort?: { by: string; order: 'asc' | 'desc' }
  /** A target line: a target_ parameter of one of the series' metrics */
  target?: { metric: string; param: string } | null
}

export type View = TableView | ChartView

export interface ReportMetric {
  name: string
  name_ar_state: string
  aggregation: string
  unit: Unit | null
  depends_unverified: boolean
  metric_version: number
  params: Record<string, unknown>
  /** Parameters whose value is provisional, awaiting confirmation */
  params_pending: string[]
}

export interface ReportDefinition {
  id: string
  kind: 'report' | 'dashboard'
  domain: string
  title: string
  title_ar_state: 'draft' | 'confirmed'
  defaults: { range: RangePreset; data_version: DataVersion }
  refresh: { mode: 'on_open' } | { mode: 'interval'; seconds: number }
  print: { orientation: 'portrait' | 'landscape' }
  source_note: string | null
  filters: string[]
  queries: Record<string, QuerySpec>
  views: View[]
  /** Display options only: decimals. The unit decides the rest */
  formats: Record<string, { decimals: number }>
  metrics: Record<string, ReportMetric>
}

export interface DayState {
  date: string
  status: 'published' | 'not_built' | 'not_closed' | 'version_not_found'
  close_version: number | null
  publication_seq: number | null
}

export interface QueryMeta {
  table: string
  data_version: string | number
  metrics: {
    code: string
    name: string
    aggregation: string
    depends_unverified: boolean
    versions: { metric_version: number; from: string; to: string }[]
  }[]
  publication_seq: number | null
  data_as_of: string | null
  days: DayState[]
  unclosed_dates: string[]
  in_progress_calls: number | null
  has_unlinked: boolean | null
  empty_reason: 'no_data' | 'out_of_availability' | null
  availability: { metric: string; year: number; state: string; limiting_column: string | null }[]
  row_scope: string
}

export type Row = Record<string, string | number | null | Record<string, number>>

export interface QueryResult {
  rows: Row[]
  meta: QueryMeta
}

export interface MetricInfo {
  code: string
  name: string
  name_ar_state: string
  aggregation: string
  unit: Unit | null
  depends_unverified: boolean
  dimensions: string[]
  versions: { metric_version: number; effective_from: string | null; implemented: boolean; mart_table: string | null }[]
}
