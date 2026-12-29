import { ANALYST } from '../../prompts/analyst.ts'
import { BACK_TRANSLATE } from '../../prompts/campaign.ts'
import { LEARNER } from '../../prompts/learner.ts'
import { PLANNER } from '../../prompts/planner.ts'
import { READ_LIST, READ_WEBSITE } from '../../prompts/reader.ts'
import { SCOUT } from '../../prompts/scout.ts'
import type { Db } from '../../src/server/db.ts'
import { sourceByKey } from '../../src/server/sources.ts'
import { fakeAi, fakeWeb, lastResults, systemOf, userOf, type Script } from './fakes.ts'

/** A small invented town: vendors, lists, a register and websites, plus an AI that plays its part. */

interface Vendor { name: string; phone: string; email: string; installs: number; rating: number; count: number; street: string; pin: string; list?: boolean; older?: boolean; register?: boolean }
const v = (i: number, name: string, installs: number, over: Partial<Vendor> = {}): Vendor => ({
  name, phone: `90000000${10 + i}`, email: `${name.toLowerCase().replace(/\W+/g, '')}@gmail.com`, installs, rating: 4.7, count: installs * 3,
  street: `${i}-1-${i * 7} Market Road`, pin: '506001', ...over,
})
export const VENDORS: Vendor[] = [
  v(1, 'Hillpeak Energies', 420, { list: true, older: true, register: true, email: 'info@hillpeak.in' }),
  v(2, 'Lotus Bay Solar', 230, { list: true, register: true }),
  v(3, 'Copper Kite Power Solutions', 160, { list: true, older: true }),
  v(4, 'Banyan Roof Solar', 120, { list: true, register: true }),
  v(5, 'Silver Heron Energies', 90, { list: true, register: true }),
  v(6, 'Morning Tide Solar Systems', 64, { list: true, register: true }),
  v(7, 'Granite Leaf Renewables', 55, { list: true, register: true }),
  v(8, 'Quiet Harbour Solar', 52, { list: true, register: true }),
  v(9, 'Paper Crane Energy', 14, { register: true, count: 9 }),
  v(10, 'Tall Cedar Solar', 8, { count: 4 }),
]

export const portalText = (vendors = VENDORS) => vendors.map((x) => `${x.name}
CONTACT
E-MAIL(S)
${x.email}
CONTACT NUMBER(S)
${x.phone}
RATING
${x.rating}/5
(${x.count})
TOTAL INSTALLED CAPACITY (kWp)
${x.installs * 3}
NO. OF INSTALLATIONS
${x.installs}`).join('\n')

const row = (x: Vendor, i: number) => `${i + 1} | ${x.name} | ${x.street}, Hanumakonda ${x.pin} | ${x.phone} | ${x.email}`
const listPage = (xs: Vendor[]) => `[page 1]\n${xs.map(row).join('\n')}`

const register = (xs: Vendor[]) => `<form><input type="hidden" name="__VIEWSTATE" value="x">
<select name="ctl00$ContentPlaceHolder1$ddlPState"><option value="0">ALL</option><option value="36">31. TELANGANA / तेलंगाना</option></select>
<select name="ctl00$ContentPlaceHolder1$ddlPDistrict"><option value="0">ALL</option><option value="720">HANUMAKONDA</option><option value="721">WARANGAL</option></select>
<table><tr><td>56291</td><td>Activities of food service contractors</td><td><a href="SearchRegDetail.aspx?cod=56291&ty=2&si=36&di=720">3476</a></td></tr><tr><td>35105</td><td>Electric power generation using solar energy</td><td><a href="SearchRegDetail.aspx?cod=35105&ty=2&si=36&di=720">${xs.length + 1}</a></td></tr></table></form>`
const registerRows = (xs: Vendor[]) => `<table id="example1"><tr><th>S.No</th><th>Enterprise Name</th><th>Address</th><th>District</th><th>PIN</th><th>Social Category</th><th>Gender</th></tr>
${[...xs.map((x) => [x.name.toUpperCase(), `${x.street.toUpperCase()}`, 'HANUMAKONDA', x.pin]), ['RAMESH KOTHAPALLI', '9-9-9 HOME STREET', 'HANUMAKONDA', '506001']]
  .map((c, i) => `<tr><td>${i + 1}</td>${c.map((y) => `<td>${y}</td>`).join('')}<td>SECRET-CATEGORY</td><td>SECRET-GENDER</td></tr>`).join('')}</table>`

export const town = (over: Parameters<typeof fakeWeb>[0] = {}) => fakeWeb({
  [sourceByKey('tgredco_2023')!.url]: listPage(VENDORS.filter((x) => x.list)),
  [sourceByKey('tgnpdcl_2020')!.url]: listPage(VENDORS.filter((x) => x.older)),
  'https://udyamregistration.gov.in/searchregistration.aspx': register(VENDORS.filter((x) => x.register)),
  'https://udyamregistration.gov.in/SearchRegDetail.aspx': registerRows(VENDORS.filter((x) => x.register)),
  'https://api.postalpincode.in/': JSON.stringify([{ Status: 'Success', PostOffice: [{ District: 'Warangal', State: 'Telangana' }] }]),
  'https://hillpeak.in/robots.txt': 404,
  'https://hillpeak.in': `<title>Hillpeak Energies</title><body>${'Rooftop solar in Hanumakonda. '.repeat(6)} 1-1-7 Market Road, Hanumakonda 506001. Call 9000000011</body>`,
  ...over,
})

export async function addLookup(db: Db, text = portalText(), district = 'HANUMAKONDA') {
  await db.rows(`INSERT INTO snapshots (source_key, url, content, hash, method, label, added_by) VALUES ('pmsuryaghar', 'https://pmsuryaghar.gov.in/#/registered-vendors', $1, 'h', 'hand', $2, 'Test')`, [text, `TELANGANA|${district}`])
}

const TELUGU = {
  first: '{name} గారు, నమస్తే. మేము క్లారో ఎనర్జీ (Claro Energy) నుండి రాస్తున్నాము. మీ పేరు సోలార్ విక్రేతల ప్రభుత్వ జాబితాలో ఉంది. మీ జిల్లాలో సోలార్ పనుల జాబితాలో చేరండి. చేరితే పని పూర్తయ్యాక 3 పని దినాల్లో చెల్లింపు. వివరాలు: {link}\nవద్దు అంటే STOP అని పంపండి.',
  followup: '{name} గారు, క్లారో ఎనర్జీ (Claro Energy) నుండి మరోసారి రాస్తున్నాము. ఆసక్తి ఉంటే ఇక్కడ చూడండి: {link}\nవద్దు అంటే STOP అని పంపండి.',
}
const ENGLISH = {
  first: 'Hello {name}, this is Claro Energy. You are on a public list of solar vendors. Join our list for solar jobs in your district and get paid within 3 working days after a job is signed off. Details: {link}\nReply STOP to opt out.',
  followup: 'Hello {name}, Claro Energy again. If you are interested, you can look here: {link}\nReply STOP to opt out.',
}
// The offer for the small firms has other items, so the texts are others too
const ENGLISH_SMALL = {
  first: 'Hello {name}, this is Claro Energy. You are on a public list of solar vendors. Join our list for solar jobs in your district. You get a half-day training on subsidy paperwork and a joining kit. Details: {link}\nReply STOP to opt out.',
  followup: ENGLISH.followup,
}
const TELUGU_SMALL = {
  first: '{name} గారు, నమస్తే. మేము క్లారో ఎనర్జీ (Claro Energy) నుండి రాస్తున్నాము. మీ పేరు సోలార్ విక్రేతల ప్రభుత్వ జాబితాలో ఉంది. మా జాబితాలో చేరితే సగం రోజు శిక్షణ, జాయినింగ్ కిట్ ఇస్తాము. వివరాలు: {link}\nవద్దు అంటే STOP అని పంపండి.',
  followup: TELUGU.followup,
}
export const BACK = { first: 'Hello {name}, we are writing from Claro Energy. Join the list for solar jobs. {link} Send STOP if you do not want this.', followup: 'Hello {name}, writing again from Claro Energy. {link} STOP.' }

export const campaignCall = (over: Record<string, unknown> = {}) => ({
  name: 'save_campaign',
  input: {
    segmentName: 'Busy firms', rule: { all: [{ field: 'installs', op: '>=', value: 100 }] }, segmentReason: 'They finish many jobs here.',
    angle: 'Money arrives faster after each job.', offer: [{ item: 'faster_payment', qty: 1 }, { item: 'referral_bonus', qty: 2 }], places: 20,
    whyItFits: 'These firms already have work. Waiting for money is their problem.', english: ENGLISH, regional: TELUGU, ...over,
  },
})
export const SMALL = { segmentName: 'Growing firms', rule: { all: [{ field: 'installs', op: '<', value: 100 }] }, segmentReason: 'They are new and need a good start.', angle: 'A good start: training and a kit.', whyItFits: 'These firms have finished few jobs. Paperwork and tools are what they lack.', offer: [{ item: 'training', qty: 1 }, { item: 'joining_kit', qty: 1 }], places: 30, english: ENGLISH_SMALL, regional: TELUGU_SMALL }

export const PLAN = {
  ok: true, reason: null, state: 'Telangana', districts: ['Hanamkonda'], count: 8, searchWords: ['solar'],
  sources: [{ key: 'pmsuryaghar', why: 'Shows finished work.' }, { key: 'tgredco_2023', why: 'State list.' }, { key: 'made_up_source', why: 'x' }],
  reliableMeans: 'Known by two official sources with work nearby.', assumptions: [],
}

/** Plays every agent. `over` replaces the answer of one of them. */
export function townAi(over: { plan?: unknown; campaign?: Script; scout?: Script } = {}, tokens?: { in: number; out: number }) {
  let scoutTurn = 0
  let campaignTurn = 0
  return fakeAi((p, n) => {
    const s = systemOf(p)
    const u = userOf(p)
    if (s === PLANNER) return { json: over.plan ?? PLAN }
    if (s === READ_LIST) {
      const rows = u.split('\n').map((l) => l.split(' | ')).filter((c) => c.length === 5)
      return { json: { businesses: rows.map((c) => ({ name: c[1], address: c[2], phones: [c[3]], emails: [c[4]] })) } }
    }
    if (s === READ_WEBSITE) return { json: { companyName: 'Hillpeak Energies', phones: ['9000000011'], emails: [], address: '1-1-7 Market Road, Hanumakonda 506001', doesSolar: true, services: ['Rooftop solar'] } }
    if (s === BACK_TRANSLATE) return { json: BACK }
    if (s === SCOUT) {
      if (over.scout) return over.scout(p, ++scoutTurn)
      const turns = [
        [{ name: 'use_hand_lookup', input: { source: 'pmsuryaghar', district: 'Hanumakonda' } }, { name: 'use_hand_lookup', input: { source: 'pmsg_deactivated', district: 'Hanumakonda' } }],
        [{ name: 'read_list', input: { source: 'tgredco_2023' } }, { name: 'read_list', input: { source: 'tgnpdcl_2020' } }],
        [{ name: 'search_register', input: { district: 'Hanumakonda', word: 'solar' } }],
        [{ name: 'open_register', input: { district: 'Hanumakonda', code: '35105' } }],
      ]
      return { calls: turns[scoutTurn++] ?? [{ name: 'done', input: { note: 'All sources read.' } }] }
    }
    if (s === ANALYST) {
      const last = lastResults(p)
      if (/hillpeak\.in/.test(u) && !last.length) return { calls: [{ name: 'open_website', input: { url: 'hillpeak.in' } }] }
      const site = /hillpeak\.in/.test(u) ? { url: 'https://hillpeak.in', status: 'belongs', reason: 'Same phone.' } : null
      const one = last.some((x) => x.includes('"only_one"'))
      return { calls: [{ name: 'finish', input: { addressAgreement: one ? 'only_one' : 'same', addressReason: 'Same street and pin.', website: site, lookalikes: [], summary: 'Known by more than one source.', openQuestions: [] } }] }
    }
    if (s === LEARNER) {
      const sent = /Results: (\d+) sent/.exec(u)?.[1]
      return { json: { suggestions: [
        { change: 'message', what: 'Say in the first line where Claro Energy found the name.', because: `Of ${sent} people who got it, some did not trust it.` },
        { change: 'offer', what: 'Put the training first, it costs less than the referral bonus.', because: 'The offer was a reason to say no.' },
      ] } }
    }
    if (u.includes('Write the next version')) return { json: { angle: 'Trust first, then faster money.', whyItFits: 'Some testers did not trust the first message.', offer: [{ item: 'faster_payment', qty: 1 }], places: 20, english: ENGLISH, regional: TELUGU } }
    // Campaign manager
    campaignTurn++
    if (over.campaign) return over.campaign(p, campaignTurn)
    return [
      { calls: [{ name: 'try_segment', input: { rule: { all: [{ field: 'installs', op: '>=', value: 100 }] } } }] },
      // First a draft that breaks two rules, the checks have to stop it
      { calls: [campaignCall({ places: 5000, english: { ...ENGLISH, first: ENGLISH.first.replace('Details', 'Hurry, last chance! Details') } })] },
      { calls: [campaignCall()] },
      { calls: [campaignCall(SMALL)] },
      { calls: [{ name: 'done', input: {} }] },
    ][campaignTurn - 1] as ReturnType<Script> ?? { stop: 'end_turn', n }
  }, tokens)
}
