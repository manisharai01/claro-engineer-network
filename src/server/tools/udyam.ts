import * as cheerio from 'cheerio'
import type { FoundBusiness } from '../../shared/types.ts'
import { looksLikePersonName } from '../../core/match.ts'
import { assertRobots, NO_ANSWER, NotAllowed, politeFetch, reasonOf, SourceDown, type NetOptions } from './fetch.ts'

/**
 * Reads the public search of the Udyam business register. No login and no CAPTCHA.
 * The register also shows the owner's social category and gender. Those two columns are
 * dropped right here, before anything is saved or shown to an AI.
 */

const PAGE = 'https://udyamregistration.gov.in/searchregistration.aspx'
const F = 'ctl00$ContentPlaceHolder1$'

export interface RegisterCode {
  code: string
  what: string
  count: number
  url: string
}

type Form = Record<string, string>

function readForm(html: string): { $: cheerio.CheerioAPI; hidden: Form } {
  const $ = cheerio.load(html)
  const hidden: Form = {}
  $('input[type=hidden]').each((_, el) => { const n = $(el).attr('name'); if (n) hidden[n] = $(el).attr('value') ?? '' })
  return { $, hidden }
}

const options = ($: cheerio.CheerioAPI, name: string) =>
  $(`select[name="${F}${name}"] option`).toArray()
    // The page writes "31. TELANGANA / तेलंगाना"
    .map((o) => ({ id: $(o).attr('value') ?? '', name: $(o).text().replace(/^\s*\d+\s*\.\s*/, '').split('/')[0]!.trim().toUpperCase() }))
    .filter((o) => /^\d+$/.test(o.id) && o.id !== '0')

/** The register is an old-style form: every step needs the hidden fields and cookie of the step before. */
class Session {
  private cookie = ''
  private hidden: Form = {}
  $!: cheerio.CheerioAPI
  private net: NetOptions
  constructor(net: NetOptions) { this.net = net }

  async step(fields?: Form) {
    let last = ''
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, (this.net.pauseMs ?? 1500) * attempt))
      try {
        await assertRobots(PAGE, this.net)
        const res = await politeFetch(PAGE, fields
          ? { method: 'POST', body: new URLSearchParams({ ...this.hidden, ...fields }).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: this.cookie } }
          : {}, this.net)
        if (!res.ok) throw new Error(`the site answered ${res.status}`)
        const set = res.headers.getSetCookie?.() ?? []
        if (set.length) this.cookie = set.map((c) => c.split(';')[0]).join('; ')
        const { $, hidden } = readForm(await res.text())
        this.$ = $
        this.hidden = hidden
        return
      } catch (e) {
        if (e instanceof NotAllowed) throw e
        last = reasonOf(e)
        // This register is slow at times, so silence gets a second try. "The site answered 503" often passes after a moment.
        if (last === NO_ANSWER ? attempt : e instanceof SourceDown && !last.startsWith('the site answered')) break
      }
    }
    throw new SourceDown(`Udyam could not be read: ${last}`)
  }
}

async function openState(state: string, net: NetOptions) {
  const s = new Session(net)
  await s.step()
  const st = options(s.$, 'ddlPState').find((o) => o.name === state.toUpperCase())
  if (!st) throw new Error(`Udyam has no state called ${state}`)
  await s.step({ __EVENTTARGET: F + 'ddlPState', [F + 'ddlPState']: st.id, [F + 'rblType']: '2' })
  return { s, stateId: st.id, districts: options(s.$, 'ddlPDistrict') }
}

/** The official district names of a state, as the register spells them today. */
export async function districtsOf(state: string, net: NetOptions = {}): Promise<string[]> {
  return (await openState(state, net)).districts.map((d) => d.name)
}

/** Which kinds of registered work contain this word in this district, and how many businesses each has. */
export async function searchRegister(state: string, district: string, word: string, net: NetOptions = {}): Promise<RegisterCode[]> {
  const { s, stateId, districts } = await openState(state, net)
  const d = districts.find((o) => o.name === district.toUpperCase())
  if (!d) throw new Error(`Udyam has no district called ${district} in ${state}. It knows: ${districts.map((x) => x.name).join(', ')}`)
  await s.step({
    __EVENTTARGET: '', [F + 'ddlPState']: stateId, [F + 'ddlPDistrict']: d.id, [F + 'rblType']: '2',
    [F + 'txtsearchNic']: word, [F + 'btnSearch']: 'Search',
  })
  return parseCodes(s.$.html())
}

export function parseCodes(html: string): RegisterCode[] {
  const $ = cheerio.load(html)
  const out: RegisterCode[] = []
  $('a[href*="SearchRegDetail.aspx"]').each((_, a) => {
    const href = $(a).attr('href')!
    const code = new URLSearchParams(href.split('?')[1]).get('cod')
    const cells = $(a).closest('tr').find('td').toArray().map((td) => $(td).text().replace(/\s+/g, ' ').trim())
    const count = Number($(a).text().replace(/\D/g, ''))
    if (!code || !count || out.some((o) => o.code === code)) return
    const what = cells.filter((c) => /[a-z]{4}/i.test(c)).sort((x, y) => y.length - x.length)[0] ?? ''
    out.push({ code, what: what.replace(/^\d+\s*-?\s*/, ''), count, url: new URL(href, PAGE).href })
  })
  return out
}

const SIGN: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ' }
/** The register writes some signs twice in code, so "SUN &amp; SONS" is still there after reading the page. */
export const decoded = (s: string) => s.replace(/&(amp|lt|gt|quot|apos|#39|nbsp);/g, (_, k: string) => SIGN[k]!)

/** Reads the list behind one kind of work. The address of this page is a plain link anyone can open. */
export function parseRegisterPage(html: string): { records: FoundBusiness[]; personNames: number; total: number } {
  const $ = cheerio.load(html)
  const table = $('#example1').length ? $('#example1') : $('table').last()
  const head = table.find('tr').first().find('th,td').toArray().map((c) => $(c).text().trim().toLowerCase())
  const at = (name: string) => head.findIndex((h) => h.includes(name))
  const [iName, iAddr, iDist, iPin] = [at('enterprise'), at('address'), at('district'), at('pin')]
  const records: FoundBusiness[] = []
  let personNames = 0
  let total = 0
  table.find('tr').slice(1).each((_, tr) => {
    const c = $(tr).find('td').toArray().map((td) => decoded($(td).text()).replace(/\s+/g, ' ').trim())
    const name = c[iName]
    if (!name) return
    total++
    if (looksLikePersonName(name)) { personNames++; return }
    const address = (c[iAddr] ?? '').replace(/(,\s*-)+\s*,?/g, ', ').replace(/\s+,/g, ',').replace(/^[,\s-]+|[,\s-]+$/g, '')
    const pin = /^\d{6}$/.test(c[iPin] ?? '') ? c[iPin]! : null
    const district = c[iDist] || null
    records.push({ name, phones: [], emails: [], address: address || null, pin, district, website: null, quote: [name, address, district, pin].filter(Boolean).join(' | ') })
  })
  return { records, personNames, total }
}
