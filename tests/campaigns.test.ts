import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { learn, nextVersion, type Suggestion } from '../src/server/agents/learner.ts'
import type { Plan } from '../src/server/agents/planner.ts'
import { addTester, approve, board, committedFor, decline, edit, EditForm, forgetMember, givePoints, join, JoinForm, joinView, markOpened, markSent, reject, shownName, type CampaignRow } from '../src/server/campaigns.ts'
import { json, type Db } from '../src/server/db.ts'
import { spent } from '../src/server/llm.ts'
import { deleteEverything, deleteIfDue, retention, setReviewDate } from '../src/server/retention.ts'
import { POLICY } from '../src/shared/policy.ts'
import type { OfferLine } from '../src/shared/types.ts'
import { fakeAi, newDb, systemOf, userOf } from './helpers/fakes.ts'
import { BACK, campaignCall } from './helpers/town.ts'

let db: Db
const plan = { state: 'TELANGANA', districts: ['HANUMAKONDA'], language: 'Telugu' } as Plan
const base = campaignCall().input
const back = fakeAi(() => ({ json: BACK }))
const ctx = () => ({ db, ai: back, runId: 1 })

async function draft(offer: OfferLine[] = [{ item: 'faster_payment', qty: 1 }, { item: 'referral_bonus', qty: 2 }], places = 20, parent: number | null = null): Promise<number> {
  const cost = offer.reduce((n, o) => n + POLICY.offerItems[o.item].unitCost * o.qty, 0)
  // The text names the quick payment only when the offer has it
  const english = offer.some((o) => o.item === 'faster_payment') ? base.english : { ...base.english, first: base.english.first.replace(/ and get paid within[^.]*/, '') }
  return (await db.one<{ id: number }>(
    `INSERT INTO campaigns (run_id, segment_id, parent_id, angle, why_it_fits, offer, places, cost_per_engineer, max_spend, language, texts, back_translation)
     VALUES (1, 1, $1, 'Money arrives faster', 'Because', $2::jsonb, $3, $4, $5, 'Telugu', $6::jsonb, $7::jsonb) RETURNING id`,
    [parent, json(offer), places, cost, cost * places, json({ english, regional: base.regional }), json(BACK)]))!.id
}
const get = async (id: number) => (await db.one<CampaignRow>('SELECT * FROM campaigns WHERE id = $1', [id]))!
const tokenOf = async (id: number) => (await db.one<{ token: string }>('SELECT token FROM testers WHERE id = $1', [id]))!.token
const form = (over: Record<string, unknown> = {}) => JoinForm.parse({
  name: 'Asha Verma', phone: '90000 00077', kind: 'freelancer', district: 'HANUMAKONDA', years: 4, skills: ['rooftop'],
  consent: true, consentText: 'I agree that my data is used for this demo.', showOnBoard: true, ...over,
})
async function tester(campaign: number, name = 'Asha') {
  const id = await addTester(db, campaign, 'Mani', name, true)
  await markSent(db, id, 'Mani')
  return tokenOf(id)
}

beforeAll(async () => { db = await newDb() })
beforeEach(async () => {
  await newDb()
  await db.rows(`INSERT INTO runs (goal, created_by, status, stage, plan) VALUES ('g', 'Mani', 'ready', 'done', $1::jsonb)`, [json(plan)])
  await db.rows(`INSERT INTO segments (run_id, name, rule, reason, position) VALUES (1, 'Busy firms', '{"all":[]}', 'x', 0)`)
})

describe('approval and the money limits', () => {
  it('nothing can be sent before approval', async () => {
    const id = await draft()
    await expect(addTester(db, id, 'Mani', 'Asha', true)).rejects.toThrow('Approve the campaign first')
  })

  it('approving sets the money aside, stopping gives the unused part back', async () => {
    const id = await draft()
    await approve(db, id, 'Mani')
    expect(await get(id)).toMatchObject({ status: 'approved', decided_by: 'Mani' })
    expect(await committedFor(db, 1)).toBe(10_000)
    await join(db, await tester(id), form())
    await reject(db, id, 'Mani', 'Enough')
    expect(await committedFor(db, 1)).toBe(500)
  })

  it('two approvals together cannot pass ₹50,000', async () => {
    const a = await draft(undefined, 60) // ₹30,000
    const b = await draft(undefined, 60)
    const r = await Promise.allSettled([approve(db, a, 'A'), approve(db, b, 'B')])
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
    expect(await committedFor(db, 1)).toBe(30_000)
  })

  it('the database itself refuses to go over a limit, whatever the code does', async () => {
    await db.rows(`INSERT INTO budgets (scope, committed) VALUES ('x', 50000)`)
    await expect(db.rows(`UPDATE budgets SET committed = committed + 1 WHERE scope = 'x'`)).rejects.toMatchObject({ code: '23514' })
    const id = await draft()
    await expect(db.rows('UPDATE campaigns SET cost_per_engineer = 1001, max_spend = 20020 WHERE id = $1', [id])).rejects.toMatchObject({ code: '23514' })
    await expect(db.rows('UPDATE campaigns SET joined = 21 WHERE id = $1', [id])).rejects.toMatchObject({ code: '23514' })
  })

  it('a person cannot save an offer over the limit either', async () => {
    const id = await draft()
    const e = EditForm.parse({ angle: 'Same angle as before', offer: [{ item: 'joining_kit', qty: 1 }, { item: 'referral_bonus', qty: 4 }], places: 5, texts: { english: base.english, regional: base.regional } })
    await expect(edit(ctx(), id, 'Mani', e)).rejects.toThrow('The limit is ₹1,000')
  })

  it('editing an approved campaign makes it a draft again and frees the money', async () => {
    const id = await draft()
    await approve(db, id, 'Mani')
    await edit(ctx(), id, 'Mani', EditForm.parse({ angle: 'A new angle for them', offer: [{ item: 'faster_payment', qty: 1 }], places: 10, texts: { english: base.english, regional: base.regional } }))
    expect(await get(id)).toMatchObject({ status: 'draft', cost_per_engineer: 100, max_spend: 1000 })
    expect(await committedFor(db, 1)).toBe(0)
  })

  it('writes only real changes into the history', async () => {
    const id = await draft()
    const c = await get(id)
    await edit(ctx(), id, 'Mani', EditForm.parse({ angle: c.angle, offer: [...c.offer].reverse(), places: 12, texts: c.texts }))
    const last = await db.one<{ detail: { changed: string[] } }>('SELECT detail FROM campaign_log WHERE campaign_id = $1 ORDER BY id DESC LIMIT 1', [id])
    expect(last!.detail.changed).toEqual([`places: ${c.places} → 12`])
  })

  it('a text with a false promise can be saved but not approved', async () => {
    const id = await draft()
    const texts = { english: { ...base.english, first: base.english.first.replace('Details', 'You will earn ₹50,000 per month. Details') }, regional: base.regional }
    const problems = await edit(ctx(), id, 'Mani', EditForm.parse({ angle: 'Same angle', offer: (await get(id)).offer, places: 20, texts }))
    expect(problems.join(' ')).toContain('promised income')
    await expect(approve(db, id, 'Mani')).rejects.toThrow('Cannot be approved yet')
  })

  it('a text that still promises an item the manager took out cannot be approved', async () => {
    const id = await draft()
    const form = { angle: 'Same angle', places: 20, texts: { english: base.english, regional: base.regional } }
    const problems = await edit(ctx(), id, 'Mani', EditForm.parse({ ...form, offer: [{ item: 'referral_bonus', qty: 2 }] }))
    expect(problems.join(' ')).toContain('"paid within 3 working days", but the offer has no faster payment')
    await expect(approve(db, id, 'Mani')).rejects.toThrow('Cannot be approved yet')
    // The same promise is found when only the regional text makes it
    const plain = { ...base.english, first: base.english.first.replace(/ and get paid within[^.]*/, '') }
    const says = fakeAi(() => ({ json: { ...BACK, first: BACK.first.replace('{link}', 'You are paid in 3 days. {link}') } }))
    const again = await edit({ db, ai: says, runId: 1 }, id, 'Mani', EditForm.parse({ ...form, offer: [{ item: 'referral_bonus', qty: 2 }], texts: { english: plain, regional: { ...base.regional, first: base.regional.first + ' ' } } }))
    expect(again.join(' ')).toContain('Regional message, translated back: It says')
  })

  it('a new version replaces the old one', async () => {
    const one = await draft()
    await approve(db, one, 'Mani')
    const two = await draft([{ item: 'training', qty: 1 }], 10, one)
    await approve(db, two, 'Mani')
    expect((await get(one)).status).toBe('rejected')
    expect(await committedFor(db, 1)).toBe(2000)
  })
})

describe('joining', () => {
  it('needs consent, a real mobile number and no ID number in the name', () => {
    expect(() => form({ consent: false })).toThrow()
    expect(() => form({ phone: '12345' })).toThrow()
    expect(() => form({ name: '1234 5678 9012' })).toThrow()
  })

  it('stops when all places are taken, also when two people join at once', async () => {
    const id = await draft([{ item: 'training', qty: 1 }], 1)
    await approve(db, id, 'Mani')
    const [a, b] = [await tester(id, 'Asha'), await tester(id, 'Ravi')]
    const r = await Promise.allSettled([join(db, a, form()), join(db, b, form({ phone: '9000000078' }))])
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
    expect((await get(id)).joined).toBe(1)
  })

  it('the same number joins only once, and joining twice with one link changes nothing', async () => {
    const id = await draft()
    await approve(db, id, 'Mani')
    const a = await tester(id, 'Asha')
    const code = await join(db, a, form())
    expect(await join(db, a, form())).toBe(code)
    await expect(join(db, await tester(id, 'Ravi'), form())).rejects.toThrow('already joined')
    expect((await get(id)).joined).toBe(1)
  })

  it('the link shows the offer, and closes when the campaign stops', async () => {
    const id = await draft()
    await approve(db, id, 'Mani')
    const t = await tester(id)
    expect(await joinView(db, t)).toMatchObject({ open: true, lang: 'te', name: 'Asha' })
    await reject(db, id, 'Mani', '')
    expect((await joinView(db, t)).open).toBe(false)
    await expect(join(db, t, form())).rejects.toThrow('closed')
  })

  it('at most five testers, and only with their yes', async () => {
    const id = await draft()
    await approve(db, id, 'Mani')
    await expect(addTester(db, id, 'Mani', 'Asha', false)).rejects.toThrow('said yes')
    for (let i = 0; i < 5; i++) await addTester(db, id, 'Mani', `Tester ${'ABCDE'[i]}`, true)
    await expect(addTester(db, id, 'Mani', 'Sixth', true)).rejects.toThrow('At most 5')
  })
})

describe('leaderboard', () => {
  it('shows first name, points and level, never a phone number or people who did not agree', async () => {
    const id = await draft()
    await approve(db, id, 'Mani')
    const asha = await join(db, await tester(id, 'Asha'), form())
    await join(db, await tester(id, 'Ravi'), form({ name: 'Ravi Kumar Naidu', phone: '9000000078', referral: asha, showOnBoard: false }))
    const b = await board(db, asha)
    expect(b.me).toMatchObject({ points: 170, level: 'Silver', rank: 1 })
    expect(b.list).toHaveLength(1)
    expect(b.others).toBe(1)
    expect(JSON.stringify(b)).not.toMatch(/90000|Ravi|Verma/)
    // The consent is for the first name only
    for (const [name, shown] of [['Ravi Kumar Naidu', 'Ravi'], ['K. Ravi Kumar', 'Ravi'], ['K.Ravi', 'Ravi'], ['Om Prakash', 'Om'], ['Asha', 'Asha'], ['కె. రవి కుమార్', 'రవి'], ['K.', 'K']]) expect(shownName(name!), name).toBe(shown)
  })

  it('a wrong code from a friend is said aloud, and takes no place', async () => {
    const id = await draft()
    await approve(db, id, 'Mani')
    const asha = await join(db, await tester(id, 'Asha'), form())
    const ravi = await tester(id, 'Ravi')
    await expect(join(db, ravi, form({ name: 'Ravi', phone: '9000000078', referral: 'ZZZZZZ' }))).rejects.toMatchObject({ key: 'errFriend' })
    expect((await get(id)).joined).toBe(1)
    await join(db, ravi, form({ name: 'Ravi', phone: '9000000078', referral: ` ${asha.slice(0, 3).toLowerCase()} ${asha.slice(3)}` }))
    expect((await board(db, asha)).me.points).toBe(170)
  })

  it('training points are given once', async () => {
    const id = await draft()
    await approve(db, id, 'Mani')
    const code = await join(db, await tester(id), form())
    await givePoints(db, 1, 'training')
    await expect(givePoints(db, 1, 'training')).rejects.toThrow('already')
    expect((await board(db, code)).me.points).toBe(100)
  })

  it('a member can delete everything about themself, and the place is free again', async () => {
    const id = await draft()
    await approve(db, id, 'Mani')
    const code = await join(db, await tester(id), form())
    await forgetMember(db, code)
    expect(await db.rows('SELECT * FROM members')).toHaveLength(0)
    expect(await db.rows('SELECT * FROM points')).toHaveLength(0)
    expect((await get(id)).joined).toBe(0)
    await expect(board(db, code)).rejects.toThrow('does not exist')
  })
})

describe('learning loop', () => {
  async function withResults() {
    const id = await draft()
    await approve(db, id, 'Mani')
    const t = [await tester(id, 'Asha'), await tester(id, 'Ravi'), await tester(id, 'Meena')]
    await join(db, t[0]!, form())
    await markOpened(db, t[1]!)
    await decline(db, t[1]!, 'trust')
    return id
  }
  const good: Suggestion = { change: 'message', what: 'Say in the first line how Claro Energy found them.', because: '1 of 3 people said no because they did not trust the message.' }

  it('counts sent, opened, joined, said no and no reaction', async () => {
    const id = await withResults()
    const r = await learn({ db, ai: fakeAi(() => ({ json: { suggestions: [good] } })), runId: 1 }, id)
    expect(r.results).toEqual({ sent: 3, opened: 2, joined: 1, saidNo: 1, noReaction: 1, reasons: { trust: 1 } })
    expect(r.suggestions).toEqual([good])
  })

  it('who opened the link did get the message, also when nobody noted it as sent', async () => {
    const id = await draft()
    await approve(db, id, 'Mani')
    const open = async (name: string) => tokenOf(await addTester(db, id, 'Mani', name, true))
    await markOpened(db, await open('Asha'))
    await decline(db, await open('Ravi'), 'time')
    await join(db, await open('Meena'), form())
    await open('Kiran')
    const r = await learn({ db, ai: fakeAi(() => ({ json: { suggestions: [good] } })), runId: 1 }, id)
    expect(r.results).toEqual({ sent: 3, opened: 3, joined: 1, saidNo: 1, noReaction: 1, reasons: { time: 1 } })
  })

  it('drops a suggestion that quotes numbers nobody measured', async () => {
    const id = await withResults()
    const bad: Suggestion = { change: 'offer', what: 'Pay more.', because: '78 percent wanted more money.' }
    const r = await learn({ db, ai: fakeAi(() => ({ json: { suggestions: [bad, good] } })), runId: 1 }, id)
    expect(r.suggestions).toEqual([good])
  })

  it('drops a suggestion with an amount that the offer list does not have', async () => {
    const id = await withResults()
    const because = '1 of 3 people said no.'
    const [no, yes]: Suggestion[] = [{ change: 'offer', what: 'Raise the referral bonus to ₹500.', because }, { change: 'offer', what: 'Pay the ₹200 bonus for 3 friends, ₹600 together.', because: because.replace('.', ', and ₹200 is little.') }]
    const ai = fakeAi(() => ({ json: { suggestions: [no, yes] } }))
    const r = await learn({ db, ai, runId: 1 }, id)
    expect(r.suggestions).toEqual([yes])
    expect(systemOf(ai.asked[0]!)).toContain('referral_bonus: Referral bonus, ₹200, up to 4')
    expect(userOf(ai.asked[1]!)).toContain('₹500 is not possible with the offer list')
  })

  it('the next version is a draft that needs approval again', async () => {
    const id = await withResults()
    const ai = fakeAi((p) => (JSON.stringify(p.messages).includes('Language: Telugu') ? { json: BACK } : { json: { angle: 'Trust first', whyItFits: 'One said no.', offer: base.offer, places: 20, english: base.english, regional: base.regional } }))
    const next = await nextVersion({ db, ai, runId: 1 }, plan, id, [good], 'system')
    expect(await get(next)).toMatchObject({ status: 'draft', parent_id: id, angle: 'Trust first' })
    // It gets the campaign in the form of its answer, so it can keep the rest
    expect(userOf(ai.asked[0]!)).toContain('"whyItFits":"Because","offer":[{"qty":1,"item":"faster_payment"}')
  })

  it('shows the AI its own text when a next version needs a correction', async () => {
    const id = await withResults()
    let tries = 0
    const ai = fakeAi((p) => {
      if (JSON.stringify(p.messages).includes('Language: Telugu')) return { json: BACK }
      const first = base.english.first + (tries++ ? '' : ' Hurry, last chance!')
      return { json: { angle: 'Trust first', whyItFits: 'One said no.', offer: base.offer, places: 20, english: { ...base.english, first }, regional: base.regional } }
    })
    const next = await nextVersion({ db, ai, runId: 1 }, plan, id, [good], 'system')
    expect(userOf(ai.asked[1]!)).toMatch(/Your last version:[\s\S]*Hurry, last chance![\s\S]*It was not accepted/)
    expect((await get(next)).texts.english.first).toBe(base.english.first)
  })
})

describe('deleting the data', () => {
  it('deletes 30 days after the review, not a day earlier', async () => {
    await setReviewDate(db, '2027-01-10')
    expect((await retention(db)).deleteOn).toBe('2027-02-09')
    expect(await deleteIfDue(db, new Date('2027-02-08T10:00:00Z'))).toBe(false)
    expect(await deleteIfDue(db, new Date('2027-02-09T10:00:00Z'))).toBe(true)
    expect(await db.rows('SELECT * FROM runs')).toHaveLength(0)
  })
  it('without a review date it deletes 60 days after the first run', async () => {
    const day = (n: number) => new Date(Date.now() + n * 864e5)
    expect(await deleteIfDue(db, day(58))).toBe(false)
    expect(await deleteIfDue(db, day(61))).toBe(true)
  })
  it('does not set the AI limits back to zero', async () => {
    await db.rows("INSERT INTO steps (run_id, agent, action, summary, cost_usd, created_at) VALUES (1, 'scout', 'x', 'today', 0.25, now()), (1, 'scout', 'x', 'last week', 0.5, now() - interval '7 days'), (1, 'scout', 'x', 'long ago', 1, now() - interval '40 days')")
    expect(await spent(db, 1)).toEqual({ run: 1.75, day: 0.25, month: 0.75 })
    await deleteEverything(db)
    expect(await spent(db, 1)).toEqual({ run: 0, day: 0.25, month: 0.75 })
    await deleteEverything(db)
    expect(await spent(db, 1)).toEqual({ run: 0, day: 0.25, month: 0.75 })
    await db.rows("UPDATE settings SET value = jsonb_set(value, '{at}', to_jsonb((now() - interval '31 days')::text)) WHERE key = 'ai_before_deletion'")
    expect(await spent(db, 1)).toEqual({ run: 0, day: 0, month: 0 })
  })
  it('leaves no collected table out', async () => {
    await deleteEverything(db)
    const tables = await db.rows<{ t: string }>("SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('settings', '_local_migrations')")
    for (const { t } of tables) expect((await db.one<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`))!.n, t).toBe(0)
  })
})
