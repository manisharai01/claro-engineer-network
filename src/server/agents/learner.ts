import { z } from 'zod'
import { LEARNER } from '../../../prompts/learner.ts'
import { checkOffer, describeOffer, possibleAmounts, rupees } from '../../core/limits.ts'
import { amountsIn, lintFair } from '../../core/lint.ts'
import { POLICY } from '../../shared/policy.ts'
import type { CampaignText, Messages, OfferLine } from '../../shared/types.ts'
import { json } from '../db.ts'
import { askJson, AiAnswerError, type Ctx } from '../llm.ts'
import { logStep } from '../log.ts'
import { insertCampaign, langCode, plannedSpend, textProblems, translateBack } from './campaign.ts'
import type { Plan } from './planner.ts'

/** Feeds the results of a campaign back to the AI, which suggests changes for the next one. */

export interface Results {
  sent: number
  opened: number
  joined: number
  saidNo: number
  /** Sent, but the person neither joined nor said no. */
  noReaction: number
  reasons: Record<string, number>
}

export async function resultsOf(ctx: Ctx, campaignId: number): Promise<Results> {
  const t = await ctx.db.rows<{ sent_at: Date | null; opened_at: Date | null; joined_at: Date | null; declined_at: Date | null; decline_reason: string | null }>(
    'SELECT sent_at, opened_at, joined_at, declined_at, decline_reason FROM testers WHERE campaign_id = $1 AND sent_at IS NOT NULL', [campaignId])
  const reasons: Record<string, number> = {}
  for (const x of t) if (x.declined_at) reasons[x.decline_reason || 'no reason given'] = (reasons[x.decline_reason || 'no reason given'] ?? 0) + 1
  const n = (f: (x: (typeof t)[number]) => unknown) => t.filter(f).length
  return { sent: t.length, opened: n((x) => x.opened_at), joined: n((x) => x.joined_at), saidNo: n((x) => x.declined_at), noReaction: n((x) => !x.joined_at && !x.declined_at), reasons }
}

const Answer = z.object({
  suggestions: z.array(z.object({ change: z.enum(['angle', 'offer', 'message', 'follow-up', 'language']), what: z.string(), because: z.string() })),
})
export type Suggestion = z.infer<typeof Answer>['suggestions'][number]

interface CampaignRow { id: number; run_id: number; segment_id: number; angle: string; why_it_fits: string; offer: OfferLine[]; places: number; language: string; texts: CampaignText; name: string }
const load = (ctx: Ctx, id: number) => ctx.db.one<CampaignRow>(
  'SELECT c.id, c.run_id, c.segment_id, c.angle, c.why_it_fits, c.offer, c.places, c.language, c.texts, s.name FROM campaigns c JOIN segments s ON s.id = c.segment_id WHERE c.id = $1', [id])

const outcome = (r: Results) => `Results: ${r.sent} sent, ${r.opened} opened, ${r.joined} joined, ${r.saidNo} said no, ${r.noReaction} did nothing.
Reasons for saying no: ${Object.entries(r.reasons).map(([k, v]) => `${k} (${v})`).join(', ') || 'none given'}`

const describe = (c: CampaignRow, r: Results) => `Campaign for "${c.name}"
Angle: ${c.angle}
Offer: ${describeOffer(c.offer)}
First message: ${c.texts.english.first}
Follow-up: ${c.texts.english.followup}
Languages: English and ${c.language}

${outcome(r)}`

export async function learn(ctx: Ctx, campaignId: number): Promise<{ id: number; results: Results; suggestions: Suggestion[] }> {
  const c = await load(ctx, campaignId)
  if (!c) throw new Error('Campaign not found')
  const results = await resultsOf(ctx, campaignId)
  if (!results.sent) throw new Error('Nothing was sent yet, so there is nothing to learn from.')

  const allowed = new Set([results.sent, results.opened, results.joined, results.saidNo, results.noReaction, ...Object.values(results.reasons)].map(String))
  let hint = ''
  for (let attempt = 1; attempt <= 2; attempt++) {
    const a = await askJson(ctx, {
      agent: 'learner', action: 'looks at the results', tier: 'smart', effort: 'low', maxTokens: 6000, schema: Answer, system: LEARNER, user: describe(c, results) + hint,
      summary: (x) => (x as z.infer<typeof Answer>).suggestions.map((s) => `${s.change}: ${s.what}`).join(' | '),
    })
    const problems = (s: Suggestion) => {
      const amounts = amountsIn(`${s.what}\n${s.because}`)
      const counts = (s.because.match(/\d[\d,]*/g) ?? []).map((n) => n.replaceAll(',', '')).filter((n) => !amounts.includes(Number(n)))
      return [
        ...counts.filter((n) => !allowed.has(n)).map((n) => `${n} is not in the results.`),
        ...amounts.filter((n) => !possibleAmounts().includes(n)).map((n) => `${rupees(n)} is not possible with the offer list.`),
      ]
    }
    const wrong = a.suggestions.flatMap(problems)
    if (!wrong.length || attempt === 2) {
      const suggestions = a.suggestions.filter((s) => !problems(s).length).slice(0, 3)
      if (!suggestions.length) throw new AiAnswerError('The AI gave only suggestions with wrong numbers. Please ask again.')
      const row = await ctx.db.one<{ id: number }>('INSERT INTO insights (campaign_id, results, suggestions) VALUES ($1, $2::jsonb, $3::jsonb) RETURNING id', [campaignId, json(results), json(suggestions)])
      return { id: row!.id, results, suggestions }
    }
    hint = `\n\nYour last answer had wrong numbers: ${wrong.join(' ')} Use only the numbers above and the amounts of the offer list.`
  }
  throw new AiAnswerError('unreachable')
}

const Text = z.object({ first: z.string(), followup: z.string() })
const Next = z.object({
  angle: z.string(), whyItFits: z.string(),
  offer: z.array(z.object({ item: z.enum(['joining_kit', 'training', 'referral_bonus', 'faster_payment']), qty: z.number().int() })),
  places: z.number().int(), english: Text, regional: Text,
})

/** Writes the next version from the suggestions a person picked. It is a draft and needs approval again. */
export async function nextVersion(ctx: Ctx, plan: Plan, campaignId: number, picked: Suggestion[], systemPrompt: string): Promise<number> {
  const c = await load(ctx, campaignId)
  if (!c) throw new Error('Campaign not found')
  const results = await resultsOf(ctx, campaignId)
  const lang = langCode(plan.state)
  // The campaign in the form of the answer, so what nobody asked to change can stay as it is
  const now: z.infer<typeof Next> = { angle: c.angle, whyItFits: c.why_it_fits, offer: c.offer, places: c.places, english: c.texts.english, regional: c.texts.regional }
  let hint = ''
  for (let attempt = 1; attempt <= 3; attempt++) {
    const n = await askJson(ctx, {
      agent: 'campaign', action: 'writes the next version', tier: 'smart', effort: 'medium', maxTokens: 12_000, schema: Next, system: systemPrompt,
      user: `Campaign for "${c.name}", in English and ${c.language}:\n${JSON.stringify(now)}\n\n${outcome(results)}\n\nWrite the next version of this one campaign for the same segment. The manager picked these changes:\n${picked.map((p) => `- ${p.change}: ${p.what}`).join('\n')}\nKeep everything else as it is. There are no tools and no segments here. Answer with the whole campaign in the same form as above, every field filled.${hint}`,
      summary: (x) => `New draft for "${c.name}": ${(x as z.infer<typeof Next>).angle}`,
    })
    const texts: CampaignText = { english: n.english, regional: n.regional }
    const problems = [...checkOffer(n.offer, n.places, await plannedSpend(ctx.db, c.run_id)).errors, ...textProblems(texts, lang, n.offer, null), ...lintFair(`${n.angle}\n${n.whyItFits}`)]
    let back: Messages | null = null
    if (!problems.length) {
      back = await translateBack(ctx, n.regional, c.language).catch(() => null)
      if (back) problems.push(...textProblems(texts, lang, n.offer, back))
    }
    if (!problems.length) {
      return insertCampaign(ctx, c.run_id, c.language, { segment: { name: c.name, rule: { all: [] }, reason: '' }, angle: n.angle, whyItFits: n.whyItFits, offer: n.offer, places: n.places, texts, back, parentId: c.id }, c.segment_id)
    }
    await logStep(ctx.db, ctx.runId, { agent: 'campaign', action: 'is stopped by the checks', status: 'warn', summary: problems.join(' ') })
    // It sees what it wrote. Without that every new try loses something else
    hint = `\n\nYour last version:\n${JSON.stringify(n)}\n\nIt was not accepted: ${problems.join(' ')} Correct only this and answer with the whole campaign again.`
  }
  throw new AiAnswerError('The next version did not pass the checks after 3 tries.')
}

export const isProof = (r: Results) => r.sent >= POLICY.learning.minForProof

/** Changes a manager accepted before. The campaign manager gets them for the next goal. */
export async function lessons(ctx: Ctx, state: string): Promise<string[]> {
  const rows = await ctx.db.rows<{ picked: Suggestion[] }>(
    `SELECT i.picked FROM insights i JOIN campaigns c ON c.id = i.campaign_id JOIN runs r ON r.id = c.run_id
     WHERE i.picked IS NOT NULL AND r.plan->>'state' = $1 ORDER BY i.id DESC LIMIT 5`, [state])
  return rows.flatMap((r) => r.picked.map((p) => `${p.change}: ${p.what}`)).slice(0, 6)
}
