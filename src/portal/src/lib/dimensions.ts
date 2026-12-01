// How a dimension member is shown. The service returns the member itself (an agent number, a queue key, a code);
// the attributes that name it come from GET /v1/dimensions/{dimension}/members, and only those the role may see
// (agent names are sensitive for call takers: GET /v1/me lists the visible ones per table). Coded dimensions
// (released_by: agent, caller, system, unmapped) come with their names, label_en and label_ar, from the registry
// (metrics/marts.yaml member_labels, DD-102 note 2026-12-01) -- not from the portal's language files.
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

/** Dimensions whose members are labelled through attributes; any other is asked for its members' names alone */
export function namedByAttributes(dimension: string): boolean {
  return dimension === 'agent' || dimension === 'queue'
}

/** Members response -> labels: the first non-empty of the attributes asked for, else the member's own name in the
 *  interface language (label_ar / label_en), else none (the member is shown as it is). */
export function labelsFromMembers(members: Record<string, string | null>[], attributes: string[], lang: Lang = 'en'): MemberLabels {
  const out: MemberLabels = new Map()
  const names = [...attributes, `label_${lang}`, 'label_en']
  for (const m of members) {
    const name = names.map((a) => m[a]).find((v) => v)
    if (name && m.member !== null) out.set(String(m.member), name)
  }
  return out
}
