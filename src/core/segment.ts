import type { LeadFacts, RuleField, RuleTerm, SegmentRule } from '../shared/types.ts'

/**
 * The AI describes a segment as a rule over these facts, code applies the rule.
 * That way nobody lands in a segment because the AI felt like it, and the same rule
 * can be shown, checked and run again.
 */

const FIELDS: Record<RuleField, 'number' | 'boolean' | 'string'> = {
  score: 'number',
  verdict: 'string',
  installs: 'number',
  rating: 'number',
  ratingCount: 'number',
  sources: 'number',
  hasWebsite: 'boolean',
  stateListed: 'boolean',
  localAddress: 'boolean',
  company: 'boolean',
}
const OPS = ['>=', '<=', '>', '<', '=='] as const

export function ruleErrors(rule: SegmentRule): string[] {
  const errors: string[] = []
  if (!rule?.all?.length) return ['The rule has no conditions.']
  for (const t of rule.all) {
    const kind = FIELDS[t.field]
    if (!kind) errors.push(`"${t.field}" cannot be used. Allowed: ${Object.keys(FIELDS).join(', ')}.`)
    else if (typeof t.value !== kind) errors.push(`${t.field} needs a ${kind}, got ${JSON.stringify(t.value)}.`)
    else if (kind !== 'number' && t.op !== '==') errors.push(`${t.field} can only be compared with ==.`)
    if (!OPS.includes(t.op)) errors.push(`"${t.op}" is not a comparison I know.`)
  }
  return errors
}

function holds(lead: LeadFacts, t: RuleTerm): boolean {
  const v = lead[t.field]
  switch (t.op) {
    case '==': return v === t.value
    case '>=': return (v as number) >= (t.value as number)
    case '<=': return (v as number) <= (t.value as number)
    case '>': return (v as number) > (t.value as number)
    case '<': return (v as number) < (t.value as number)
  }
}

export const applyRule = (rule: SegmentRule, leads: LeadFacts[]) => leads.filter((l) => rule.all.every((t) => holds(l, t)))

/** Each business goes to the first segment it fits, so nobody gets two campaigns. */
export function assignSegments<T extends { rule: SegmentRule }>(segments: T[], leads: LeadFacts[]): { segment: T; members: LeadFacts[] }[] {
  const taken = new Set<number>()
  return segments.map((segment) => {
    const members = applyRule(segment.rule, leads).filter((l) => !taken.has(l.id))
    members.forEach((m) => taken.add(m.id))
    return { segment, members }
  })
}

const HOW = { '>=': 'at least', '<=': 'at most', '>': 'more than', '<': 'fewer than', '==': 'exactly' } as const
const COUNTED: Partial<Record<RuleField, string>> = { installs: 'installations here', ratingCount: 'ratings', sources: 'sources' }
const WORDS: Partial<Record<RuleField, string>> = {
  score: 'trust score', rating: 'rating', hasWebsite: 'with a website', stateListed: 'on the state list', localAddress: 'with a local address', company: 'Pvt Ltd or LLP in the name',
}
/** The other side of a yes-or-no field. It says what we did not find, not what a firm does not have. */
const WITHOUT: Partial<Record<RuleField, string>> = {
  hasWebsite: 'no website found', stateListed: 'not found on the state list', localAddress: 'no local address found', company: 'no Pvt Ltd or LLP in the name',
}

/** For the manager: "at least 100 installations here, and with a local address". */
export function ruleInWords(rule: SegmentRule): string {
  return rule.all.map(({ field, op, value }) => {
    if (typeof value === 'boolean') return (value ? WORDS[field] : WITHOUT[field]) ?? field
    if (typeof value === 'string') return value.replaceAll('_', ' ')
    if (COUNTED[field]) return `${HOW[op]} ${value} ${COUNTED[field]}`
    return `${WORDS[field] ?? field} of ${HOW[op].replace('fewer', 'less')} ${value}`
  }).join(', and ')
}
