/**
 * Decides when two records are the same business.
 * Rule of thumb: a shared phone or email plus a similar name is proof. The same name alone
 * is proof only when the name says enough. "AB Enterprises" does not.
 */

const LEGAL = new Set(['private', 'pvt', 'limited', 'ltd', 'llp', 'opc', 'pte', 'co', 'company', 'ms', 'p', 'the', 'and'])

const TRADE = new Set(['solar', 'energy', 'energies', 'energys', 'power', 'renewable', 'renewables', 'photovoltaic', 'pv', 'urja', 'surya'])

const GENERIC = new Set([
  ...TRADE,
  'enterprise', 'enterprises', 'traders', 'trading', 'services', 'service', 'solution', 'solutions', 'systems', 'system',
  'technologies', 'technology', 'tech', 'electricals', 'electrical', 'electronics', 'infra', 'agencies', 'agency',
  'associates', 'industries', 'marketing', 'works', 'projects', 'engineering', 'engineers', 'group', 'corporation',
  'green', 'india', 'sri', 'shri', 'sree', 'new',
])

export function nameTokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/\bm\s*[\/.]\s*s\b\.?/g, ' ')
    .replace(/\(.*?\)/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter((t) => t && !LEGAL.has(t))
}

/** Same business name written differently gives the same key. Spaces do not count. */
export const nameKey = (name: string) => nameTokens(name).join('')

/** The part of a name that tells it apart from others: "Lotus Bay" in "Lotus Bay Solar Systems". */
const telling = (name: string) => nameTokens(name).filter((t) => !GENERIC.has(t) && !GENERIC.has(t.replace(/s$/, ''))).join('')

/** True when the name alone cannot tell two businesses apart, for example "AB Enterprises". */
export function isWeakName(name: string): boolean {
  const tokens = nameTokens(name)
  const rest = telling(name)
  const saysTrade = tokens.some((t) => [...TRADE].some((w) => t.includes(w) && w.length > 2))
  return rest.length < 4 && !saysTrade
}

function pairs(s: string): Map<string, number> {
  const m = new Map<string, number>()
  for (let i = 0; i < s.length - 1; i++) {
    const p = s.slice(i, i + 2)
    m.set(p, (m.get(p) ?? 0) + 1)
  }
  return m
}

/** 0 to 1. Share of letter pairs two names have in common. */
export function similarity(a: string, b: string): number {
  const x = nameKey(a)
  const y = nameKey(b)
  if (!x || !y) return 0
  if (x === y) return 1
  const px = pairs(x)
  const py = pairs(y)
  let shared = 0
  for (const [p, n] of px) shared += Math.min(n, py.get(p) ?? 0)
  return (2 * shared) / (x.length - 1 + (y.length - 1))
}

/** Worth a second look: "Solar Energy" and "Solar Energys" are, "AB Enterprises" and "CB Enterprises" are not. */
function looksAlike(a: string, b: string): boolean {
  if (similarity(a, b) < LOOKS_LIKE) return false
  const [short, long] = [telling(a), telling(b)].sort((x, y) => x.length - y.length) as [string, string]
  if (!short || short === long) return true
  return short.length >= 4 && (long.includes(short) || similarity(short, long) >= 0.75)
}

/** Indian numbers to 10 digits. Landlines keep their area code. Returns null when it is not a number. */
export function cleanPhone(raw: string): string | null {
  let d = raw.replace(/\D/g, '')
  // "+47…" is in another country. Website templates leave such numbers behind.
  if (/^\D*\+/.test(raw) && !d.startsWith('91') && !/^[6-9]\d{9}$/.test(d)) return null
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2)
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1)
  if (d.length !== 10) return null
  if (/^(\d)\1{9}$/.test(d)) return null
  return d
}

/** Reads the "name[at]mail[dot]com" style that government sites use. */
export function cleanEmail(raw: string): string | null {
  const e = raw
    .toLowerCase()
    .replace(/\s*[\[({]\s*at\s*[\])}]\s*/g, '@')
    .replace(/\s*[\[({]\s*dot\s*[\])}]\s*/g, '.')
    .replace(/\s+/g, '')
    .replace(/[.,;]+$/, '')
  return /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(e) ? e : null
}

/** Website templates come with these. Two firms with 9876543210 on their site do not share a phone. */
export const isPlaceholder = (contact: string) =>
  /^(?:9876543210|1234567890|0123456789)$/.test(contact) || /@(?:example|domain|yourdomain|yourcompany|yourwebsite|mysite)\.[a-z.]+$/.test(contact)

const FREE_MAIL = new Set([
  'gmail.com', 'yahoo.com', 'yahoo.co.in', 'yahoo.in', 'rediffmail.com', 'hotmail.com', 'outlook.com', 'live.com',
  'icloud.com', 'zoho.com', 'protonmail.com', 'ymail.com', 'aol.com', 'msn.com',
])

/** info@hillpeak.in tells us where the company website should be. A Gmail address does not. */
export function websiteFromEmail(email: string): string | null {
  const domain = email.split('@')[1]
  return domain && !FREE_MAIL.has(domain) ? domain : null
}

export interface Known {
  id: number
  name: string
  phones: string[]
  emails: string[]
  /** Where the business is registered. Null when a source only says where it works. */
  home: string | null
  pin: string | null
}

export type MatchResult =
  | { id: number; by: 'phone' | 'email' | 'name' }
  | { id: null; sharesContactWith: number[]; looksLike: number[] }

/** From this similarity on, a shared phone or email means the same business. */
const SAME_WITH_CONTACT = 0.6
/** From this similarity on, two names look alike enough to ask for a second look. */
const LOOKS_LIKE = 0.88

/** New districts were cut out of old ones, so two names for one place are common. The pin code settles it. */
function couldBeSamePlace(a: Omit<Known, 'id'>, b: Omit<Known, 'id'>): boolean {
  if (!a.home || !b.home || a.home === b.home) return true
  return !!a.pin && !!b.pin && a.pin.slice(0, 3) === b.pin.slice(0, 3)
}

export function findMatch(known: Known[], found: Omit<Known, 'id'>): MatchResult {
  const key = nameKey(found.name)
  const sharesContactWith: number[] = []
  const looksLike: number[] = []

  for (const k of known) {
    const phone = k.phones.some((p) => found.phones.includes(p))
    const email = k.emails.some((e) => found.emails.includes(e))
    if (phone || email) {
      if (similarity(k.name, found.name) >= SAME_WITH_CONTACT) return { id: k.id, by: phone ? 'phone' : 'email' }
      sharesContactWith.push(k.id)
    }
  }
  if (key && !isWeakName(found.name)) {
    const sameName = known.find((k) => nameKey(k.name) === key && couldBeSamePlace(k, found))
    if (sameName) return { id: sameName.id, by: 'name' }
  }

  for (const k of known) {
    if (!sharesContactWith.includes(k.id) && looksAlike(k.name, found.name)) looksLike.push(k.id)
  }
  return { id: null, sharesContactWith, looksLike }
}

const COMPANY_WORDS =
  /\b(pvt|private|ltd|limited|llp|solar|energy|energies|energys|power|enterprise|enterprises|traders|trading|services|service|solutions?|systems?|technologies|technology|tech|electricals?|electronics|infra|agenc(y|ies)|associates|industries|marketing|works|projects|engineering|engineers|group|corporation|constructions?|irrigations?|renewables?|agro|stores?|india|motors?|consultanc(y|ies)|contractors?|company|sons|bros|brothers|centre|center|house|mart|hub|world|zone|urja|green|sun|electro|electric|plumbing|installation|batter(y|ies)|inverters?)\b/i

/**
 * Udyam lists many one-person units under the person's own name. The assignment says individuals
 * join by sign-up only, so a row with no business word in its name is left out and counted.
 */
export const looksLikePersonName = (name: string) => !COMPANY_WORDS.test(name.replace(/[^a-z]+/gi, ' '))
