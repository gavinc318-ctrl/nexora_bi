// The administration API's shapes (contracts/openapi/admin-v1.json; src/svc/src/oss911_svc/admin.py), and the small
// pure helpers of the console pages. Whether something is late or failing is never decided here: that is the alert
// rules' judgment, shown as Prometheus holds it (DD-100).

export interface RunInfo {
  started_at: string
  finished_at: string | null
  outcome: string
  message: string | null
}

export interface SourceRow {
  source_id: string
  connector: string
  enabled: boolean
  contract_version: number
  contract_synced_at: string
  watermark: string | null
  watermark_success_at: string | null
  last_run: RunInfo | null
  last_success_started_at: string | null
  quarantine_pending: number
  quarantined_today: number
  clarification_open: number
  unmapped_columns: number
}

export interface StatusSource extends SourceRow {
  thresholds: Record<string, number>
  alerts: string[]
}

export interface AlertItem {
  name: string | null
  severity: string | null
  state: string | null
  active_since: string | null
  summary: string | null
  labels: Record<string, string>
}

export interface StatusResponse {
  generated_at: string
  alerts: { available: boolean; error: string | null; items: AlertItem[] }
  sources: StatusSource[]
  closing: { mart_table: string; latest_closed: string | null; latest_published: string | null }[]
  checks: { dag_id: string; checked_at: string; command: string | null; errors: number; fails: number; warns: number; passed: number }[]
}

export interface HotParam {
  name: string
  setting: string
  default: number
  min: number
  max: number
  raise_only: boolean
  override: string | null
  override_by: string | null
  override_at: string | null
  effective: number
}

export interface Run {
  run_id: string
  contract_version: number
  started_at: string
  finished_at: string | null
  watermark_from: string | null
  watermark_to: string | null
  row_count: number | null
  outcome: string
  message: string | null
  duration_seconds: number | null
}

export interface Change {
  changed_at: string
  param_name: string
  old_value: string | null
  new_value: string | null
  changed_by: string
  reason: string
  client_kind: string | null
}

export interface SourceDetail extends SourceRow {
  target_raw: string | null
  schedule: string | null
  params: HotParam[]
  stray_params: { name: string; value: string }[]
  definition: Record<string, unknown>
  runs: Run[]
  changes: Change[]
}

/** Seconds between two moments, or from a moment to now. */
export function ageSeconds(iso: string | null, now: Date = new Date()): number | null {
  return iso ? Math.max(0, (now.getTime() - new Date(iso).getTime()) / 1000) : null
}

/** A hot-tuned value as typed: an integer within [min, max], or the reason it is not. The service checks again with
 * the contract's own rules; this only spares a round trip for an obvious slip. */
export function checkParamInput(text: string, p: Pick<HotParam, 'min' | 'max'>): 'ok' | 'not_integer' | 'out_of_range' {
  if (!/^[0-9]{1,5}$/.test(text.trim())) return 'not_integer'
  const n = Number(text.trim())
  return n < p.min || n > p.max ? 'out_of_range' : 'ok'
}

/** A span of seconds for people: "4 h 14 min", "20 min", "1 min 22 s", "35 d 4 h" -- the two largest units, in the
 * given unit words (the language's). Not the H:MM:SS of report durations: "20:00" does not say whether it is minutes
 * or hours. */
export function humanSeconds(seconds: number, units: { d: string; h: string; min: string; s: string }): string {
  const total = Math.round(seconds)
  const parts: [number, string][] = [[Math.floor(total / 86400), units.d], [Math.floor(total / 3600) % 24, units.h],
    [Math.floor(total / 60) % 60, units.min], [total % 60, units.s]]
  const first = parts.findIndex(([n]) => n > 0)
  if (first < 0) return `0 ${units.s}`
  return parts.slice(first, first + 2).filter(([n]) => n > 0).map(([n, u]) => `${n} ${u}`).join(' ')
}

// ---------------------------------------------------------------- M-03 data quality (LD-06 3.3)
export interface Handling {
  by: string
  at: string
  reason: string
  basis: 'resolved' | 'accepted' | null
  client_kind: string | null
}

export interface Batch {
  run_id: string
  batch_seq: number
  source_id: string
  mode: string
  window_from: string | null
  window_to: string | null
  rows_received: number
  rows_written: number
  failure_reason: string
  quarantined_at: string
  state: 'pending' | 'released' | 'discarded'
  handled: Handling | null
  contract_version: number
}

export type DayState = 'open' | 'correctable' | 'frozen'

export interface ImpactDay {
  day: string
  marts: { mart_table: string; state: DayState; close_version: number | null }[]
}

export interface MetricRef {
  metric_code: string
  name_en: string
  name_ar: string
  mart_table: string | null
  published: boolean
}

export interface BatchDetail extends Batch {
  impact: {
    days: ImpactDay[] | null
    rows: number
    lineage_known: boolean
    raw_table: string | null
    core_tables: string[]
    metrics: MetricRef[]
    mart_tables: string[]
    correction_days: number
  }
}

export interface BatchRows {
  run_id: string
  batch_seq: number
  total: number
  offset: number
  limit: number
  visible_fields: string[]
  hidden_fields: string[]
  rows: { row_no: number; ingested_at: string; fields: Record<string, unknown>; hidden: string[] }[]
}

export type ItemStatus = 'open' | 'asked' | 'answered' | 'closed'

export interface Item {
  item_id: number
  source_id: string
  src_column: string
  src_value: string | null
  impacted_rows: number
  status: ItemStatus
  raised_at: string
  closed_at: string | null
  last_changed_at: string | null
  next: ItemStatus[]
  lineage_known: boolean
  metrics: string[]
}

export interface ItemDetail extends Item {
  history: { changed_at: string; old_status: string; new_status: string; changed_by: string; reason: string; client_kind: string | null }[]
}

/** A day's state for the release dialog: the worst over its mart tables -- frozen (a closed day beyond the nightly
 *  correction: its published numbers will not change) before correctable (re-closed as a new version) before open. */
export function dayState(day: ImpactDay): DayState | null {
  const states = day.marts.map((m) => m.state)
  if (states.includes('frozen')) return 'frozen'
  if (states.includes('correctable')) return 'correctable'
  return states.length ? 'open' : null
}

/** The days of a batch grouped by their state, in date order, for the sentences of the release dialog. */
export function daysByState(days: ImpactDay[]): Record<DayState, string[]> {
  const out: Record<DayState, string[]> = { open: [], correctable: [], frozen: [] }
  for (const d of days) {
    const s = dayState(d)
    if (s) out[s].push(d.day)
  }
  return out
}

// ---- M-10 reference data
export type LabelLang = 'ar' | 'en'
export const LABEL_LANGS: LabelLang[] = ['ar', 'en']

export interface Label {
  text: string
  source_text_at_confirm: string
  state: 'confirmed' | 'pending_reconfirm'
  confirmed_at: string
  flagged_at: string | null
}

export interface LabelEntry {
  dimension: string
  key: string
  site_code: string
  source_text: string | null
  status: 'pending' | 'missing' | 'confirmed'
  flagged_at: string | null
  labels: Record<LabelLang, Label | null>
}

export interface RefChange {
  changed_at: string
  target_table: string
  field_name: string
  old_value: string | null
  new_value: string | null
  changed_by: string
  reason: string | null
  client_kind: string | null
}

export interface LabelDetail extends LabelEntry {
  history: RefChange[]
}

/** The languages a translation dialog writes, in its one request: those typed in that differ from what is held, or
 *  that are held but pending reconfirmation (confirming the same text again against the new source name). An empty
 *  field writes nothing -- there is no way to remove a translation, only to replace it. */
export function labelsToPost(entry: LabelEntry, typed: Record<LabelLang, string>): LabelLang[] {
  return LABEL_LANGS.filter((lang) => {
    const text = typed[lang].trim()
    const held = entry.labels[lang]
    return text !== '' && (!held || held.text !== text || held.state === 'pending_reconfirm')
  })
}

export interface Mark {
  override_id: number
  role_code: string
  valid_from: string
  valid_to: string | null
  requested_from: string | null
  changed_by: string
  cleared_by: string | null
  reason: string
  recorded_at: string
  cancelled_at: string | null
  cancelled_by: string | null
}

export interface AgentRow {
  agent_no: string
  source_name: string | null
  role_code: string
  team_code: string | null
  version_from: string
  site_code: string
  catch_up_from: string
  marks: Mark[]
}

export interface AgentDetail extends AgentRow {
  versions: { valid_from: string; valid_to: string | null; role_code: string; source_name: string | null; team_code: string | null }[]
  history: RefChange[]
}

/** A time typed in a datetime-local field, read as Saudi time (UTC+3 all year; the report time zone), as ISO 8601. */
export function saudiInput(value: string): string {
  return `${value.length === 16 ? `${value}:00` : value}+03:00`
}

/** When a mark asked from `from` takes effect: the later of it and the agent's catch-up point (one second after its
 *  latest version, which is not rewritten). The service computes the same and refuses another (409). */
export function effectiveFrom(from: string, catchUpFrom: string): string {
  return new Date(from).getTime() < new Date(catchUpFrom).getTime() ? catchUpFrom : from
}

/** The first version of a dimension member is valid from the sentinel 1970-01-01 00:00 UTC (DD-94 item five): "since
 *  it was first seen", not a date anyone should read as one. */
export function isSentinel(iso: string): boolean {
  return new Date(iso).getTime() === 0
}
