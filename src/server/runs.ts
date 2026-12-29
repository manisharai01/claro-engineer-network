import type { AnalystFindings, Evidence } from '../shared/types.ts'
import { analyse } from './agents/analyst.ts'
import { campaignPrompt } from '../../prompts/campaign.ts'
import { planCampaigns } from './agents/campaign.ts'
import { learn, lessons, nextVersion, type Suggestion } from './agents/learner.ts'
import { GoalRefused, makePlan, type Plan } from './agents/planner.ts'
import { scout } from './agents/scout.ts'
import { json, type Db } from './db.ts'
import { BudgetError, type AiConfig, type Ctx } from './llm.ts'
import { logStep } from './log.ts'
import { sourceByKey } from './sources.ts'
import { evidenceOf, ofThisGoal } from './store.ts'
import type { NetOptions } from './tools/fetch.ts'

/**
 * Takes one goal from the typed request to campaign drafts. The order of the stages is fixed in code,
 * what happens inside a stage is up to its agent. After every stage the state is saved, so a run that
 * breaks off goes on where it stopped and nothing is paid twice.
 */

export type Stage = 'plan' | 'scout' | 'analyse' | 'campaign' | 'done'
export interface RunRow {
  id: number
  goal: string
  status: 'queued' | 'running' | 'ready' | 'failed' | 'refused'
  stage: Stage
  plan: Plan | null
  options: { pretendDown?: string[] }
  error: string | null
  created_by: string
  created_at: Date
  finished_at: Date | null
  lease_until: Date | null
}
export interface Deps { db: Db; ai: AiConfig; net?: NetOptions }

export async function createRun(db: Db, goal: string, who: string, pretendDown: string[] = []): Promise<number> {
  const row = await db.one<{ id: number }>('INSERT INTO runs (goal, created_by, options) VALUES ($1, $2, $3::jsonb) RETURNING id', [goal, who, json({ pretendDown })])
  await logStep(db, row!.id, { agent: 'system', action: 'starts', summary: `${who} typed the goal: ${goal}` })
  return row!.id
}

/** Two workers never do the same goal: whoever holds the lease works, and a dead worker's lease runs out. */
const LEASE = "interval '2 minutes'"

export async function work({ db, ai, net = {} }: Deps, runId: number): Promise<void> {
  const run = await db.one<RunRow>(
    `UPDATE runs SET status = 'running', error = NULL, lease_until = now() + ${LEASE}
     WHERE id = $1 AND status IN ('queued', 'running', 'failed') AND (lease_until IS NULL OR lease_until < now()) RETURNING *`, [runId])
  if (!run) return
  const beat = setInterval(() => { db.rows(`UPDATE runs SET lease_until = now() + ${LEASE} WHERE id = $1`, [runId]).catch(() => {}) }, 30_000)
  const ctx: Ctx = { db, ai, runId }
  const down = (run.options.pretendDown ?? []).map((k) => sourceByKey(k)).filter((s) => !!s).map((s) => new URL(s.url).hostname)
  const web: NetOptions = { ...net, pretendDown: [...(net.pretendDown ?? []), ...down] }
  let { stage, plan } = run
  let drafts: number | null = null
  const next = async (to: Stage) => { stage = to; await db.rows('UPDATE runs SET stage = $2 WHERE id = $1', [runId, to]) }

  try {
    if (stage === 'plan') {
      plan = await makePlan(ctx, run.goal)
      await db.rows('UPDATE runs SET plan = $2::jsonb WHERE id = $1', [runId, json(plan)])
      await next('scout')
    }
    if (!plan) throw new Error('This goal has no plan. Please start it again.')
    if (stage === 'scout') {
      const { inArea } = await scout(ctx, plan, web)
      if (!inArea) throw new Error('No business was found in this area. Add a hand lookup or try a district next to it.')
      await next('analyse')
    }
    if (stage === 'analyse') {
      await analyse(ctx, plan, web)
      await pickHandChecks(ctx.db, runId)
      await next('campaign')
    }
    if (stage === 'campaign') {
      drafts = await planCampaigns(ctx, plan, await lessons(ctx, plan.state))
      await next('done')
    }
    await db.rows(`UPDATE runs SET status = 'ready', finished_at = now(), lease_until = NULL WHERE id = $1`, [runId])
    await logStep(db, runId, { agent: 'system', action: 'finishes', status: drafts === 0 ? 'warn' : 'ok', summary: drafts === 0 ? 'The leads are ready, but there is no new campaign yet.' : 'Ready. Please check the leads and the campaign drafts. Nothing goes out without your approval.' })
  } catch (e) {
    const refused = e instanceof GoalRefused
    const message = refused || e instanceof BudgetError ? (e as Error).message : `Stopped while working on "${stage}": ${(e as Error).message}`
    await db.rows('UPDATE runs SET status = $2, error = $3, lease_until = NULL WHERE id = $1', [runId, refused ? 'refused' : 'failed', message.slice(0, 600)])
    await logStep(db, runId, { agent: 'system', action: refused ? 'refuses' : 'stops', status: refused ? 'warn' : 'error', summary: message })
  } finally {
    clearInterval(beat)
  }
}

/** Write the campaigns again, for example after a person accepted or rejected leads. */
export async function redoCampaigns(db: Db, runId: number): Promise<boolean> {
  const r = await db.one(`UPDATE runs SET status = 'queued', stage = 'campaign' WHERE id = $1 AND status IN ('ready', 'failed') AND stage IN ('campaign', 'done') RETURNING id`, [runId])
  return !!r
}

/** The two small AI jobs of the learning loop. They take up to a minute, so they run in the background too. */
export async function createJob(db: Db, runId: number, kind: 'learn' | 'next_version', input: { campaignId: number; insightId?: number; picked?: number[] }, who: string): Promise<number> {
  return (await db.one<{ id: number }>('INSERT INTO jobs (run_id, kind, input, created_by) VALUES ($1, $2, $3::jsonb, $4) RETURNING id', [runId, kind, json(input), who]))!.id
}

export async function workJob({ db, ai }: Deps, jobId: number): Promise<void> {
  const j = await db.one<{ run_id: number; kind: 'learn' | 'next_version'; input: { campaignId: number; insightId?: number; picked?: number[] }; created_by: string }>(
    `UPDATE jobs SET status = 'running' WHERE id = $1 AND status = 'queued' RETURNING run_id, kind, input, created_by`, [jobId])
  if (!j) return
  const ctx: Ctx = { db, ai, runId: j.run_id }
  try {
    if (j.kind === 'learn') await learn(ctx, j.input.campaignId)
    else {
      const plan = (await db.one<{ plan: Plan }>('SELECT plan FROM runs WHERE id = $1', [j.run_id]))!.plan
      const insight = await db.one<{ suggestions: Suggestion[] }>('SELECT suggestions FROM insights WHERE id = $1 AND campaign_id = $2', [j.input.insightId, j.input.campaignId])
      const picked = (insight?.suggestions ?? []).filter((_, i) => j.input.picked?.includes(i))
      if (!picked.length) throw new Error('Pick at least one suggestion.')
      const next = await nextVersion(ctx, plan, j.input.campaignId, picked, campaignPrompt(plan.language))
      await db.rows('UPDATE insights SET used_in = $2, picked = $3::jsonb WHERE id = $1', [j.input.insightId, next, json(picked)])
      await db.rows('INSERT INTO campaign_log (campaign_id, who, action, detail) VALUES ($1, $2, $3, $4::jsonb)', [next, j.created_by, 'asked for this version', json({ picked: picked.map((p) => p.what) })])
    }
    await db.rows(`UPDATE jobs SET status = 'done' WHERE id = $1`, [jobId])
  } catch (e) {
    await db.rows(`UPDATE jobs SET status = 'failed', error = $2 WHERE id = $1`, [jobId, (e as Error).message.slice(0, 400)])
  }
}

export interface CheckItem { kind: string; subject: string; claim: string; quote: string | null; url: string | null }

/** Every n-th item, so the sample is spread over the list and not just its top. */
function spread<T>(items: T[], n: number): T[] {
  if (items.length <= n) return items
  return Array.from({ length: n }, (_, i) => items[Math.floor((i * items.length) / n)]!)
}

const says = (e: Evidence) => `#${e.id} ${e.sourceName}: ${[e.data.name, e.data.address].filter(Boolean).join(', ')}`

/** Picks AI outputs that a person compares with the source. The AI report is written from the result. */
export async function pickHandChecks(db: Db, runId: number): Promise<number> {
  const leads = await db.rows<{ business_id: number; name: string; findings: AnalystFindings }>(
    `SELECT l.business_id, b.name, l.findings FROM leads l JOIN businesses b ON b.id = l.business_id WHERE l.run_id = $1 AND l.in_depth ORDER BY l.score DESC, l.business_id`, [runId])
  const records: CheckItem[] = []
  const addresses: CheckItem[] = []
  const websites: CheckItem[] = []
  const summaries: CheckItem[] = []
  const pairs: CheckItem[] = []

  // A site our program cannot see into has no record that could be right or wrong. Its finding is checked under "Website".
  const all = await db.rows<{ business_id: number; findings: AnalystFindings | null }>('SELECT business_id, findings FROM leads WHERE run_id = $1 ORDER BY in_depth DESC, score DESC, business_id', [runId])
  for (const l of all) {
    for (const e of ofThisGoal(await evidenceOf(db, l.business_id), l.findings)) {
      // Lists and websites are read by the AI. The portal and the register are read by plain code.
      if (!['state_list', 'older_list', 'website'].includes(e.kind) || (e.kind === 'website' && l.findings?.website?.unreadable)) continue
      const d = e.data
      records.push({ kind: 'Record read from a page', subject: d.name, url: e.url, quote: d.quote,
        claim: [`Name: ${d.name}`, `Phone: ${d.phones.join(', ') || 'none'}`, `Email: ${d.emails.join(', ') || 'none'}`, `Address: ${d.address ?? 'none'}`].join('\n') })
    }
  }
  for (const l of leads) {
    const f = l.findings
    const ev = ofThisGoal(await evidenceOf(db, l.business_id), f)
    const withAddress = ev.filter((e) => e.data.address)
    if (f.addressAgreement === 'same' || f.addressAgreement === 'different') {
      addresses.push({ kind: 'Address comparison', subject: l.name, url: withAddress[0]?.url ?? null, quote: withAddress.map(says).join('\n'), claim: `The addresses are ${f.addressAgreement === 'same' ? 'the same' : 'different'}. ${f.addressReason}` })
    }
    if (f.website && f.website.status !== 'down') {
      const site = ev.find((e) => e.kind === 'website')
      websites.push({ kind: 'Website', subject: l.name, url: f.website.url, quote: site?.data.quote ?? null, claim: `${f.website.status === 'belongs' ? 'This website belongs to the business' : f.website.status === 'other_business' ? 'This website belongs to someone else' : 'Not clear whose website this is'}. ${f.website.reason}` })
    }
    for (const x of f.lookalikes) pairs.push({ kind: 'Same business or not', subject: `${l.name} / ${x.name}`, url: ev[0]?.url ?? null, quote: ev.map(says).join('\n'), claim: `Same business: ${x.same}. ${x.reason}` })
    summaries.push({ kind: 'Summary', subject: l.name, url: ev[0]?.url ?? null, claim: f.summary,
      quote: ev.map((e) => `${says(e)}${e.data.installs != null ? `, ${e.data.installs} installations in ${e.data.district}, rating ${e.data.rating ?? 'none'} (${e.data.ratingCount ?? 0})` : ''}`).join('\n') })
  }
  const picked = [...spread(records, 14), ...spread(addresses, 8), ...spread(websites, 6), ...spread(pairs, 4), ...spread(summaries, 8)]
  await db.rows('DELETE FROM hand_checks WHERE run_id = $1 AND verdict IS NULL', [runId])
  for (const c of picked) {
    await db.rows('INSERT INTO hand_checks (run_id, kind, subject, claim, quote, url) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING', [runId, c.kind, c.subject, c.claim, c.quote, c.url])
  }
  return picked.length
}
