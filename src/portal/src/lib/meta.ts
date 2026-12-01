// The four response meta fields (LD-04 3.4) and their companions, summed up over the queries of one report page,
// for display as LD-05 chapter 4 grades them:
//   close state            always visible: "provisional" on the days read at close_version 0 (today's figures)
//   unverified mapping     visible when true, with its own wording: not yet checked against the source, not wrong
//   data as of             always, small: the newest publication read
//   metric version         on demand, per metric, linking to the metric dictionary
// and, per panel, an incomplete result (LD-05 chapter 4, 2026-12-01): days the service reports as not built, or
// without the requested version, are data not ready -- not "no records". A panel lists them, in words of their own,
// on screen and in print; seven days asked with one missing must never read as a seven-day total.
import type { QueryResult } from './types.ts'

/** Day states that mean "the data is not ready" (not "there were no records") */
const NOT_READY = new Set(['not_built', 'version_not_found'])

/** The dates of these results whose data is not ready, sorted, each once */
export function incompleteDates(results: QueryResult[]): string[] {
  const out = new Set<string>()
  for (const r of results) for (const d of r.meta.days) if (NOT_READY.has(d.status)) out.add(d.date)
  return [...out].sort()
}

/** Consecutive dates (YYYY-MM-DD, sorted) as runs [first, last], for a short list: 1-5 Nov, 9 Nov */
export function dateRuns(dates: string[]): [string, string][] {
  const runs: [string, string][] = []
  for (const d of dates) {
    const last = runs[runs.length - 1]
    if (last && nextDay(last[1]) === d) last[1] = d
    else runs.push([d, d])
  }
  return runs
}

function nextDay(iso: string): string {
  const t = new Date(`${iso}T00:00:00Z`)
  t.setUTCDate(t.getUTCDate() + 1)
  return t.toISOString().slice(0, 10)
}

export interface PageMeta {
  provisionalDates: string[]
  unclosedDates: string[]
  unverified: string[]
  dataAsOf: string | null
  versions: Record<string, number[]>
  inProgressCalls: number
  hasUnlinked: boolean
  rowScopes: string[]
  outOfAvailability: { metric: string; year: number; limiting_column: string | null }[]
}

export function summarise(results: QueryResult[]): PageMeta {
  const provisional = new Set<string>()
  const unclosed = new Set<string>()
  const unverified = new Set<string>()
  const versions: Record<string, Set<number>> = {}
  const scopes = new Set<string>()
  const avail = new Map<string, { metric: string; year: number; limiting_column: string | null }>()
  let asOf: string | null = null
  let inProgress = 0
  let unlinked = false
  for (const { meta } of results) {
    for (const d of meta.days) if (d.status === 'published' && d.close_version === 0) provisional.add(d.date)
    for (const d of meta.unclosed_dates) unclosed.add(d)
    for (const m of meta.metrics) {
      if (m.depends_unverified) unverified.add(m.code)
      versions[m.code] ??= new Set()
      for (const v of m.versions) versions[m.code].add(v.metric_version)
    }
    if (meta.data_as_of && (asOf === null || Date.parse(meta.data_as_of) > Date.parse(asOf))) asOf = meta.data_as_of
    inProgress += meta.in_progress_calls ?? 0
    unlinked ||= meta.has_unlinked === true
    scopes.add(meta.row_scope)
    for (const a of meta.availability) avail.set(`${a.metric}/${a.year}`, a)
  }
  return {
    provisionalDates: [...provisional].sort(),
    unclosedDates: [...unclosed].sort(),
    unverified: [...unverified].sort(),
    dataAsOf: asOf,
    versions: Object.fromEntries(Object.entries(versions).map(([k, s]) => [k, [...s].sort((a, b) => a - b)])),
    inProgressCalls: inProgress,
    hasUnlinked: unlinked,
    rowScopes: [...scopes].sort(),
    outOfAvailability: [...avail.values()],
  }
}
