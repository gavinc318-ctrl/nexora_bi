// Bidirectional isolation for embedded codes and Latin text (LD-05 3.2): an agent number or a metric code inside an
// Arabic sentence would otherwise be moved by the Unicode bidi algorithm and look like wrong data. Used by every
// place that shows a member, a code or a number.
import type { ReactNode } from 'react'

// ltr: text with no strong direction of its own -- a moment "2026-12-01 17:46", a window "a → b" -- takes the page's
// direction inside a plain <bdi>, and in Arabic would read "17:46 2026-12-01". Such text is fixed left to right.
export function Bidi(props: { children: ReactNode; ltr?: boolean }) {
  return props.ltr ? <bdi dir="ltr">{props.children}</bdi> : <bdi>{props.children}</bdi>
}
