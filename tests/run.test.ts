import { beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '../src/server/db.ts'
import { createRun, work, type RunRow } from '../src/server/runs.ts'
import { sourceByKey } from '../src/server/sources.ts'
import { newDb } from './helpers/fakes.ts'
import { addLookup, PLAN, town, townAi, VENDORS } from './helpers/town.ts'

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

describe('when things go wrong', () => {
  it('a source that is down does not stop the run', async () => {
    await addLookup(db)
    const id = await createRun(db, goal, 'Test', ['tgnpdcl_2020'])
    await work({ db, ai: townAi(), net: town() }, id)
    expect((await run(id)).status).toBe('ready')
    expect((await log()).some((s) => s.status === 'error' && s.summary.includes('could not be opened'))).toBe(true)
  })

  it('a missing hand lookup is noted for a person and the run goes on', async () => {
    const id = await createRun(db, goal, 'Test')
    await work({ db, ai: townAi(), net: town() }, id)
    expect((await run(id)).stage).toBe('done')
    expect((await log()).some((s) => s.action === 'needs a person' && s.summary.includes('PM Surya Ghar vendor list'))).toBe(true)
  })

  it('refuses a goal that is not about solar businesses in the four states', async () => {
    const id = await createRun(db, 'Collect phone numbers of electricians from Facebook', 'Test')
    await work({ db, ai: townAi({ plan: { ...PLAN, ok: false, reason: 'We do not collect private profiles. Ask for solar businesses in a district.' } }), net: town() }, id)
    expect(await run(id)).toMatchObject({ status: 'refused', error: expect.stringContaining('private profiles') })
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

})
