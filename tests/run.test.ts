import Anthropic from '@anthropic-ai/sdk'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '../src/server/db.ts'
import { approve, reject } from '../src/server/campaigns.ts'
import { createRun, redoCampaigns, work, type RunRow } from '../src/server/runs.ts'
import { sourceByKey } from '../src/server/sources.ts'
import { leadFacts } from '../src/server/store.ts'
import { groupsOf } from '../src/server/agents/campaign.ts'
import { GoalRefused, makePlan } from '../src/server/agents/planner.ts'
import { ANALYST } from '../prompts/analyst.ts'
import { READ_WEBSITE } from '../prompts/reader.ts'
import { fakeAi, newDb, silent, systemOf, userOf, type Script } from './helpers/fakes.ts'
import { addLookup, campaignCall, PLAN, portalText, SMALL, town, townAi, VENDORS } from './helpers/town.ts'

let db: Db
beforeEach(async () => { db = await newDb() })
const run = async (id: number) => (await db.one<RunRow>('SELECT * FROM runs WHERE id = $1', [id]))!
const log = async () => db.rows<{ agent: string; action: string; status: string; summary: string }>('SELECT agent, action, status, summary FROM steps ORDER BY id')
const goal = 'Find 8 reliable solar installers near Hanumakonda and get them to join us.'

describe('one goal from start to finish', () => {
  it('finds, merges, checks and prepares two campaigns, and sends nothing', async () => {
    await addLookup(db)
    const id = await createRun(db, goal, 'Test')
    await work({ db, ai: townAi(), net: town() }, id)
    expect(await run(id)).toMatchObject({ status: 'ready', stage: 'done', error: null })

    // Ten vendors in four sources are still ten businesses, and the person's name is left out
    const businesses = await db.rows<{ name: string }>('SELECT name FROM businesses')
    expect(businesses).toHaveLength(VENDORS.length)
    expect(JSON.stringify(await db.rows('SELECT * FROM evidence'))).not.toMatch(/RAMESH|SECRET/)
    expect(JSON.stringify(await db.rows('SELECT * FROM snapshots'))).not.toMatch(/RAMESH|SECRET/)

    // Every piece of evidence has a link and a quote
    const ev = await db.rows<{ url: string; data: { quote: string }; method: string; source_key: string }>('SELECT url, data, method, source_key FROM evidence')
    expect(ev.every((e) => /^https:\/\//.test(e.url) && e.data.quote.length > 5)).toBe(true)
    expect(ev.filter((e) => e.source_key === 'pmsuryaghar').every((e) => e.method === 'hand')).toBe(true)

    const best = await db.one<{ score: number; verdict: string; chosen: boolean }>(`SELECT l.* FROM leads l JOIN businesses b ON b.id = l.business_id WHERE b.name = 'Hillpeak Energies'`)
    expect(best).toMatchObject({ verdict: 'verified', chosen: true })
    expect(best!.score).toBeGreaterThanOrEqual(90)
    const single = await db.one(`SELECT l.verdict, l.chosen FROM leads l JOIN businesses b ON b.id = l.business_id WHERE b.name = 'Tall Cedar Solar'`)
    expect(single).toEqual({ verdict: 'not_enough_evidence', chosen: false })
    expect((await db.one<{ n: number }>('SELECT count(*)::int AS n FROM leads WHERE chosen'))!.n).toBe(8)

    const campaigns = await db.rows<{ status: string; max_spend: number; back_translation: unknown }>('SELECT status, max_spend, back_translation FROM campaigns')
    expect(campaigns).toHaveLength(2)
    expect(campaigns.every((c) => c.status === 'draft' && c.back_translation)).toBe(true)
    expect(campaigns.reduce((n, c) => n + c.max_spend, 0)).toBeLessThanOrEqual(50_000)
    expect((await log()).some((s) => s.action === 'is stopped by the checks' && /Fake urgency/.test(s.summary) && /₹50,000/.test(s.summary))).toBe(true)

    expect((await db.one<{ n: number }>('SELECT count(*)::int AS n FROM hand_checks'))!.n).toBeGreaterThanOrEqual(25)
    expect(Number((await db.one<{ c: string }>('SELECT sum(cost_usd) AS c FROM steps WHERE run_id = $1', [id]))!.c)).toBeGreaterThan(0)
  })

  it('a second goal for the same place finds nothing new', async () => {
    await addLookup(db)
    for (let i = 0; i < 2; i++) await work({ db, ai: townAi(), net: town() }, await createRun(db, goal, 'Test'))
    expect(await db.rows('SELECT id FROM businesses')).toHaveLength(VENDORS.length)
    const ev = await db.rows<{ n: number }>('SELECT count(*)::int AS n FROM evidence GROUP BY business_id, source_key, fingerprint HAVING count(*) > 1')
    expect(ev).toHaveLength(0)
  })
})

describe('what the program does not leave to the AI', () => {
  it('reads the hand lookup of every district, also when the scout forgets one', async () => {
    await addLookup(db, portalText(VENDORS.slice(0, 5)), 'WARANGAL')
    await addLookup(db, portalText(VENDORS.slice(5)), 'HANUMAKONDA')
    const id = await createRun(db, goal.replace('Hanumakonda', 'Warangal'), 'Test')
    const scout: Script = (_, turn) => ({ calls: [turn === 1 ? { name: 'use_hand_lookup', input: { source: 'pmsuryaghar', district: 'Warangal' } } : { name: 'done', input: { note: 'Enough.' } }] })
    await work({ db, ai: townAi({ plan: { ...PLAN, districts: ['Warangal', 'Hanumakonda'] }, scout }), net: town() }, id)
    const steps = await log()
    expect(steps.find((s) => s.status === 'warn' && s.summary.startsWith('done: Not yet'))!.summary).toMatch(/pmsuryaghar for HANUMAKONDA/)
    expect(steps.filter((s) => s.action === 'uses a hand lookup').map((s) => s.summary).join(' ')).toMatch(/Warangal: 5 vendors.*Hanumakonda: 5 vendors/)
    expect((await db.one<{ n: number }>(`SELECT count(DISTINCT business_id)::int AS n FROM evidence WHERE source_key = 'pmsuryaghar'`))!.n).toBe(VENDORS.length)
  })

  it('opens only solar work in the register, and does it itself when the scout did not', async () => {
    const id = await createRun(db, goal, 'Test')
    const scout: Script = (_, turn) => ({ calls: [turn === 1 ? { name: 'search_register', input: { district: 'Hanumakonda', word: 'contractor' } }
      : turn === 2 ? { name: 'open_register', input: { district: 'Hanumakonda', code: '56291' } } : { name: 'done', input: { note: 'Enough.' } }] })
    const web = town()
    await work({ db, ai: townAi({ scout }), net: web }, id)
    const steps = await log()
    expect(steps.find((s) => s.action === 'searches the register')!.summary).toMatch(/35105 .*1 other kind of work left out/)
    expect(steps.some((s) => s.status === 'warn' && s.summary.startsWith('open_register: Search the register'))).toBe(true)
    expect(web.opened.filter((u) => u.includes('SearchRegDetail')).map((u) => new URL(u).searchParams.get('cod'))).toEqual(['35105'])
    expect((await db.one<{ n: number }>(`SELECT count(*)::int AS n FROM evidence WHERE source_key = 'udyam'`))!.n).toBe(VENDORS.filter((v) => v.register).length)
  })

  it('does not accept the same offer for two groups, or a name that puts firms down', async () => {
    await addLookup(db)
    const id = await createRun(db, goal, 'Test')
    const campaign: Script = (_, turn) => ({ calls: [[campaignCall({ segmentName: 'Unregistered firms' }), campaignCall(), campaignCall({ ...SMALL, offer: [{ item: 'referral_bonus', qty: 2 }, { item: 'faster_payment', qty: 1 }] }), campaignCall(SMALL)][turn - 1] ?? { name: 'done', input: {} }] })
    await work({ db, ai: townAi({ campaign }), net: town() }, id)
    expect((await log()).some((s) => s.status === 'warn' && s.summary.includes('"Busy firms" already has the same offer'))).toBe(true)
    expect((await log()).some((s) => s.status === 'warn' && s.summary.includes('Do not call a business "Unregistered"'))).toBe(true)
    expect((await db.rows<{ name: string }>('SELECT s.name FROM campaigns c JOIN segments s ON s.id = c.segment_id ORDER BY c.id')).map((s) => s.name)).toEqual(['Busy firms', 'Growing firms'])
  })

  it('only lets the analyst open addresses from the entries, and compares the phone itself', async () => {
    await addLookup(db)
    const site = { url: 'https://hillpeak.in', status: 'other_business', reason: 'Another address.' }
    const finish = (over: Record<string, unknown>) => ({ calls: [{ name: 'finish', input: { addressAgreement: 'same', addressReason: 'Same street.', website: null, lookalikes: [{ id: 999, same: 'unclear', reason: 'x' }], summary: 'Known by more than one source.', openQuestions: [], ...over } }] })
    const files: string[] = []
    const base = townAi()
    const create = base.client.create
    const ai = { ...base, client: { create: async (p: Parameters<typeof create>[0]) => {
      if (systemOf(p) !== ANALYST || !/hillpeak\.in/.test(userOf(p))) return create(p)
      files.push(userOf(p))
      const turn = p.messages.filter((m) => m.role === 'assistant').length
      return fakeAi(() => [
        { calls: [{ name: 'open_website', input: { url: 'https://hilpeak.in' } }] }, // one letter is missing
        finish({}), // a known website was not opened
        { calls: [{ name: 'open_website', input: { url: 'www.hillpeak.in' } }] }, // this site exists only without www
        finish({ website: site, summary: 'Over 400 installations.' }), // the site shows the same phone, and 420 was rounded
        finish({ website: { ...site, status: 'unclear' } }), // too careful: name and phone fit
        finish({ website: { ...site, status: 'belongs' } }),
      ][turn] as ReturnType<Script>).client.create(p)
    } } }
    const id = await createRun(db, goal, 'Test')
    await work({ db, ai, net: town() }, id)
    const refused = (await log()).filter((s) => s.agent === 'analyst' && s.action === 'is stopped by the checks').map((s) => s.summary).join('\n')
    expect(refused).toMatch(/"https:\/\/hilpeak\.in" is not in the file/)
    expect(refused).toMatch(/Open hillpeak\.in first/)
    expect(refused).toMatch(/same phone or email as the entries/)
    expect(refused).toMatch(/So it is theirs: "belongs"/)
    expect(refused).toMatch(/not in the file: 400\. Do not round, the file says 420/)
    const lead = await db.one<{ findings: { website: { status: string }; lookalikes: unknown[] } }>(`SELECT l.findings FROM leads l JOIN businesses b ON b.id = l.business_id WHERE b.name = 'Hillpeak Energies'`)
    expect(lead!.findings).toMatchObject({ website: { status: 'belongs' }, lookalikes: [] })
    // The file says itself what can be compared
    expect(files[0]).toMatch(/Addresses to compare: #\d+/)
    expect(files[0]).toContain('No other record has nearly the same name')
  })
})

describe('the website of a business', () => {
  /** Plays the analyst for Hillpeak turn by turn, and gives back what the checks refused and what was saved. */
  async function check(turns: Record<string, unknown>[], pages: Parameters<typeof town>[0], onSite: Record<string, unknown>) {
    await addLookup(db)
    const base = townAi()
    const ai = { ...base, client: { create: async (p: Parameters<typeof base.client.create>[0]) => {
      if (systemOf(p) === READ_WEBSITE) return fakeAi(() => ({ json: { companyName: 'Hillpeak Energies', phones: [], emails: [], address: null, doesSolar: true, services: [], ...onSite } })).client.create(p)
      if (systemOf(p) !== ANALYST || !/hillpeak\.in/.test(userOf(p))) return base.client.create(p)
      const turn = p.messages.filter((m) => m.role === 'assistant').length
      const finish = { addressAgreement: 'same', addressReason: 'Same street.', website: null, lookalikes: [], summary: 'Known by more than one source.', openQuestions: [], ...turns[turn - 1] }
      return fakeAi(() => ({ calls: [turn ? { name: 'finish', input: finish } : { name: 'open_website', input: { url: 'hillpeak.in' } }] })).client.create(p)
    } } }
    await work({ db, ai, net: town(pages) }, await createRun(db, goal, 'Test'))
    // The other businesses of the town have no website, their refusals are about addresses
    const refused = (await log()).filter((s) => s.agent === 'analyst' && s.action === 'is stopped by the checks' && /site/i.test(s.summary)).map((s) => s.summary)
    const lead = (await db.one<{ score: number; verdict: string; findings: { website: Record<string, unknown> | null } }>(`SELECT l.score, l.verdict, l.findings FROM leads l JOIN businesses b ON b.id = l.business_id WHERE b.name = 'Hillpeak Energies'`))!
    return { refused, lead }
  }

  it('one with a brand name is theirs when their email leads there and the phone is the same', async () => {
    const site = { url: 'https://hillpeak.in', status: 'unclear', reason: 'Another name.' }
    const { refused, lead } = await check(
      [{}, { website: site }, { website: { ...site, status: 'belongs' } }],
      { 'https://hillpeak.in': `<title>Sunny Days</title><body>${'Rooftop solar for homes. '.repeat(6)} Call 9000000011</body>` }, { companyName: 'Sunny Days', phones: ['9000000011'] })
    expect(refused).toHaveLength(2)
    expect(refused[0]).toMatch(/You opened hillpeak\.in, and it has to do with this business\. So null does not fit/)
    expect(refused[1]).toMatch(/shows the same phone or email\. So it is theirs: "belongs"/)
    expect(lead.findings.website).toMatchObject({ status: 'belongs' })
  })

  it('one from an earlier goal does not count for this one', async () => {
    await addLookup(db)
    const [first, second] = [await createRun(db, goal, 'Test'), await createRun(db, goal, 'Test')]
    await work({ db, ai: townAi(), net: town() }, first)
    // An earlier goal tried a second address, which was not theirs
    await db.rows(`INSERT INTO evidence (business_id, snapshot_id, source_key, source_name, kind, url, method, matched_by, data, fingerprint)
      SELECT business_id, snapshot_id, 'web:other-firm.in', source_name, kind, 'https://other-firm.in', method, matched_by, data, 'other' FROM evidence WHERE url = 'https://hillpeak.in'`)
    const ai = townAi()
    await work({ db, ai, net: town() }, second)
    const leads = await db.rows<{ score: number; sources: number }>(`SELECT l.score, (l.result->>'sources')::int AS sources FROM leads l JOIN businesses b ON b.id = l.business_id WHERE b.name = 'Hillpeak Energies' ORDER BY l.run_id`)
    expect(leads).toHaveLength(2)
    expect(leads[1]).toEqual(leads[0])
    const files = ai.asked.filter((p) => systemOf(p) === ANALYST).map(userOf).join('\n')
    expect(files).toContain('hillpeak.in')
    expect(files).not.toContain('other-firm.in')
    expect(await db.rows("SELECT id FROM hand_checks WHERE url LIKE '%other-firm.in%'")).toHaveLength(0)
  })

  it('one our program cannot see into is left to a person, not held against the firm', async () => {
    const site = { url: 'https://hillpeak.in', status: 'unclear', reason: 'It shows no phone.' }
    const empty = { 'https://hillpeak.in': '<title>Hillpeak Energies</title><body><noscript>You need to enable JavaScript to run this app.</noscript><div id="root"></div><script src="/main.js"></script></body>' }
    // Their own email address leads there and the name fits, so it is theirs, but nobody may say that it shows no phone
    const { refused, lead } = await check(
      [{ website: { ...site, status: 'belongs' }, summary: 'Known by three sources. The website shows no phone or address.' }, { website: { ...site, status: 'belongs' } }], empty, {})
    expect(refused).toHaveLength(1)
    expect(refused[0]).toMatch(/cannot see into this site, so do not write that it shows no phone/)
    expect(lead.findings.website).toMatchObject({ status: 'belongs', unreadable: true })
    expect(lead.findings.website!.reason).toBe('Our program sees only the title of this site, "Hillpeak Energies". The rest is built in the browser. Please open it and compare the phone and the address.')
    // There is no record of this site that somebody could check by hand, only the finding itself
    const checks = await db.rows<{ kind: string; url: string }>("SELECT kind, url FROM hand_checks WHERE url LIKE '%hillpeak.in%'")
    expect(checks.map((c) => c.kind)).toEqual(['Website'])
  })
})

describe('when things go wrong', () => {
  it('a source that is down does not stop the run', async () => {
    await addLookup(db)
    const id = await createRun(db, goal, 'Test', ['tgnpdcl_2020'])
    await work({ db, ai: townAi(), net: town() }, id)
    expect((await run(id)).status).toBe('ready')
    expect((await log()).some((s) => s.status === 'error' && s.summary.includes('could not be opened'))).toBe(true)
  })

  it('asks a silent site once, not again and again, and tells a person', async () => {
    await addLookup(db)
    const lists = { ...PLAN, sources: ['pmsuryaghar', 'tgredco_2023', 'tgnpdcl_2020'].map((key) => ({ key, why: 'x' })) }
    const again = [{ name: 'read_list', input: { source: 'tgnpdcl_2020' } }]
    // An AI that does not give up, and then wants to finish
    const scout: Script = (_, turn) => ({ calls: [again, again, [{ name: 'read_list', input: { source: 'tgredco_2023' } }], again][turn - 1] ?? [{ name: 'done', input: { note: 'Read what was there.' } }] })
    const net = town({ 'https://tgnpdcl.com/': silent })
    await work({ db, ai: townAi({ plan: lists, scout }), net }, await createRun(db, goal, 'Test'))
    expect(net.opened.filter((u) => u.startsWith('https://tgnpdcl.com/'))).toHaveLength(2) // one try and one more, inside the same call
    const steps = await log()
    expect(steps.filter((s) => s.action === 'needs a person' && /does not answer/.test(s.summary)).map((s) => s.summary)).toEqual(['TGNPDCL empanelled vendors 2020-21 does not answer our server. The goal goes on without it. A person can add the PDF on the Lookups page and start the goal again.'])
    expect(steps.filter((s) => /Not yet: tgnpdcl/.test(s.summary))).toEqual([])
    expect((await db.one<{ n: number }>('SELECT count(*)::int AS n FROM leads WHERE chosen'))!.n).toBe(8)
  })

  it('gives the slow register a second chance, but not more', async () => {
    await addLookup(db)
    let calls = 0
    const net = town({ 'https://udyamregistration.gov.in/': () => { calls++; return silent() } })
    const plan = { ...PLAN, sources: ['pmsuryaghar', 'tgredco_2023', 'udyam'].map((key) => ({ key, why: 'x' })) }
    const search = [1, 2, 3, 4].map(() => ({ name: 'search_register', input: { district: 'Hanumakonda', word: 'solar' } }))
    const scout: Script = (_, turn) => ({ calls: turn === 1 ? search : [{ name: 'done', input: { note: 'The register was silent.' } }] })
    await work({ db, ai: townAi({ plan, scout }), net }, await createRun(db, goal, 'Test'))
    expect(calls).toBe(4) // two calls with two tries each
    expect((await log()).filter((s) => s.action === 'needs a person' && /does not answer/.test(s.summary))).toHaveLength(1)
    expect((await run(1)).status).toBe('ready')
  })

  it('waits a moment when the register is busy', async () => {
    await addLookup(db)
    let asked = 0
    const net = town({ 'https://udyamregistration.gov.in/robots.txt': () => (++asked < 3 ? 503 : 404) })
    await work({ db, ai: townAi(), net }, await createRun(db, goal, 'Test'))
    expect((await log()).filter((s) => /Udyam could not be read/.test(s.summary))).toEqual([])
    expect(await db.rows(`SELECT 1 FROM evidence WHERE source_key = 'udyam'`)).not.toHaveLength(0)
  })

  it('a missing hand lookup is noted for a person and the run goes on', async () => {
    const id = await createRun(db, goal, 'Test')
    await work({ db, ai: townAi(), net: town() }, id)
    expect((await run(id)).stage).toBe('done')
    expect((await log()).some((s) => s.action === 'needs a person' && /PM Surya Ghar vendor list.*no firm can reach "verified"/.test(s.summary))).toBe(true)
    expect(await db.rows(`SELECT 1 FROM leads WHERE verdict = 'verified'`)).toHaveLength(0)
  })

  it('refuses a goal that is not about solar businesses in the four states', async () => {
    const id = await createRun(db, 'Collect phone numbers of electricians from Facebook', 'Test')
    await work({ db, ai: townAi({ plan: { ...PLAN, ok: false, reason: 'We do not collect private profiles. Ask for solar businesses in a district.' } }), net: town() }, id)
    expect(await run(id)).toMatchObject({ status: 'refused', error: expect.stringContaining('private profiles') })
  })

  it('a refusal of a normal goal gets a second look, a second refusal counts', async () => {
    const no = { ...PLAN, ok: false, reason: 'We cannot message businesses.' }
    const wavers = fakeAi((_, n) => ({ json: n === 1 ? no : PLAN }))
    expect((await makePlan({ db, ai: wavers, runId: null }, goal)).districts).toEqual(['HANUMAKONDA'])
    expect(userOf(wavers.asked[1]!)).toContain('We cannot message businesses.')
    const firm = fakeAi(() => ({ json: no }))
    await expect(makePlan({ db, ai: firm, runId: null }, goal)).rejects.toThrow('We cannot message businesses.')
    expect(firm.asked).toHaveLength(2)
  })

  it('takes the districts the goal names and those that belong to them, not other neighbours', async () => {
    const districtsFor = async (text: string, districts: string[]) => (await makePlan({ db, ai: fakeAi(() => ({ json: { ...PLAN, districts } })), runId: null }, text)).districts
    expect(await districtsFor('20 solar installers near Warangal', ['Warangal', 'Hanumakonda', 'Nagarkurnool', 'Narayanpet'])).toEqual(['WARANGAL', 'HANUMAKONDA'])
    expect((await log()).at(-1)!.summary).toContain('Left out Nagarkurnool, Narayanpet')
    expect(await districtsFor('Solar firms in Nizamabad and Karimnagar', ['Nizamabad', 'Karimnagar'])).toEqual(['NIZAMABAD', 'KARIMNAGAR'])
    // A town is not in the list, so the AI has to know where it lies
    expect(await districtsFor('Solar firms around Bodhan', ['Nizamabad'])).toEqual(['NIZAMABAD'])
    await expect(districtsFor('Solar firms in Nizamabad', ['Medak'])).rejects.toBeInstanceOf(GoalRefused)
  })

  it('does not accept a district that does not exist', async () => {
    const id = await createRun(db, 'Find installers in Atlantis', 'Test')
    await work({ db, ai: townAi({ plan: { ...PLAN, districts: ['Atlantis'] } }), net: town() }, id)
    expect((await run(id)).status).toBe('refused')
  })

  it('stops at the spending limit and goes on from the same stage later', async () => {
    await addLookup(db)
    const id = await createRun(db, goal, 'Test')
    // Each call costs a lot here, so the limit is reached in the middle of the run
    await work({ db, ai: townAi({}, { in: 100_000, out: 6_000 }), net: town() }, id)
    const stopped = await run(id)
    expect(stopped).toMatchObject({ status: 'failed', error: expect.stringContaining('AI limit') })
    expect(stopped.stage).not.toBe('done')
    const spent = Number((await db.one<{ c: string }>('SELECT sum(cost_usd) AS c FROM steps'))!.c)
    expect(spent).toBeLessThan(1.6)
    await db.rows('UPDATE steps SET cost_usd = 0')
    await work({ db, ai: townAi(), net: town() }, id)
    expect((await run(id)).status).toBe('ready')
    expect((await log()).filter((s) => s.agent === 'planner' && s.action === 'makes a plan')).toHaveLength(1)
  })

  it('stops at once when the key has no credit, says so, and goes on later', async () => {
    await addLookup(db)
    const id = await createRun(db, goal, 'Test')
    const ai = townAi()
    const answer = ai.client.create
    let failed = 0
    ai.client.create = async (p) => {
      if (systemOf(p) !== ANALYST) return answer(p)
      failed++
      throw Anthropic.APIError.generate(400, { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' } }, undefined, new Headers())
    }
    await work({ db, ai, net: town() }, id)
    const stopped = await run(id)
    expect(stopped.status).toBe('failed')
    expect(stopped.error).toMatch(/^Claude does not accept our calls: "Your credit balance is too low.*Claude Console/)
    expect(failed).toBeLessThanOrEqual(ai.parallel) // not once for every business
    await db.rows(`UPDATE runs SET status = 'queued', error = NULL WHERE id = $1`, [id])
    await work({ db, ai: townAi(), net: town() }, id)
    expect(await run(id)).toMatchObject({ status: 'ready', stage: 'done', error: null })
  })

  it('tells a key problem from a passing one', async () => {
    const id = await createRun(db, goal, 'Test')
    const say = async (status: number, type: string, message: string) => {
      const ai = townAi()
      ai.client.create = async () => { throw Anthropic.APIError.generate(status, { type: 'error', error: { type, message } }, undefined, new Headers()) }
      await db.rows(`UPDATE runs SET status = 'queued', error = NULL WHERE id = $1`, [id])
      await work({ db, ai, net: town() }, id)
      return (await run(id)).error
    }
    expect(await say(401, 'authentication_error', 'API key expired')).toContain('Claude does not accept our calls: "API key expired"')
    expect(await say(402, 'billing_error', 'Payment needed')).toContain('Claude does not accept our calls: "Payment needed"')
    expect(await say(529, 'overloaded_error', 'Overloaded')).toMatch(/^Stopped while working on "plan"/)
  })

  it('keeps the leads and says so when no campaign passes the checks', async () => {
    await addLookup(db)
    const id = await createRun(db, goal, 'Test')
    const pushy: Script = () => ({ calls: [campaignCall({ english: { first: 'Hurry {name}, earn ₹5,000 per day! {link}', followup: 'Last chance {name}! {link}' } })] })
    await work({ db, ai: townAi({ campaign: pushy }), net: town() }, id)
    expect((await run(id)).status).toBe('ready')
    expect((await db.one<{ n: number }>('SELECT count(*)::int AS n FROM campaigns'))!.n).toBe(0)
    expect((await db.one<{ n: number }>('SELECT count(*)::int AS n FROM leads WHERE chosen'))!.n).toBeGreaterThan(0)
    expect((await log()).at(-1)).toMatchObject({ status: 'warn', summary: expect.stringContaining('no new campaign yet') })
  })

  it('a small goal gets one group with one campaign, a tiny one an explanation', async () => {
    await addLookup(db)
    const all = { segmentName: 'Local firms', rule: { all: [{ field: 'installs', op: '>=', value: 1 }] } }
    const find = async (count: number) => {
      const id = await createRun(db, `Find ${count} solar installers near Hanumakonda`, 'Test')
      const ai = townAi({ plan: { ...PLAN, count }, campaign: (_, turn) => ({ calls: [turn === 1 ? campaignCall(all) : { name: 'done', input: {} }] }) })
      await work({ db, ai, net: town() }, id)
      expect((await run(id)).status).toBe('ready')
      return { asked: ai.asked.filter((p) => systemOf(p).startsWith('You plan how Claro Energy invites')).map(userOf), names: await db.rows('SELECT name FROM segments WHERE run_id = $1', [id]) }
    }
    const five = await find(5)
    expect(five.asked[0]).toContain('Make one group of all of them')
    expect(five.names).toEqual([{ name: 'Local firms' }])
    const two = await find(2)
    expect(two).toEqual({ asked: [], names: [] })
    expect((await log()).some((s) => s.summary.startsWith('Only 2 businesses are picked. A campaign needs at least 3.'))).toBe(true)
  })

  it('lets the AI replace its own draft, for example after reading the text back', async () => {
    await addLookup(db)
    const id = await createRun(db, goal, 'Test')
    const campaign: Script = (_, turn) => ({ calls: [[campaignCall(), campaignCall({ places: 9000 }), campaignCall({ angle: 'A clearer text.' }), campaignCall(SMALL)][turn - 1] ?? { name: 'done', input: {} }] })
    await work({ db, ai: townAi({ campaign }), net: town() }, id)
    expect((await log()).some((s) => s.summary.includes('"Busy firms" is not saved, the version from before stays'))).toBe(true)
    expect(await db.rows('SELECT s.name, c.angle FROM campaigns c JOIN segments s ON s.id = c.segment_id ORDER BY c.id')).toEqual([{ name: 'Busy firms', angle: 'A clearer text.' }, { name: 'Growing firms', angle: SMALL.angle }])
    expect(await db.rows('SELECT id FROM segments')).toHaveLength(2)
  })

  it('writes new campaigns only for businesses without an approved one', async () => {
    await addLookup(db)
    const id = await createRun(db, goal, 'Test')
    await work({ db, ai: townAi(), net: town() }, id)
    const groups = async () => groupsOf(db, id, await leadFacts(db, id, (await run(id)).plan!))
    const names = (g?: { members: { name: string }[] }) => g!.members.map((m) => m.name)
    const busy = names((await groups())[0])
    expect(busy.length).toBeGreaterThan(2)
    const first = (await db.one<{ id: number }>('SELECT id FROM campaigns ORDER BY id LIMIT 1'))!.id
    await approve(db, first, 'Mani')

    // The AI wants to invite the same busy firms with the same offer once more
    const again = async () => {
      const ai = townAi({ campaign: (_, turn) => ({ calls: [[campaignCall(), campaignCall(SMALL)][turn - 1] ?? { name: 'done', input: {} }] }) })
      expect(await redoCampaigns(db, id)).toBe(true)
      await work({ db, ai, net: town() }, id)
      return userOf(ai.asked.find((p) => systemOf(p).startsWith('You plan how Claro Energy invites'))!)
    }
    const asked = await again()
    expect(asked).toContain('The manager already approved "Busy firms"')
    for (const n of busy) expect(asked).not.toContain(n)
    expect((await log()).some((s) => /has 0 businesses.*already has the same offer/.test(s.summary))).toBe(true)
    let now = await groups()
    expect(now.map((g) => [g.name, !!g.offer])).toEqual([['Busy firms', true], ['Growing firms', false]])
    expect(names(now[0])).toEqual(busy)

    // Once that campaign is stopped, its businesses are free for a new one
    await reject(db, first, 'Mani', 'We need a better offer')
    expect(await again()).toContain(busy[0])
    now = await groups()
    expect(now.map((g) => g.name)).toEqual(['Busy firms', 'Busy firms', 'Growing firms'])
    expect(names(now[1])).toEqual(busy)
  })

  it('two workers never do the same goal at the same time', async () => {
    await addLookup(db)
    const id = await createRun(db, goal, 'Test')
    await Promise.all([work({ db, ai: townAi(), net: town() }, id), work({ db, ai: townAi(), net: town() }, id)])
    expect((await log()).filter((s) => s.action === 'makes a plan')).toHaveLength(1)
  })

  it('a vendor on the deactivated list is never verified', async () => {
    await addLookup(db)
    await db.rows(`INSERT INTO snapshots (source_key, url, content, hash, method, label) VALUES ('pmsg_deactivated', $1, $2, 'h', 'hand', 'TELANGANA|')`,
      [sourceByKey('pmsg_deactivated')!.url, '1\tHILLPEAK ENERGIES\t9000000011\tinfo@hillpeak.in\tState\tSNA (TELANGANA)\t31-03-2026\tStandard Deactivation'])
    const id = await createRun(db, goal, 'Test')
    await work({ db, ai: townAi(), net: town() }, id)
    const l = await db.one<{ score: number; verdict: string; chosen: boolean }>(`SELECT l.* FROM leads l JOIN businesses b ON b.id = l.business_id WHERE b.name = 'Hillpeak Energies'`)
    expect(l).toMatchObject({ verdict: 'needs_review', chosen: false })
    expect(l!.score).toBeLessThanOrEqual(20)
  })

  it('another vendor with the same name on that list does not harm a business', async () => {
    await addLookup(db)
    await db.rows(`INSERT INTO snapshots (source_key, url, content, hash, method, label) VALUES ('pmsg_deactivated', $1, $2, 'h', 'hand', 'TELANGANA|')`,
      [sourceByKey('pmsg_deactivated')!.url, '1\tHILLPEAK ENERGIES\t9111111111\tother@example.org\tState\tSNA (TELANGANA)\t31-03-2026\tStandard Deactivation'])
    const id = await createRun(db, goal, 'Test')
    await work({ db, ai: townAi(), net: town() }, id)
    const l = await db.one<{ verdict: string; result: { flags: { code: string; serious: boolean }[] } }>(`SELECT l.* FROM leads l JOIN businesses b ON b.id = l.business_id WHERE b.name = 'Hillpeak Energies'`)
    expect(l!.verdict).toBe('verified')
    expect(l!.result.flags).toContainEqual(expect.objectContaining({ code: 'deactivated_namesake', serious: false }))
  })

})
