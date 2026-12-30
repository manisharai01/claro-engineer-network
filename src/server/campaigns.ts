import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { checkOffer, describeOffer, rupees } from '../core/limits.ts'
import { cleanPhone } from '../core/match.ts'
import { DISTRICTS } from '../shared/districts.ts'
import type { JoinError } from '../shared/join-text.ts'
import { POLICY } from '../shared/policy.ts'
import type { CampaignText, Messages, OfferLine } from '../shared/types.ts'
import { budgetScope, langCode, plannedSpend, textProblems, translateBack } from './agents/campaign.ts'
import { isCheckError, isDuplicate, json, type Db, type Query } from './db.ts'
import type { Ctx } from './llm.ts'

/**
 * Everything around a campaign that a person decides: edit, approve, reject, stop, send to testers,
 * join, say no. The money is moved inside one transaction, with the database limits as last guard.
 */

/** A message the person in front of the screen should read. */
export class UserError extends Error {
  status: 400 | 403 | 404 | 409 | 410
  /** The name of the same sentence in TEXT, so that the join page can say it in the language of the member. */
  key?: JoinError
  constructor(message: string, status: 400 | 403 | 404 | 409 | 410 = 400, key?: JoinError) { super(message); this.status = status; this.key = key }
}

export interface CampaignRow {
  id: number; run_id: number; segment_id: number; parent_id: number | null; status: 'draft' | 'approved' | 'rejected'
  angle: string; why_it_fits: string; offer: OfferLine[]; places: number; joined: number
  cost_per_engineer: number; max_spend: number; language: string; texts: CampaignText; back_translation: Messages | null
  decided_by: string | null; decided_at: Date | null; reject_reason: string | null
}
const locked = async (q: Query, id: number) => {
  const c = await q.one<CampaignRow & { state: string }>(
    `SELECT c.*, r.plan->>'state' AS state FROM campaigns c JOIN runs r ON r.id = c.run_id WHERE c.id = $1 FOR UPDATE OF c`, [id])
  if (!c) throw new UserError('This campaign does not exist.', 404)
  return c
}
const note = (q: Query, id: number, who: string, action: string, detail: unknown = null) =>
  q.rows('INSERT INTO campaign_log (campaign_id, who, action, detail) VALUES ($1, $2, $3, $4::jsonb)', [id, who, action, json(detail)])

export async function committedFor(q: Query, runId: number): Promise<number> {
  return (await q.one<{ committed: number }>('SELECT committed FROM budgets WHERE scope = $1', [budgetScope(runId)]))?.committed ?? 0
}

/** Closes an approved campaign. Money for places nobody took goes back into the budget. */
async function close(q: Query, c: CampaignRow, who: string, reason: string) {
  await q.rows('UPDATE budgets SET committed = committed - $2 WHERE scope = $1', [budgetScope(c.run_id), (c.places - c.joined) * c.cost_per_engineer])
  await q.rows(`UPDATE campaigns SET status = 'rejected', reject_reason = $2, decided_by = $3, decided_at = now() WHERE id = $1`, [c.id, reason, who])
  await note(q, c.id, who, 'stopped the campaign', { reason })
}

export async function approve(db: Db, id: number, who: string): Promise<void> {
  try {
    await db.tx(async (q) => {
      const c = await locked(q, id)
      if (c.status !== 'draft') throw new UserError('Only a draft can be approved.', 409)
      if (c.parent_id) {
        const old = await locked(q, c.parent_id)
        if (old.status === 'approved') await close(q, old, who, 'Replaced by a new version')
      }
      const scope = budgetScope(c.run_id)
      await q.rows('INSERT INTO budgets (scope) VALUES ($1) ON CONFLICT DO NOTHING', [scope])
      const { committed } = (await q.one<{ committed: number }>('SELECT committed FROM budgets WHERE scope = $1 FOR UPDATE', [scope]))!
      const money = checkOffer(c.offer, c.places, committed)
      const problems = [...money.errors, ...textProblems(c.texts, langCode(c.state), c.offer, c.back_translation)]
      if (problems.length) throw new UserError(`Cannot be approved yet. ${problems.join(' ')}`)
      await q.rows('UPDATE budgets SET committed = committed + $2 WHERE scope = $1', [scope, money.maxSpend])
      await q.rows(`UPDATE campaigns SET status = 'approved', cost_per_engineer = $2, max_spend = $3, decided_by = $4, decided_at = now(), reject_reason = NULL WHERE id = $1`, [id, money.costPerEngineer, money.maxSpend, who])
      await note(q, id, who, 'approved', { places: c.places, atMost: money.maxSpend })
    })
  } catch (e) {
    if (isCheckError(e)) throw new UserError(`This would go over the limit of ${rupees(POLICY.offer.totalBudget)}.`)
    throw e
  }
}

export async function reject(db: Db, id: number, who: string, reason: string): Promise<void> {
  await db.tx(async (q) => {
    const c = await locked(q, id)
    if (c.status === 'rejected') throw new UserError('This campaign is already closed.', 409)
    if (c.status === 'approved') return close(q, c, who, reason || 'Stopped by the manager')
    await q.rows(`UPDATE campaigns SET status = 'rejected', reject_reason = $2, decided_by = $3, decided_at = now() WHERE id = $1`, [id, reason || null, who])
    await note(q, id, who, 'rejected', { reason })
  })
}

const PLACES = 'Please write the places as a whole number from 1 to 5,000.'
export const EditForm = z.object({
  angle: z.string().trim().min(5, 'Please write the angle in a few words.').max(400),
  offer: z.array(z.object({ item: z.enum(['joining_kit', 'training', 'referral_bonus', 'faster_payment']), qty: z.number().int().min(1).max(10) })),
  places: z.number(PLACES).int(PLACES).min(1, PLACES).max(5000, PLACES),
  texts: z.object({
    english: z.object({ first: z.string(), followup: z.string() }),
    regional: z.object({ first: z.string(), followup: z.string() }),
  }),
})

/** In a fixed order, so that only a real change counts as one. */
const offerWords = (offer: OfferLine[]) => describeOffer([...offer].sort((a, b) => a.item.localeCompare(b.item)))

/** Saves a person's changes. An approved campaign becomes a draft again, because what was approved has changed. */
export async function edit(ctx: Ctx, id: number, who: string, e: z.infer<typeof EditForm>): Promise<string[]> {
  const before = await ctx.db.one<CampaignRow & { state: string }>(`SELECT c.*, r.plan->>'state' AS state FROM campaigns c JOIN runs r ON r.id = c.run_id WHERE c.id = $1`, [id])
  if (!before) throw new UserError('This campaign does not exist.', 404)
  const money = checkOffer(e.offer, e.places, await plannedSpend(ctx.db, before.run_id, id))
  // Money limits are hard. Wording problems may be saved in a draft, but block the approval.
  if (!money.ok) throw new UserError(money.errors.join(' '))
  const sameRegional = json(before.texts.regional) === json(e.texts.regional)
  const back = sameRegional ? before.back_translation : await translateBack(ctx, e.texts.regional, before.language).catch(() => null)

  await ctx.db.tx(async (q) => {
    const c = await locked(q, id)
    if (c.status === 'rejected') throw new UserError('This campaign is closed.', 409)
    if (c.joined > 0) throw new UserError('Someone already joined with this offer, so it cannot change. Make a new version instead.', 409)
    if (c.status === 'approved') await q.rows('UPDATE budgets SET committed = committed - $2 WHERE scope = $1', [budgetScope(c.run_id), c.max_spend])
    await q.rows(
      `UPDATE campaigns SET status = 'draft', decided_by = NULL, decided_at = NULL, angle = $2, offer = $3::jsonb, places = $4, cost_per_engineer = $5, max_spend = $6,
         texts = $7::jsonb, back_translation = $8::jsonb WHERE id = $1`,
      [id, e.angle, json(e.offer), e.places, money.costPerEngineer, money.maxSpend, json(e.texts), json(back)])
    const changed = [
      c.angle !== e.angle && 'angle', offerWords(c.offer) !== offerWords(e.offer) && `offer: ${offerWords(c.offer)} → ${offerWords(e.offer)}`,
      c.places !== e.places && `places: ${c.places} → ${e.places}`, json(c.texts.english) !== json(e.texts.english) && 'English text', !sameRegional && `${c.language} text`,
    ].filter(Boolean)
    await note(q, id, who, c.status === 'approved' ? 'edited, needs approval again' : 'edited', { changed })
  })
  return textProblems(e.texts, langCode(before.state), e.offer, back)
}

/* ---------- Testers ---------- */

const token = (n: number) => randomBytes(n).toString('base64url')

export async function addTester(db: Db, campaignId: number, who: string, label: string, agreed: boolean): Promise<number> {
  if (!agreed) throw new UserError('Only add people who said yes to being a tester.')
  const name = label.trim().slice(0, 40)
  if (name.length < 2) throw new UserError('Please write a name.')
  if (/\d{6}/.test(name)) throw new UserError('Only a first name, please. No phone numbers.')
  return db.tx(async (q) => {
    const c = await locked(q, campaignId)
    if (c.status !== 'approved') throw new UserError('Approve the campaign first. Nothing is sent before that.', 409)
    const n = (await q.one<{ n: number }>('SELECT count(*)::int AS n FROM testers WHERE campaign_id = $1', [campaignId]))!.n
    if (n >= POLICY.testers.maxPerCampaign) throw new UserError(`At most ${POLICY.testers.maxPerCampaign} testers per campaign.`)
    const row = await q.one<{ id: number }>('INSERT INTO testers (campaign_id, label, agreed, token, added_by) VALUES ($1, $2, true, $3, $4) RETURNING id', [campaignId, name, token(9), who])
    await note(q, campaignId, who, 'added a tester', { label: name })
    return row!.id
  })
}

/** Notes that a person sent the message from their own phone. The system itself cannot send anything. */
export async function markSent(db: Db, testerId: number, who: string): Promise<void> {
  const t = await db.one<{ campaign_id: number; label: string }>(
    `UPDATE testers t SET sent_at = COALESCE(sent_at, now()) FROM campaigns c WHERE t.id = $1 AND c.id = t.campaign_id AND c.status = 'approved' RETURNING t.campaign_id, t.label`, [testerId])
  if (!t) throw new UserError('This campaign is not approved.', 409)
  await note(db, t.campaign_id, who, 'sent the message to a tester', { label: t.label })
}

/* ---------- Join page ---------- */

export const SKILLS = ['rooftop', 'ground', 'pumps', 'electrical', 'structure', 'net_metering', 'maintenance', 'sales'] as const
export const REASONS = ['offer', 'trust', 'time', 'other_company', 'page', 'other'] as const

export interface JoinView {
  name: string
  open: boolean
  offer: OfferLine[]
  state: string
  districts: string[]
  district: string
  lang: 'te' | 'hi' | 'mr'
  memberCode: string | null
  declined: boolean
}

export async function joinView(db: Db, tok: string): Promise<JoinView> {
  const t = await db.one<{ label: string; status: string; places: number; joined: number; offer: OfferLine[]; state: string; district: string; code: string | null; declined_at: Date | null }>(
    `SELECT t.label, c.status, c.places, c.joined, c.offer, r.plan->>'state' AS state, r.plan->'districts'->>0 AS district, m.code, t.declined_at
     FROM testers t JOIN campaigns c ON c.id = t.campaign_id JOIN runs r ON r.id = c.run_id LEFT JOIN members m ON m.tester_id = t.id WHERE t.token = $1`, [tok])
  if (!t) throw new UserError('This link does not work any more.', 404)
  return {
    name: t.label, open: t.status === 'approved' && t.joined < t.places,
    offer: t.offer,
    state: t.state, districts: DISTRICTS[t.state] ?? [], district: t.district, lang: langCode(t.state), memberCode: t.code, declined: !!t.declined_at,
  }
}

/** Who has the page open did get the message, also when nobody pressed "Copy message" for it. */
const ARRIVED = 'sent_at = COALESCE(sent_at, now()), opened_at = COALESCE(opened_at, now())'

export const markOpened = (db: Db, tok: string) => db.rows(`UPDATE testers SET ${ARRIVED} WHERE token = $1`, [tok])

const YEARS = 'Please write your years of experience as a whole number from 0 to 60, or leave it empty.'
export const JoinForm = z.object({
  name: z.string().trim().min(2, 'Please write your name.').max(60).regex(/^\D+$/, 'Please write only your name here, no numbers.'),
  phone: z.string().transform((p, c) => {
    const d = cleanPhone(p)
    if (d && /^[6-9]/.test(d)) return d
    c.addIssue({ code: 'custom', message: 'Please write a 10-digit mobile number.' })
    return z.NEVER
  }),
  kind: z.enum(['freelancer', 'contractor', 'agency']),
  district: z.string(),
  years: z.number(YEARS).int(YEARS).min(0, YEARS).max(60, YEARS).nullable(),
  skills: z.array(z.enum(SKILLS)).max(SKILLS.length),
  referral: z.string().trim().max(12).optional(),
  consent: z.literal(true, 'Please agree to the use of your data, or close the page.'),
  consentText: z.string().min(20).max(1200),
  showOnBoard: z.boolean(),
})

export async function join(db: Db, tok: string, f: z.infer<typeof JoinForm>): Promise<string> {
  try {
    return await db.tx(async (q) => {
      const t = await q.one<{ id: number; campaign_id: number }>('SELECT id, campaign_id FROM testers WHERE token = $1 FOR UPDATE', [tok])
      if (!t) throw new UserError('This link does not work any more.', 404)
      const already = await q.one<{ code: string }>('SELECT code FROM members WHERE tester_id = $1', [t.id])
      if (already) return already.code
      const c = await locked(q, t.campaign_id)
      if (c.status !== 'approved') throw new UserError('This offer is closed.', 410, 'closed')
      if (c.joined >= c.places) throw new UserError('All places of this offer are taken.', 410, 'errFull')
      if (!DISTRICTS[c.state]?.includes(f.district)) throw new UserError('Please pick a district from the list.')

      const friend = f.referral ? await q.one<{ id: number }>('SELECT id FROM members WHERE code = $1', [f.referral.replace(/[\s-]/g, '').toUpperCase()]) : null
      // Said aloud, because a typing mistake would cost the friend the points
      if (f.referral && !friend) throw new UserError('We do not know this code. Please check it, or leave the field empty.', 400, 'errFriend')

      await q.rows('UPDATE campaigns SET joined = joined + 1 WHERE id = $1', [c.id])
      const code = Array.from(randomBytes(6), (b) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('')
      const m = (await q.one<{ id: number }>(
        `INSERT INTO members (campaign_id, tester_id, name, phone, state, district, kind, years, skills, show_on_board, consent_text, code, referred_by, reserved)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, $14) RETURNING id`,
        [c.id, t.id, f.name, f.phone, c.state, f.district, f.kind, f.years, json(f.skills), f.showOnBoard, f.consentText, code, friend?.id ?? null, c.cost_per_engineer]))!
      const give = (id: number, reason: string, points: number) => q.rows('INSERT INTO points (member_id, reason, points) VALUES ($1, $2, $3)', [id, reason, points])
      await give(m.id, 'joined', POLICY.points.joined)
      if (f.years !== null && f.skills.length) await give(m.id, 'profile', POLICY.points.profileComplete)
      if (friend) await give(friend.id, 'referral', POLICY.points.referralJoined)
      await q.rows(`UPDATE testers SET joined_at = now(), ${ARRIVED}, declined_at = NULL, decline_reason = NULL WHERE id = $1`, [t.id])
      return code
    })
  } catch (e) {
    if (isDuplicate(e)) throw new UserError('This mobile number has already joined.', 409, 'errUsed')
    if (isCheckError(e)) throw new UserError('All places of this offer are taken.', 410, 'errFull')
    throw e
  }
}

export async function decline(db: Db, tok: string, reason: (typeof REASONS)[number]): Promise<void> {
  const t = await db.one(`UPDATE testers SET declined_at = now(), ${ARRIVED}, decline_reason = $2 WHERE token = $1 AND joined_at IS NULL RETURNING id`, [tok, reason])
  if (!t) throw new UserError('This link does not work any more.', 404)
}

/* ---------- Leaderboard ---------- */

/** The consent is for the first name only. "Ravi Kumar" and "K. Ravi Kumar" are both shown as "Ravi". */
export function shownName(name: string): string {
  const words = name.split(/[\s.]+/).filter(Boolean)
  return words.find((w) => (w.match(/\p{L}/gu)?.length ?? 0) > 1) ?? words[0] ?? name
}
export const levelOf = (points: number) => POLICY.levels.find((l) => points >= l.from)!

export interface Board {
  district: string
  me: { rank: number; name: string; points: number; level: string; benefit: string; next: { name: string; missing: number } | null; shown: boolean; code: string; offer: OfferLine[] }
  others: number
  list: { rank: number; name: string; points: number; level: string; benefit: string; me: boolean }[]
  lang: 'te' | 'hi' | 'mr'
}

/** Only first name and initial, points and level. No phone, no address, and only people who agreed to be shown. */
export async function board(db: Db, code: string): Promise<Board> {
  const me = await db.one<{ id: number; state: string; district: string; show_on_board: boolean; offer: OfferLine[] }>(
    'SELECT m.id, m.state, m.district, m.show_on_board, c.offer FROM members m JOIN campaigns c ON c.id = m.campaign_id WHERE m.code = $1', [code.toUpperCase()])
  if (!me) throw new UserError('This page does not exist.', 404)
  const all = await db.rows<{ id: number; name: string; show_on_board: boolean; points: number }>(
    `SELECT m.id, m.name, m.show_on_board, COALESCE(SUM(p.points), 0)::int AS points FROM members m LEFT JOIN points p ON p.member_id = m.id
     WHERE m.state = $1 AND m.district = $2 GROUP BY m.id ORDER BY points DESC, m.id`, [me.state, me.district])
  const ranked = all.map((m) => ({ ...m, rank: all.filter((x) => x.points > m.points).length + 1, level: levelOf(m.points) }))
  const mine = ranked.find((m) => m.id === me.id)!
  const next = [...POLICY.levels].reverse().find((l) => l.from > mine.points)
  return {
    district: me.district, lang: langCode(me.state), others: ranked.filter((m) => !m.show_on_board && m.id !== me.id).length,
    me: { rank: mine.rank, name: shownName(mine.name), points: mine.points, level: mine.level.name, benefit: mine.level.benefit, next: next ? { name: next.name, missing: next.from - mine.points } : null, shown: me.show_on_board, code: code.toUpperCase(), offer: me.offer },
    list: ranked.filter((m) => m.show_on_board || m.id === me.id).slice(0, 50).map((m) => ({ rank: m.rank, name: shownName(m.name), points: m.points, level: m.level.name, benefit: m.level.benefit, me: m.id === me.id })),
  }
}

/** A member takes back the consent: everything about them is deleted at once. */
export async function forgetMember(db: Db, code: string): Promise<void> {
  await db.tx(async (q) => {
    const m = await q.one<{ id: number; tester_id: number; campaign_id: number; reserved: number }>('DELETE FROM members WHERE code = $1 RETURNING id, tester_id, campaign_id, reserved', [code.toUpperCase()])
    if (!m) throw new UserError('This page does not exist.', 404)
    const c = await locked(q, m.campaign_id)
    await q.rows('UPDATE campaigns SET joined = joined - 1 WHERE id = $1', [c.id])
    // A closed campaign has already given back the money of its free places, this one is free now too
    if (c.status === 'rejected') await q.rows('UPDATE budgets SET committed = committed - $2 WHERE scope = $1', [budgetScope(c.run_id), m.reserved])
    await q.rows(`UPDATE testers SET joined_at = NULL, declined_at = now(), decline_reason = 'left' WHERE id = $1`, [m.tester_id])
  })
}

export async function givePoints(db: Db, memberId: number, reason: 'training'): Promise<void> {
  const given = await db.one("INSERT INTO points (member_id, reason, points) VALUES ($1, $2, $3) ON CONFLICT (member_id, reason) WHERE reason <> 'referral' DO NOTHING RETURNING id", [memberId, reason, POLICY.points.trainingDone])
  if (!given) throw new UserError('These points were already given.', 409)
}
