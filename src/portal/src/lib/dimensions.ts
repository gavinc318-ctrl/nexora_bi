// How a dimension member is shown. The service returns the member itself (an agent number, a queue key, a code);
// the attributes that name it come from GET /v1/dimensions/{dimension}/members, and only those the role may see
// (agent names are sensitive for call takers: GET /v1/me lists the visible ones per table).
import type { Lang, Row } from './types.ts'

/** Attributes to ask for with the members of a dimension, in display order. */
export function labelAttributes(dimension: string, lang: Lang): string[] {
  switch (dimension) {
    case 'agent':
      return [`agent_name_${lang}`, `agent_name_${lang === 'ar' ? 'en' : 'ar'}`]
    case 'queue':
      return ['queue_code']
    default:
      return []
  }
}

export type MemberLabels = Map<string, string>

/** The label of one member: for agents "number · name" (the number always shown, it is what people quote). */
export function memberLabel(dimension: string, member: Row[string], labels: MemberLabels | undefined): string {
  if (member === null || member === undefined) return '–'
  const raw = String(member)
  if (dimension === 'hour') return `${raw.padStart(2, '0')}:00`
  const label = labels?.get(raw)
  if (!label) return raw
  if (dimension === 'agent') return `${raw} · ${label}`
  return label
}

/** Members response -> labels, taking the first non-empty attribute of those asked for. */
export function labelsFromMembers(members: Record<string, string | null>[], attributes: string[]): MemberLabels {
  const out: MemberLabels = new Map()
  for (const m of members) {
    const name = attributes.map((a) => m[a]).find((v) => v)
    if (name && m.member !== null) out.set(String(m.member), name)
  }
  return out
}
