// The four response meta fields (LD-04 3.4) and their companions, summed up over the queries of one report page,
// for display as LD-05 chapter 4 grades them:
//   close state            always visible: "provisional" on the days read at close_version 0 (today's figures)
//   unverified mapping     visible when true, with its own wording: not yet checked against the source, not wrong
//   data as of             always, small: the newest publication read
//   metric version         on demand, per metric, linking to the metric dictionary
import type { QueryResult } from './types.ts'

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
