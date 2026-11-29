// A table view: several queries with the same dimensions, joined on their dimension values (reports/README.md).
// A join, not a computation: every cell is a value one query returned; a row missing from one query leaves its cells
// empty (shown as a dash), never zero (LD-05 5.2).
import type { QueryResult, Row } from './types.ts'

export interface JoinedTable {
  dimensions: string[]
  metrics: string[]
  rows: Row[]
}

const keyOf = (row: Row, dims: string[]) => JSON.stringify(dims.map((d) => row[d] ?? null))

export function joinQueries(results: QueryResult[], dimensions: string[], metricsPerQuery: string[][],
                            columns?: string[]): JoinedTable {
  const byKey = new Map<string, Row>()
  const all = metricsPerQuery.flat()
  results.forEach((res, i) => {
    for (const row of res.rows) {
      const key = keyOf(row, dimensions)
      const joined: Row = byKey.get(key) ??
        Object.fromEntries([...dimensions.map((d) => [d, row[d] ?? null]), ...all.map((c) => [c, null])])
      byKey.set(key, joined)
      for (const code of metricsPerQuery[i]) joined[code] = row[code] ?? null
    }
  })
  const metrics = columns && columns.length ? columns : all
  const rows = [...byKey.values()].sort((a, b) => compareRows(a, b, dimensions))
  return { dimensions, metrics, rows }
}

/** Dimension order: dates and hours ascending, other members as text. */
export function compareRows(a: Row, b: Row, dims: string[]): number {
  for (const d of dims) {
    const x = a[d]
    const y = b[d]
    if (x === y) continue
    if (x === null || x === undefined) return 1
    if (y === null || y === undefined) return -1
    if (typeof x === 'number' && typeof y === 'number') return x - y
    const c = String(x).localeCompare(String(y), 'en', { numeric: true })
    if (c !== 0) return c
  }
  return 0
}
