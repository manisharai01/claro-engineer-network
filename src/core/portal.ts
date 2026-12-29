import type { FoundBusiness } from '../shared/types.ts'
import { cleanEmail, cleanPhone } from './match.ts'

/**
 * Reads what a person saved or copied from the PM Surya Ghar portal. The portal does not let programs in,
 * so this part is done by hand and labelled that way. The portal prints a label before every value, which
 * plain code reads without mistakes, so no AI is used here.
 */

const LABELS = /^(contact|view|shortlist vendor|select vendor|e-?mail\(s\)|contact number\(s\)|rating|no\.? of installations|total installed capacity.*|load more|filters|state|district|apply|brand name.*|search.*|select brand|website)$/i

/* ---------- Saved pages ---------- */

const SIGNS: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const readSigns = (s: string) => s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (all, dec, hex, name) =>
  dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : SIGNS[name.toLowerCase()] ?? all)

/** Every piece of text in a part of a page. */
const pieces = (html: string) => html.split(/<[^>]*>/).map((t) => readSigns(t).replace(/\s+/g, ' ').trim()).filter(Boolean)

/** One card in the form that parsePortalList reads. The name of the contact person is left out, nobody needs it here. */
function cardText(card: string[]): string {
  const after = (label: RegExp) => {
    const at = card.findLastIndex((x) => label.test(x))
    const rest = at < 0 ? [] : card.slice(at + 1)
    const end = rest.findIndex((x) => LABELS.test(x))
    return end < 0 ? rest : rest.slice(0, end)
  }
  const number = (label: RegExp) => after(label).find((x) => /^[\d,.]+$/.test(x)) ?? ''
  return [
    card[0]!, 'CONTACT', 'E-MAIL(S)', after(/^e-?mail\(s\)$/i).join(', '), 'CONTACT NUMBER(S)', after(/^contact number\(s\)$/i).join(', '),
    'RATING', ...after(/^rating$/i).slice(0, 2), 'TOTAL INSTALLED CAPACITY (kWp)', number(/^total installed capacity/i), 'NO. OF INSTALLATIONS', number(/^no\.? of installations$/i),
  ].filter(Boolean).join('\n')
}

/** A browser that saves everything in one file (.mhtml) writes it in "quoted-printable". */
const unpacked = (file: string) => !/^Content-Transfer-Encoding: quoted-printable/im.test(file) ? file
  : new TextDecoder().decode(Uint8Array.from(file.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), (c) => c.charCodeAt(0)))

/**
 * The text of a file a person chose. The portal opens one card at a time and its names cannot be selected,
 * so copying the page loses most of it. The page saved with Ctrl+S has every card, also the closed ones.
 */
export function textOfFile(file: string): string {
  if (!/<html\b|^MIME-Version:/im.test(file.slice(0, 5000))) return file
  const html = unpacked(file).replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi, '')
  const cards = html.split(/<p-accordion(?:tab|-panel)\b[^>]*>/i).slice(1).map((c) => pieces(c.split(/<\/p-accordion/i)[0]!)).filter((c) => c.length)
  if (cards.length) return cards.map(cardText).join('\n\n')
  return [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((row) => pieces(row[1]!).join('\n')).join('\n')
}

/* ---------- The lists ---------- */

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
