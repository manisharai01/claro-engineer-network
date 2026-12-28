import { cleanEmail, cleanPhone } from '../../core/match.ts'
import type { FoundBusiness } from '../../shared/types.ts'

/**
 * Reads text a person copied from the PM Surya Ghar portal. The portal does not let programs in,
 * so this part is done by hand and labelled that way. The portal prints one label per line, which
 * plain code reads without mistakes, so no AI is used here.
 */

const LABELS = /^(contact|view|shortlist vendor|select vendor|e-?mail\(s\)|contact number\(s\)|rating|no\.? of installations|total installed capacity.*|load more|filters|state|district|apply|brand name.*|search.*|select brand|website)$/i

export function parsePortalList(text: string, district: string): FoundBusiness[] {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean)
  const out: FoundBusiness[] = []
  let start = 0

  lines.forEach((line, i) => {
    if (!/^no\.? of installations$/i.test(line)) return
    const installs = Number((lines[i + 1] ?? '').replace(/\D/g, ''))
    const block = lines.slice(start, i + 2)
    start = i + 2
    if (!/^\d[\d,]*$/.test(lines[i + 1] ?? '')) return

    // The name stands right above the first label of the card
    const label = block.findIndex((l) => /^(contact|rating)$/i.test(l))
    const name = block[label - 1]
    if (label < 1 || !name || LABELS.test(name) || !/[a-z]{2}/i.test(name)) return

    const after = (re: RegExp) => { const k = block.findIndex((l) => re.test(l)); return k < 0 ? [] : block.slice(k + 1) }
    const rating = after(/^rating$/i)[0] ?? ''
    const count = after(/^rating$/i)[1] ?? ''
    const phones = after(/^contact number\(s\)$/i)[0] ?? ''
    const emails = after(/^e-?mail\(s\)$/i)[0] ?? ''
    const kw = after(/^total installed capacity/i)[0] ?? ''
    const stars = /^([\d.]+)\s*\/\s*5/.exec(rating)
    const people = /\(([\d,]+)\)/.exec(`${rating} ${count}`)

    out.push({
      name,
      phones: phones.split(/[,/]/).map(cleanPhone).filter((p): p is string => !!p),
      emails: emails.split(/[,\s]+/).map(cleanEmail).filter((e): e is string => !!e),
      address: null, pin: null, district: district.toUpperCase(), website: null,
      installs,
      rating: stars ? Number(stars[1]) : null,
      ratingCount: people ? Number(people[1]!.replace(/,/g, '')) : null,
      capacityKw: /^[\d,.]+$/.test(kw) ? Number(kw.replace(/,/g, '')) : null,
      quote: `${name} | ${stars ? `${stars[1]}/5 (${people?.[1] ?? '0'})` : 'No Rating'} | ${installs} installations in ${district.toUpperCase()}`,
    })
  })
  return out
}

export interface Deactivated { name: string; phone: string | null; email: string | null; by: string; date: string; reason: string }

/** The deactivated list: number, name, phone, email, type, by whom, date, reason. */
export function parseDeactivated(text: string): Deactivated[] {
  const cells = text.split(/[\r\n\t]+/).map((c) => c.trim()).filter(Boolean)
  const out: Deactivated[] = []
  cells.forEach((c, i) => {
    if (!/^\d{2}-\d{2}-\d{4}$/.test(c)) return
    const row = cells.slice(Math.max(0, i - 6), i)
    const at = row.findIndex((x) => /^\d{1,5}$/.test(x))
    const [name, phone, email] = row.slice(at + 1)
    if (!name) return
    out.push({ name, phone: cleanPhone(phone ?? ''), email: cleanEmail(email ?? ''), by: row.at(-1) ?? '', date: c, reason: cells[i + 1] ?? '' })
  })
  return out
}
