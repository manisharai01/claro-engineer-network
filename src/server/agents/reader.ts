import * as cheerio from 'cheerio'
import { z } from 'zod'
import { READ_LIST, READ_WEBSITE } from '../../../prompts/reader.ts'
import { fence, findOrders, groundRecord } from '../../core/guard.ts'
import { cleanEmail, cleanPhone, isPlaceholder, nameKey, nameTokens } from '../../core/match.ts'
import type { FoundBusiness } from '../../shared/types.ts'
import { json } from '../db.ts'
import { askJson, inParallel, type Ctx } from '../llm.ts'
import { logStep } from '../log.ts'
import type { Source } from '../sources.ts'
import { assertPublic, hostOf, readPage, type NetOptions, type Page } from '../tools/fetch.ts'
import { districtFor, pinOf } from '../tools/place.ts'
import { CELL_BREAK } from '../tools/pdf.ts'

/** Turns raw page text into clean records. Everything the AI returns is checked against the page. */

const VERSION = 'list-3'

const ListAnswer = z.object({
  businesses: z.array(z.object({
    name: z.string(),
    address: z.string().nullable(),
    phones: z.array(z.string()),
    emails: z.array(z.string()),
  })),
})

/** Pieces of about two pages, cut between pages so that no row is split. */
export function chunksOf(text: string, max = 7000): string[] {
  const pages = text.split(/(?=^\[page \d+\]$)/m).filter((p) => p.trim())
  const out: string[] = []
  for (const p of pages) {
    const last = out.at(-1)
    if (last !== undefined && last.length + p.length <= max) out[out.length - 1] = last + p
    else for (let i = 0; i < p.length; i += max) out.push(p.slice(i, i + max))
  }
  return out
}

const flat = (s: string) => s.replaceAll(CELL_BREAK, ' ').replace(/\s+/g, ' ').trim()

/** Is the whole name in this text? Only letters and digits count, so dots and line breaks do not matter. An email is not a name. */
export function showsName(name: string, text: string): boolean {
  const words = text.replace(/\S*@\S*/g, ' ')
  return [nameKey(words), words.toLowerCase().replace(/[^a-z0-9]+/g, '')].some((t) => t.includes(nameKey(name)))
}

/** "47 | HILLPEAK ENERGIES | …" is row 47 of its table. */
const rowNumber = (line: string) => Number(/^\s*(\d{1,4})\.?\s*\|/.exec(line)?.[1] ?? NaN)

/** The lines of the page that support a record. Picked by code, so it is a real quote. */
export function quoteFor({ name, phones, emails, pin }: Pick<FoundBusiness, 'name' | 'phones' | 'emails' | 'pin'>, text: string): string {
  const words = nameTokens(name)
  const lines = text.split('\n')
  const shown = (t: string) => {
    const digits = t.replace(/\D/g, '')
    const letters = t.toLowerCase().replace(/[\s/]+/g, '')
    return [...phones, pin ?? ''].filter((x) => x && digits.includes(x)).length + emails.filter((e) => letters.includes(e)).length
  }
  // A row can run over a few lines, and such a line can start with a house number. So row 47 ends where row 48 starts.
  const rowAt = (i: number) => {
    const own = rowNumber(lines[i]!)
    const next = lines.slice(i + 1, i + 4).map(rowNumber).findIndex((n) => (Number.isNaN(own) ? !Number.isNaN(n) : n === own + 1))
    return lines.slice(i, next < 0 ? i + 4 : i + 1 + next)
  }
  // The whole name counts more than single words of it: "Enterprises" stands in many rows. Then the row that shows most of the record.
  let best = 0
  let at = -1
  lines.forEach((l, i) => {
    const low = l.toLowerCase().replace(/[^a-z0-9]+/g, ' ')
    const hits = words.filter((w) => low.includes(w)).length
    if (!hits) return
    const points = (showsName(name, l) ? 10_000 : 0) + hits * 100 + shown(rowAt(i).join(' '))
    if (points > best) { best = points; at = i }
  })
  if (at < 0) return ''
  // The quote ends where all facts of the record are shown
  const rows = rowAt(at).map((_, n, row) => flat(row.slice(0, n + 1).join(' / ')))
  const all = rows.at(-1)!
  const row = rows.find((r) => r.length >= 90 && shown(r) === shown(all)) ?? all
  // The lists name a contact person. We look for businesses, so that part is not kept.
  return row.replace(/(?:cont(?:act)?\.?\s*person)[^|/]*/gi, '… ').slice(0, 420).trim()
}

/** Some lists let the name run into the address: "KK ENTERPRISESH.NO 4-5-6" */
const NAME_ENDS = /(?:[HD]\.\s?NO\b|\s(?:[HD]|FLAT|PLOT|SHOP|DOOR|HOUSE)\.?\s?NO\b).*$/i

function clean(rec: { name: string; address: string | null; phones: string[]; emails: string[] }): FoundBusiness {
  const address = rec.address ? flat(rec.address).replace(/^[,\s]+|[,\s]+$/g, '') || null : null
  return {
    name: flat(rec.name).replace(NAME_ENDS, '').replace(/[,.:;\s-]+$/, ''),
    phones: [...new Set(rec.phones.flatMap((p) => p.split(/[\/,&]/)).map(cleanPhone).filter((p): p is string => !!p && !isPlaceholder(p)))],
    emails: [...new Set(rec.emails.flatMap((e) => e.replaceAll(CELL_BREAK, '').split(/[,;&]|\s+(?=\S+@)/)).map(cleanEmail).filter((e): e is string => !!e && !isPlaceholder(e)))],
    address, pin: pinOf(address), district: null, website: null, quote: '',
  }
}

/** Reads a whole vendor list. The same document is read only once, the result is kept. */
export async function readList(ctx: Ctx, source: Source, page: Page, state: string, net: NetOptions = {}): Promise<FoundBusiness[]> {
  const version = `${VERSION}:${ctx.ai.models.fast}`
  const kept = await ctx.db.one<{ records: FoundBusiness[] }>('SELECT records FROM extracts WHERE hash = $1 AND version = $2', [page.hash, version])
  if (kept) {
    await logStep(ctx.db, ctx.runId, { agent: 'reader', action: 'reads a list', url: page.url, summary: `${source.name}: same document as last time, ${kept.records.length} records reused, nothing paid` })
    return kept.records
  }
  await warnAboutOrders(ctx, page.text, page.url)

  const parts = chunksOf(page.text)
  const found: FoundBusiness[][] = parts.map(() => [])
  let made_up = 0
  let trimmed = 0
  let failed = 0
  await inParallel(parts.map((_, i) => i), ctx.ai.parallel, async (i) => {
    const part = parts[i]!
    try {
      const answer = await askJson(ctx, {
        agent: 'reader', action: 'reads a list', tier: 'fast', url: page.url, schema: ListAnswer, maxTokens: 8000,
        system: READ_LIST, user: `List: ${source.name}, part ${i + 1} of ${parts.length}\n${fence(part)}`,
        summary: (a) => `${source.name}, part ${i + 1} of ${parts.length}: ${(a as z.infer<typeof ListAnswer>).businesses.length} records`,
      })
      // Cells are joined for the check, a phone may be cut in two by a line break
      const plain = part.replaceAll(CELL_BREAK, ' ')
      for (const b of answer.businesses) {
        const g = groundRecord(clean(b), plain)
        if (!g.ok) { made_up++; continue }
        if (g.dropped.length) trimmed++
        found[i]!.push({ ...g.record, quote: quoteFor(g.record, part) })
      }
    } catch (e) {
      if ((e as Error).name === 'BudgetError') throw e
      failed++
    }
  })
  const records = found.flat()
  await inParallel(records, 4, async (r) => { r.district = await districtFor(ctx, r.address, r.pin, state, net) })

  await logStep(ctx.db, ctx.runId, {
    agent: 'reader', action: 'checks against the page', url: page.url, status: failed || made_up ? 'warn' : 'ok',
    summary: `${source.name}: ${records.length} records kept. ${made_up} not on the page and thrown away, ${trimmed} with a wrong detail removed${failed ? `, ${failed} of ${parts.length} parts could not be read` : ''}.`,
  })
  if (!failed) await ctx.db.rows('INSERT INTO extracts (hash, version, records) VALUES ($1, $2, $3::jsonb) ON CONFLICT DO NOTHING', [page.hash, version, json(records)])
  return records
}

async function warnAboutOrders(ctx: Ctx, text: string, url: string) {
  const orders = findOrders(text)
  if (orders.length) await logStep(ctx.db, ctx.runId, { agent: 'reader', action: 'safety', status: 'warn', url, summary: `The page has text that tries to instruct an AI ("${orders[0]}"). It is treated as plain data.` })
}

const SiteAnswer = z.object({
  companyName: z.string().nullable(),
  phones: z.array(z.string()),
  emails: z.array(z.string()),
  address: z.string().nullable(),
  doesSolar: z.boolean(),
  services: z.array(z.string()),
})

export interface SiteReport {
  /** The page that shows the phone and the address. The home page is in record.website. */
  url: string
  snapshotId: number
  method: Page['method']
  record: FoundBusiness
  doesSolar: boolean
  services: string[]
  /** The site is built in the browser with JavaScript, so we see its title and no words. What is missing says nothing about the firm. */
  titleOnly: string | null
}

const decoded = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }

/**
 * The words of a web page, without scripts and styles. What a visitor sees counts: a "Call us" link gives its
 * number, but when a number is written on the page, the link behind it is not used. It often still has the
 * number of the website template.
 */
export function pageWords(html: string): { text: string; links: { href: string; label: string }[]; title: string } {
  const $ = cheerio.load(html)
  $('script,style,noscript,svg,iframe').remove()
  const links = $('a[href]').toArray().map((a) => ({ href: $(a).attr('href')!, label: $(a).text().replace(/\s+/g, ' ').trim() }))
  const unseen = links.filter((l) => (/^tel:/i.test(l.href) ? l.label.replace(/\D/g, '').length < 10 : /^mailto:/i.test(l.href) && !l.label.includes('@')))
  const extra = unseen.map((l) => decoded(l.href.replace(/^(tel|mailto):/i, '').split('?')[0]!)).filter((x) => x.includes('@') || cleanPhone(x))
  $('br,p,div,li,tr,h1,h2,h3,h4,h5,section,footer,header').append('\n')
  const text = $('body').text().replace(/[ \t\u00a0]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim()
  return { text: [$('title').text().trim(), text, ...new Set(extra)].join('\n'), links, title: $('title').text().trim() }
}

/** Opens a company website: the first page and its contact page. */
export async function readWebsite(ctx: Ctx, address: string, state: string, net: NetOptions = {}): Promise<SiteReport> {
  const url = /^https?:\/\//i.test(address) ? address : `https://${address}`
  await assertPublic(url, !net.fetcher)
  const key = `web:${hostOf(url)}`
  const home = await readPage(ctx, key, url, net)
  const first = pageWords(home.text)
  let more: { page: Page; text: string } | null = null
  const contact = first.links.find((l) => /contact|reach us/i.test(l.label + ' ' + l.href) && !/^(tel|mailto|javascript|#)/i.test(l.href))
  if (contact) {
    const to = new URL(contact.href, home.url).href
    if (hostOf(to) === hostOf(url) && to.split('#')[0] !== url.split('#')[0]) {
      const page = await readPage(ctx, key, to.split('#')[0]!, net).catch(() => null)
      if (page) more = { page, text: pageWords(page.text).text }
    }
  }
  const text = more ? `${first.text}\n${more.text}` : first.text
  const titleOnly = !more && first.text.slice(first.title.length).trim().length < 40 ? first.title || hostOf(url) : null
  await warnAboutOrders(ctx, text, url)
  // The start of a page says who it is, the end of it has the address and phone
  const shown = text.length > 12_000 ? `${text.slice(0, 7000)}\n[...]\n${text.slice(-5000)}` : text
  const a = await askJson(ctx, {
    agent: 'reader', action: 'reads a website', tier: 'fast', url, schema: SiteAnswer, maxTokens: 3000,
    system: READ_WEBSITE, user: `Website: ${hostOf(url)}\n${fence(shown)}`,
    summary: (x) => { const s = x as z.infer<typeof SiteAnswer>; return `${hostOf(url)}: ${s.companyName ?? 'no company name'}, ${s.doesSolar ? 'does solar work' : 'says nothing about solar'}` },
  })
  const rec = clean({ name: a.companyName ?? first.title ?? hostOf(url), address: a.address, phones: a.phones, emails: a.emails })
  if (titleOnly) await logStep(ctx.db, ctx.runId, { agent: 'reader', action: 'reads a website', status: 'warn', url, summary: `${hostOf(url)} shows our program only its title, the rest is built in the browser with JavaScript. A person has to open it.` })
  const g = groundRecord(rec, text)
  const record = g.ok ? g.record : { ...g.record, name: first.title || hostOf(url) }
  record.district = await districtFor(ctx, record.address, record.pin, state, net)
  record.website = url
  record.quote = [record.name, record.address, record.phones.length ? `phone ${record.phones.join(', ')}` : null].filter(Boolean).join(' | ').slice(0, 420)
  // Who opens the proof has to find the facts there, and many firms have their phone only on the contact page
  const shows = (t: string) => {
    const digits = t.replace(/\D/g, '')
    return record.phones.filter((p) => digits.includes(p)).length + record.emails.filter((e) => t.toLowerCase().includes(e)).length + (record.pin && digits.includes(record.pin) ? 1 : 0)
  }
  const proof = more && shows(more.text) > shows(first.text) ? more.page : home
  return { url: proof === home ? url : proof.url, snapshotId: proof.snapshotId, method: proof.method, record, doesSolar: a.doesSolar, services: a.services.slice(0, 5), titleOnly }
}
