// Bidirectional isolation for embedded codes and Latin text (LD-05 3.2): an agent number or a metric code inside an
// Arabic sentence would otherwise be moved by the Unicode bidi algorithm and look like wrong data. Used by every
// place that shows a member, a code or a number.
import type { ReactNode } from 'react'

export function Bidi(props: { children: ReactNode }) {
  return <bdi>{props.children}</bdi>
}
