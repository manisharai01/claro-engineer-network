import { POLICY } from '../shared/policy.ts'
import type { OfferLine } from '../shared/types.ts'
import { allowedAmounts, rupees } from './limits.ts'

/**
 * Honesty checks on every message, from the AI or from a person.
 * The regional text is checked twice: directly, and again on its translation back to English.
 */

const SCRIPT: Record<string, RegExp> = {
  te: /\p{Script=Telugu}/gu,
  hi: /\p{Script=Devanagari}/gu,
  mr: /\p{Script=Devanagari}/gu,
  en: /\p{Script=Latin}/gu,
}

const URGENCY = /\b(hurry|last chance|act now|only today|today only|limited (time|seats|period|offer)|ending soon|ends (today|soon|tonight)|don'?t miss|urgent(ly)?|immediately|before it'?s too late)\b/i
const INCOME = /\b(guarantee[ds]?|assured|assure you|sure[- ]?shot)\b|\b(earn|income|make|profit)s?\b[^.\n]{0,30}(₹|rs\.?|inr|lakh|per (day|week|month)|every (day|week|month)|monthly|daily)|\bget rich\b|\b(double|triple) your\b|\bregular income\b|\bsteady income\b/i
const AFFILIATION = /\b(government[- ](approved|backed|certified|partner)|govt\.?[- ](approved|backed|certified)|on behalf of (the )?(government|ministry|mnre|discom)|official partner of|mnre[- ]approved)\b/i

/** Telugu and Devanagari digits to 0-9, so amounts can be compared. */
export const westernDigits = (s: string) =>
  s.replace(/[\u0966-\u096F]/g, (c) => String(c.charCodeAt(0) - 0x0966)).replace(/[\u0C66-\u0C6F]/g, (c) => String(c.charCodeAt(0) - 0x0c66))

export function amountsIn(text: string): number[] {
  const t = westernDigits(text)
  const out: number[] = []
  const re = /(?:₹|\brs\.?|\binr)\s*([\d,]+)|([\d,]+)\s*(?:\/-|rupees\b|రూపాయ|రూ\.?|रुपय|रुपये|रुपए|रु\.?)|(?:రూ\.?|रु\.?)\s*([\d,]+)/giu
  for (const m of t.matchAll(re)) {
    const n = Number((m[1] ?? m[2] ?? m[3] ?? '').replaceAll(',', ''))
    if (n) out.push(n)
  }
  return out
}

export interface LintInput {
  text: string
  lang: 'en' | 'te' | 'hi' | 'mr'
  kind: 'first' | 'followup'
  offer: OfferLine[]
}

export function lintMessage({ text, lang, kind, offer }: LintInput): string[] {
  const errors: string[] = []
  const t = text.trim()
  const max = kind === 'first' ? POLICY.campaign.message.maxChars : POLICY.campaign.message.followupMaxChars
  if (!t) return ['The message is empty.']
  if (t.length > max) errors.push(`Too long: ${t.length} characters, the limit is ${max}.`)

  const links = t.match(/\{link\}/g)?.length ?? 0
  if (links !== 1) errors.push(`Write {link} once, where the join link goes. Found ${links}.`)
  if (!/\bSTOP\b/.test(t)) errors.push('Say how to opt out, with the word STOP.')
  if (!/claro energy/i.test(t)) errors.push('Say who is writing, with the name "Claro Energy" in English letters.')

  const other = t.match(/\{(?!link\}|name\})[^}]*\}|\[[^\]]{2,}\]/g)
  if (other) errors.push(`Unknown placeholder ${other[0]}. Only {name} and {link} are filled in.`)
  if (/https?:\/\/|www\./i.test(t)) errors.push('No other links in the message.')
  if (/(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}/.test(westernDigits(t))) errors.push('No phone numbers in the message.')

  errors.push(...lintClaims(t))

  const allowed = allowedAmounts(offer)
  for (const a of new Set(amountsIn(t))) {
    if (!allowed.includes(a)) errors.push(`${rupees(a)} is not money the engineer gets with this offer. ${allowed.length ? `Allowed: ${allowed.map(rupees).join(', ')}.` : 'Name no amount.'}`)
  }

  if (lang !== 'en') {
    const letters = t.replace(/\{\w+\}/g, '').match(/\p{L}/gu)?.length ?? 0
    const own = t.match(SCRIPT[lang]!)?.length ?? 0
    if (letters && own / letters < 0.5) errors.push('Most of the text is not in the regional language.')
  }
  return errors
}

/** Claims that are not allowed in any language. Also used on the back-translation. */
export function lintClaims(text: string): string[] {
  const errors: string[] = []
  const u = text.match(URGENCY)
  if (u) errors.push(`Fake urgency: "${u[0]}".`)
  const i = text.match(INCOME)
  if (i) errors.push(`Sounds like promised income: "${i[0]}".`)
  const a = text.match(AFFILIATION)
  if (a) errors.push(`Claims a link to the government: "${a[0]}".`)
  return errors
}
