import { z } from 'zod'
import { BACK_TRANSLATE, campaignPrompt } from '../../../prompts/campaign.ts'
import { checkOffer, describeOffer, maxMembersFor, rupees } from '../../core/limits.ts'
import { lintClaims, lintMessage, lintPromises } from '../../core/lint.ts'
import { assignSegments, ruleErrors, ruleInWords } from '../../core/segment.ts'
import { LANGUAGE_BY_STATE, POLICY } from '../../shared/policy.ts'
import { listOf, type CampaignText, type LeadFacts, type Messages, type OfferLine, type SegmentRule } from '../../shared/types.ts'
import { json, type Query } from '../db.ts'
import { askJson, runAgent, tool, type Ctx } from '../llm.ts'
import { logStep } from '../log.ts'
import { leadFacts } from '../store.ts'
import type { Plan } from './planner.ts'

const Rule = z.object({
  all: z.array(z.object({
    field: z.enum(['installs', 'rating', 'ratingCount', 'score', 'sources', 'hasWebsite', 'stateListed', 'localAddress', 'company']),
    op: z.enum(['>=', '<=', '>', '<', '==']),
    value: z.union([z.number(), z.boolean()]),
  })),
})
const Offer = z.array(z.object({ item: z.enum(['joining_kit', 'training', 'referral_bonus', 'faster_payment']), qty: z.number().int() }))
const Text = z.object({ first: z.string(), followup: z.string() })

export const budgetScope = (runId: number) => (POLICY.offer.budgetScope === 'goal' ? `goal:${runId}` : 'all')

/** Money that other campaigns of the same pot have taken or would take when approved. */
export async function plannedSpend(q: Query, runId: number, exceptId: number | null = null): Promise<number> {
  const r = await q.one<{ n: number }>(
    `SELECT COALESCE(SUM(max_spend), 0)::int AS n FROM campaigns WHERE status <> 'rejected' AND ($2 = 'all' OR run_id = $1) AND id IS DISTINCT FROM $3::int`,
    [runId, POLICY.offer.budgetScope, exceptId])
  return r!.n
}

export const langCode = (state: string) => LANGUAGE_BY_STATE[state]?.code ?? 'hi'

/** Every honesty check on a campaign's texts. Used for the AI's drafts and for a person's edits. */
export function textProblems(texts: CampaignText, lang: 'te' | 'hi' | 'mr', offer: OfferLine[], back: Messages | null): string[] {
  const out: string[] = []
  const check = (label: string, text: string, l: 'en' | 'te' | 'hi' | 'mr', kind: 'first' | 'followup') =>
    lintMessage({ text, lang: l, kind, offer }).forEach((e) => out.push(`${label}: ${e}`))
  check('English message', texts.english.first, 'en', 'first')
  check('English follow-up', texts.english.followup, 'en', 'followup')
  check('Regional message', texts.regional.first, lang, 'first')
  check('Regional follow-up', texts.regional.followup, lang, 'followup')
  if (back) {
    const again = (label: string, text: string) => [...lintClaims(text), ...lintPromises(text, offer)].forEach((e) => out.push(`${label}, translated back: ${e}`))
    again('Regional message', back.first)
    again('Regional follow-up', back.followup)
  }
  return out
}

/** A second model translates the regional text back to English without seeing the original. */
export const translateBack = (ctx: Ctx, regional: Messages, language: string) =>
  askJson<Messages>(ctx, {
    agent: 'translator', action: 'translates back', tier: 'fast', maxTokens: 2500, schema: Text,
    system: BACK_TRANSLATE, user: `Language: ${language}\n\nfirst:\n${regional.first}\n\nfollowup:\n${regional.followup}`,
    summary: () => `${language} texts translated back to English, so the manager can check them`,
  })

const count = (xs: LeadFacts[], f: (l: LeadFacts) => boolean) => xs.filter(f).length
function groupFacts(xs: LeadFacts[]) {
  const installs = xs.map((x) => x.installs).sort((a, b) => a - b)
  return {
    businesses: xs.length,
    installations_here: xs.length ? { lowest: installs[0], middle: installs[Math.floor(installs.length / 2)], highest: installs.at(-1) } : null,
    on_state_list: count(xs, (x) => x.stateListed), local_address: count(xs, (x) => x.localAddress),
    own_website: count(xs, (x) => x.hasWebsite), registered_company: count(xs, (x) => x.company),
    fewer_than_20_ratings: count(xs, (x) => x.ratingCount < 20),
    names: xs.slice(0, 6).map((x) => x.name),
  }
}

interface NewCampaign {
  segment: { name: string; rule: SegmentRule; reason: string }
  angle: string; whyItFits: string; offer: OfferLine[]; places: number; texts: CampaignText; back: Messages | null
  parentId?: number | null
}

export async function insertCampaign(ctx: Ctx, runId: number, language: string, c: NewCampaign, segmentId?: number): Promise<number> {
  const money = checkOffer(c.offer, c.places, 0)
  return ctx.db.tx(async (q) => {
    const seg = segmentId ?? (await q.one<{ id: number }>(
      `INSERT INTO segments (run_id, name, rule, reason, position) VALUES ($1, $2, $3::jsonb, $4, (SELECT count(*)::int FROM segments WHERE run_id = $1)) RETURNING id`,
      [runId, c.segment.name, json(c.segment.rule), c.segment.reason]))!.id
    const row = await q.one<{ id: number }>(
      `INSERT INTO campaigns (run_id, segment_id, parent_id, angle, why_it_fits, offer, places, cost_per_engineer, max_spend, language, texts, back_translation)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11::jsonb, $12::jsonb) RETURNING id`,
      [runId, seg, c.parentId ?? null, c.angle, c.whyItFits, json(c.offer), c.places, money.costPerEngineer, money.maxSpend, language, json(c.texts), json(c.back)])
    await q.rows(`INSERT INTO campaign_log (campaign_id, who, action, detail) VALUES ($1, 'AI', 'wrote the draft', $2::jsonb)`, [row!.id, json({ parent: c.parentId ?? null })])
    return row!.id
  })
}

/** Groups the picked businesses and writes one campaign per group. Works until the checks pass. */
export async function planCampaigns(ctx: Ctx, plan: Plan, learned: string[] = []): Promise<number> {
  const runId = ctx.runId!
  const leads = await leadFacts(ctx.db, runId, plan)
  const C = POLICY.campaign
  if (leads.length < C.minSegmentSize * C.minSegments) {
    await logStep(ctx.db, runId, { agent: 'campaign', action: 'finishes', status: 'warn', summary: `Only ${leads.length} businesses are picked. That is too few for ${C.minSegments} groups. Accept more businesses on the Leads page, then run this part again.` })
    return 0
  }
  const lang = langCode(plan.state)
  // A second try after a crash starts clean, but never touches what a person decided on
  await ctx.db.rows(`DELETE FROM segments s WHERE run_id = $1 AND NOT EXISTS (SELECT 1 FROM campaigns c WHERE c.segment_id = s.id AND c.status <> 'draft')`, [runId])

  const saved: { id: number; name: string; rule: SegmentRule; offer: string }[] = []
  const offerKey = (offer: OfferLine[]) => offer.map((o) => `${o.qty} ${o.item}`).sort().join(', ')
  const groupsWith = (rule: SegmentRule) => assignSegments([...saved.map((s) => ({ rule: s.rule })), { rule }], leads)
  const membersOf = (rule: SegmentRule) => groupsWith(rule).at(-1)!.members

  const tools = [
    tool({
      name: 'try_segment',
      description: 'Shows how many of the picked businesses a rule catches and what they look like. It saves nothing. Businesses of a segment whose campaign is already saved are not counted.',
      input: z.object({ rule: Rule }),
      run: async ({ rule }) => {
        const errors = ruleErrors(rule)
        if (errors.length) throw new Error(errors.join(' '))
        return {
          rule: ruleInWords(rule), ...groupFacts(membersOf(rule)),
          segments_saved_so_far: saved.map((s) => s.name), without_a_segment_after_this_one: leads.length - groupsWith(rule).reduce((n, g) => n + g.members.length, 0),
        }
      },
    }),
    tool({
      name: 'check_offer',
      description: 'Calculates what an offer costs and whether it stays inside the limits.',
      input: z.object({ offer: Offer, places: z.number().int() }),
      run: async ({ offer, places }) => {
        const taken = await plannedSpend(ctx.db, runId)
        const r = checkOffer(offer, places, taken)
        return { ok: r.ok, offer: describeOffer(offer), cost_per_engineer: r.costPerEngineer, most_it_can_cost: r.maxSpend, budget_left: POLICY.offer.totalBudget - taken, most_places_possible: maxMembersFor(r.costPerEngineer, POLICY.offer.totalBudget - taken), problems: r.errors }
      },
    }),
    tool({
      name: 'save_campaign',
      description: 'Saves one segment with its campaign as a draft for the manager. Checks limits and wording first and reports every problem.',
      input: z.object({
        segmentName: z.string(), rule: Rule, segmentReason: z.string(),
        angle: z.string(), offer: Offer, places: z.number().int(), whyItFits: z.string(),
        english: Text, regional: Text,
      }),
      run: async (c) => {
        const problems: string[] = []
        if (saved.length >= C.maxSegments) problems.push(`There are already ${C.maxSegments} segments. Call done.`)
        problems.push(...ruleErrors(c.rule))
        const members = problems.length ? [] : membersOf(c.rule)
        if (!problems.length && members.length < C.minSegmentSize) problems.push(`This segment has ${members.length} businesses, it needs ${C.minSegmentSize}.`)
        problems.push(...checkOffer(c.offer, c.places, await plannedSpend(ctx.db, runId)).errors)
        const twin = saved.find((s) => s.offer === offerKey(c.offer))
        if (twin) problems.push(`"${twin.name}" already has the same offer. A group of its own makes sense only when it needs something else. Choose the offer for what this group lacks, or group the businesses in another way.`)
        const texts: CampaignText = { english: c.english, regional: c.regional }
        problems.push(...textProblems(texts, lang, c.offer, null))
        let back: Messages | null = null
        if (!problems.length) {
          back = await translateBack(ctx, c.regional, plan.language).catch((e) => { if ((e as Error).name === 'BudgetError') throw e; return null })
          if (back) problems.push(...textProblems(texts, lang, c.offer, back))
        }
        if (problems.length) throw new Error(`"${c.segmentName}" is not saved. Fix this and save again: ${problems.join(' ')}`)
        const id = await insertCampaign(ctx, runId, plan.language, { segment: { name: c.segmentName, rule: c.rule, reason: c.segmentReason }, angle: c.angle, whyItFits: c.whyItFits, offer: c.offer, places: c.places, texts, back })
        saved.push({ id, name: c.segmentName, rule: c.rule, offer: offerKey(c.offer) })
        const m = checkOffer(c.offer, c.places)
        await logStep(ctx.db, runId, { agent: 'campaign', action: 'saves a draft', summary: `"${c.segmentName}": ${members.length} businesses. ${describeOffer(c.offer)}. ${rupees(m.costPerEngineer)} per engineer, at most ${rupees(m.maxSpend)}` })
        return { saved: true, businesses: members.length, reads_in_english_as: back }
      },
    }),
    tool({
      name: 'done',
      description: 'Ends the job when every segment has a saved campaign.',
      input: z.object({}),
      run: async () => {
        if (saved.length < C.minSegments) throw new Error(`Only ${saved.length} campaign saved. At least ${C.minSegments} are needed.`)
        return 'ok'
      },
    }),
  ]

  const ok = await runAgent(ctx, {
    agent: 'campaign', action: 'decides', tier: 'smart', effort: 'medium', maxTokens: 12_000, maxTurns: C.maxAgentTurns, doneTool: 'done',
    system: campaignPrompt(plan.language), tools,
    user: `Area: ${listOf(plan.districts)}, ${plan.state}
All ${leads.length} picked businesses together: ${JSON.stringify(groupFacts(leads))}
Each one:
${leads.map((l) => `${l.name}: ${l.installs} installations here, rating ${l.rating || 'none'} (${l.ratingCount}), score ${l.score}, state list ${l.stateListed ? 'yes' : 'no'}, local address ${l.localAddress ? 'yes' : 'no'}, website ${l.hasWebsite ? 'yes' : 'no'}, company ${l.company ? 'yes' : 'no'}`).join('\n')}${learned.length ? `\n\nChanges a manager accepted after earlier campaigns. Follow them where they fit:\n${learned.map((x) => `- ${x}`).join('\n')}` : ''}`,
  })
  const left = leads.length - assignSegments(saved, leads).reduce((n, s) => n + s.members.length, 0)
  await logStep(ctx.db, runId, {
    agent: 'campaign', action: 'finishes', status: ok ? 'ok' : 'warn',
    summary: saved.length
      ? `${saved.length} campaign draft${saved.length === 1 ? '' : 's'} ready for approval. Nothing is sent before a person approves.${left ? ` ${left} picked businesses fit no segment.` : ''}`
      : 'No campaign passed the checks. "Write the campaigns again" on the Campaigns page starts a new try, the leads stay as they are.',
  })
  return saved.length
}
