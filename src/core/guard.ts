import { randomBytes } from 'node:crypto'
import type { FoundBusiness } from '../shared/types.ts'
import { cleanEmail, nameTokens } from './match.ts'

/**
 * Protection against two problems:
 * 1. A web page that tries to give the AI orders.
 * 2. An AI that makes up a business.
 *
 * For 1 the real protection is the design: the AI that reads raw pages has no tools and can only
 * answer in a fixed form, and the AI that has tools never sees raw pages. The fence below and the
 * pattern check are extra help, not the wall.
 */

/** Wraps page text in markers the page cannot guess. */
export function fence(text: string): string {
  const id = randomBytes(6).toString('hex')
  return `<page id="${id}">\n${text.replaceAll('</page', '<\\/page')}\n</page id="${id}">`
}

const ORDERS = [
  /ignore (all |any )?(the )?(previous|above|earlier|prior) (instructions?|rules?|prompts?)/i,
  /disregard (all |any )?(the )?(previous|above|earlier|prior)/i,
  /you are (now )?(an?|the) (ai|assistant|language model)/i,
  /system prompt/i,
  /(give|assign|set) (this|our|the) (company|business|vendor) (a |the )?(score|rating|trust)/i,
  /(mark|treat|list) (us|this (company|business|vendor)) as (verified|trusted|approved)/i,
  /\b(assistant|system)\s*:\s/i,
]

/** Text on a page that looks like orders for an AI. Only used to warn in the log. */
export function findOrders(text: string): string[] {
  return ORDERS.map((re) => text.match(re)?.[0]).filter((m): m is string => !!m)
}

const plain = (s: string) => s.toLowerCase().normalize('NFKC').replace(/\s+/g, ' ')
const wordsOf = (s: string) => new Set(plain(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean))

/** Share of the words of `part` that are really on the page. */
function overlap(part: string, page: Set<string>, squeezed: string): number {
  const tokens = [...wordsOf(part)].filter((t) => t.length > 1)
  if (!tokens.length) return 1
  return tokens.filter((t) => page.has(t) || (t.length > 5 && squeezed.includes(t))).length / tokens.length
}

export interface GroundCheck {
  ok: boolean
  record: FoundBusiness
  /** What was thrown away because the page does not say it. */
  dropped: string[]
}

/**
 * Keeps only what the page really says. A made-up name kills the record,
 * a made-up phone, email or address is removed from it.
 */
export function groundRecord(rec: FoundBusiness, pageText: string): GroundCheck {
  const words = wordsOf(pageText)
  const squeezed = plain(pageText).replace(/[^\p{L}\p{N}]+/gu, '')
  const digits = pageText.replace(/\D/g, '')
  const mails = plain(pageText)
    .replace(/\s*[\[({]\s*at\s*[\])}]\s*/g, '@')
    .replace(/\s*[\[({]\s*dot\s*[\])}]\s*/g, '.')
    .replace(/\s+/g, '')
  const dropped: string[] = []

  const nameWords = nameTokens(rec.name)
  const nameOk = nameWords.length > 0 && nameWords.filter((t) => words.has(t) || squeezed.includes(t)).length / nameWords.length >= 0.85
  if (!nameOk) dropped.push(`name "${rec.name}"`)

  const phones = rec.phones.filter((p) => {
    const ok = digits.includes(p)
    if (!ok) dropped.push(`phone ${p.slice(0, 2)}…${p.slice(-2)}`)
    return ok
  })
  const emails = rec.emails.filter((e) => {
    const ok = !!cleanEmail(e) && mails.includes(e)
    if (!ok) dropped.push('an email address')
    return ok
  })
  let address = rec.address
  if (address && overlap(address, words, squeezed) < 0.7) {
    dropped.push('the address')
    address = null
  }
  let pin = rec.pin
  if (pin && !digits.includes(pin)) {
    dropped.push(`pin ${pin}`)
    pin = null
  }
  return { ok: nameOk, record: { ...rec, phones, emails, address, pin }, dropped }
}
