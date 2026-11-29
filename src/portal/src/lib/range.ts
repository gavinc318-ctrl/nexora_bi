// Date ranges of the report definitions (reports/README.md defaults.range), as the service takes them: from
// inclusive, to exclusive, Saudi calendar days (LD-02 chapter 6).
//
// With data_version latest a "last N days" range ends today, so today's provisional figures are part of it (D-06:
// thirty days, today marked provisional). With as_closed it ends yesterday: today is never closed, and including it
// would only add a day that reads "not closed".
import { saudiDate } from './format.ts'
import type { DataVersion, RangePreset } from './types.ts'

export interface DateRange {
  from: string
  to: string
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

export function presetRange(preset: RangePreset, version: DataVersion, now: Date): DateRange {
  const today = saudiDate(now)
  const end = version === 'latest' ? addDays(today, 1) : today
  switch (preset) {
    case 'today':
      return { from: today, to: addDays(today, 1) }
    case 'yesterday':
      return { from: addDays(today, -1), to: today }
    case 'last_7_days':
      return { from: addDays(end, -7), to: end }
    case 'last_30_days':
      return { from: addDays(end, -30), to: end }
  }
}

/** The last day of a range, for display (to is exclusive). */
export function lastDay(range: DateRange): string {
  return addDays(range.to, -1)
}
