// Every number and date the portal shows goes through here (LD-05 3.3 · 3.4 · DD-102 item three):
//   * Western Arabic digits in both languages, stated explicitly (-u-nu-latn): an Arabic locale defaults to Eastern
//     Arabic digits, which downstream tools read as text
//   * dates year-month-day, in Saudi time (UTC+3, no time zone choice)
// The values are shown as the service computed them: no rounding to another unit, no recomputation (LD-05 5.2).
import type { Format, Lang } from './types.ts'

const LOCALE: Record<Lang, string> = { ar: 'ar-SA-u-nu-latn', en: 'en-GB-u-nu-latn' }
export const TIME_ZONE = 'Asia/Riyadh'

const cache = new Map<string, Intl.NumberFormat>()
function numberFormat(lang: Lang, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = lang + JSON.stringify(options)
  let f = cache.get(key)
  if (!f) {
    f = new Intl.NumberFormat(LOCALE[lang], options)
    cache.set(key, f)
  }
  return f
}

/** A duration in seconds as h:mm:ss or m:ss (always Latin digits, the colon is not localised). */
export function formatDuration(seconds: number): string {
  const sign = seconds < 0 ? '-' : ''
  const total = Math.round(Math.abs(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${sign}${h}:${pad(m)}:${pad(s)}` : `${sign}${m}:${pad(s)}`
}

/** One metric value; null (no value, e.g. a ratio over zero calls) is shown as a dash, never as 0. */
export function formatValue(value: number | null | undefined, format: Format, lang: Lang): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '–'
  switch (format) {
    case 'integer':
      return numberFormat(lang, { maximumFractionDigits: 0 }).format(value)
    case 'decimal':
      return numberFormat(lang, { minimumFractionDigits: 1, maximumFractionDigits: 2 }).format(value)
    case 'percent':
      // ratios come as fractions (0.873 = 87.3 %)
      return numberFormat(lang, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value)
    case 'duration':
      return formatDuration(value)
  }
}

/** A moment (ISO 8601 with offset) as YYYY-MM-DD HH:mm in Saudi time. */
export function formatMoment(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(iso))
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`
}

/** The calendar day in Saudi time, as YYYY-MM-DD. */
export function saudiDate(now: Date): string {
  return formatMoment(now.toISOString()).slice(0, 10)
}
