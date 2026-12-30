import { Hono, type Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'
import { checkOffer } from '../core/limits.ts'
import { ruleInWords } from '../core/segment.ts'
import { DISTRICTS } from '../shared/districts.ts'
import { POLICY } from '../shared/policy.ts'
import { placeName, type AnalystFindings, type FoundBusiness, type ScoreResult } from '../shared/types.ts'
import { groupsOf, langCode, plannedSpend, textProblems } from './agents/campaign.ts'
import { quoteFor, showsName } from './agents/reader.ts'
import { isProof, resultsOf, type Results, type Suggestion } from './agents/learner.ts'
import { COOKIE, login, makeSession, readSession, SESSION_DAYS, type User } from './auth.ts'
import * as C from './campaigns.ts'
import { json, type Db } from './db.ts'
import { monthLimitReached, spent, type AiConfig, type Ctx } from './llm.ts'
import { maskEmail, maskPhone, maskText } from './mask.ts'
import * as P from './people.ts'
import { deleteEverything, retention, setReviewDate } from './retention.ts'
import { createJob, createRun, redoCampaigns, type RunRow } from './runs.ts'
import { readable } from './saved.ts'
import { SOURCES, sourceByKey, STATES } from './sources.ts'
import { chooseLeads, leadFacts, ofThisGoal } from './store.ts'
import { sha, textOf } from './tools/fetch.ts'
import { decoded } from './tools/udyam.ts'
import { parseDeactivated, parsePortalList } from '../core/portal.ts'
import { lookupLabel } from './agents/scout.ts'

/** The web interface. It only checks input and rights, the work is done in the files next to it. */

export type Work = { kind: 'run' | 'job'; id: number }
export interface AppDeps {
  db: Db
  ai: AiConfig
  env: Record<string, string | undefined>
  /** Starts work in the background and returns at once. */
  start(work: Work): Promise<void>
}
type Env = { Variables: { user: User } }

const CHECK_FORM = 'Something in the form is not right. Please check the fields and try again.'

export function createApp({ db, ai, env, start }: AppDeps) {
  const app = new Hono<Env>().basePath('/api')
  const num = (c: Context, name = 'id') => { const n = Number(c.req.param(name)); if (!Number.isInteger(n) || n < 1) throw new C.UserError('Not found.', 404); return n }
  const body = async <T,>(c: Context, schema: z.ZodType<T>): Promise<T> => {
    // People only see our own texts. Those of the checker ("Too big: expected number to be <=60") help nobody.
    const r = schema.safeParse(await c.req.json().catch(() => null), { error: () => CHECK_FORM })
    if (!r.success) throw new C.UserError(r.error.issues.find((i) => i.message !== CHECK_FORM)?.message ?? CHECK_FORM)
    return r.data
  }
  const ctx = (runId: number | null): Ctx => ({ db, ai, runId })
  const startSession = async (c: Context, id: number) =>
    setCookie(c, COOKIE, await makeSession(db, id), { httpOnly: true, sameSite: 'Strict', secure: new URL(c.req.url).protocol === 'https:', path: '/', maxAge: SESSION_DAYS * 86400 })
  const adminOnly = (c: Context<Env>, what: string) => { if (c.get('user').role !== 'admin') throw new C.UserError(`Only an admin can ${what}.`, 403) }
  const aiState = () => (env.AI_LOCAL_URL ? 'local' : env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN ? 'ready' : 'missing')

  app.onError((e, c) => {
    if (e instanceof C.UserError) return c.json({ error: e.message, key: e.key }, e.status)
    console.error(e)
    return c.json({ error: 'Something went wrong. Please try again.' }, 500)
  })
  app.notFound((c) => c.json({ error: 'Not found.' }, 404))

  // Browsers say where a request comes from. Changes are only taken from our own pages.
  app.use(async (c, next) => {
    c.header('cache-control', 'no-store')
    if (c.req.method !== 'GET') {
      const from = c.req.header('sec-fetch-site')
      if (from && from !== 'same-origin') return c.json({ error: 'This request came from another site.' }, 403)
      if (!c.req.header('content-type')?.includes('application/json')) return c.json({ error: 'JSON only.' }, 415)
    }
    await next()
  })

  /* ---------- Open to everyone with a link ---------- */

  app.get('/health', (c) => c.json({ ok: true }))
  app.get('/join/:token', async (c) => c.json(await C.joinView(db, c.req.param('token'))))
  // Counted by the page itself, so a link preview in WhatsApp is not an "opened"
  app.post('/join/:token/open', async (c) => { await C.markOpened(db, c.req.param('token')); return c.json({ ok: true }) })
  app.post('/join/:token', async (c) => c.json({ code: await C.join(db, c.req.param('token'), await body(c, C.JoinForm)) }))
  app.post('/join/:token/no', async (c) => {
    await C.decline(db, c.req.param('token'), (await body(c, z.object({ reason: z.enum(C.REASONS) }))).reason)
    return c.json({ ok: true })
  })
  app.get('/board/:code', async (c) => c.json(await C.board(db, c.req.param('code'))))
  app.post('/board/:code/forget', async (c) => { await C.forgetMember(db, c.req.param('code')); return c.json({ ok: true }) })

  app.post('/login', async (c) => {
    const f = await body(c, z.object({ login: z.string().max(80), password: z.string().max(200) }))
    const from = c.req.header('x-nf-client-connection-ip') ?? 'local'
    const r = await login(db, env, sha(from), f.login, f.password)
    if (!r.ok) return c.json({ error: r.error }, r.status)
    await startSession(c, r.user.id)
    return c.json(r.user)
  })

  /* ---------- Everything below needs a login ---------- */

  app.use(async (c, next) => {
    const user = await readSession(db, getCookie(c, COOKIE))
    if (!user) return c.json({ error: 'Please log in.' }, 401)
    c.set('user', user)
    await next()
  })
  app.get('/me', (c) => c.json({ ...c.get('user'), ai: aiState(), models: ai.models }))
  // All that a page needs, in one answer. Every part goes through the same checks as a request of its own.
  const PART = /^\/(me|runs|lookups|data|people|runs\/\d+(\?after=\d+|\/(leads|campaigns|checks))?|snapshots\/\d+\/view)$/
  app.get('/many', async (c) => {
    const parts = c.req.queries('path') ?? []
    if (parts.length > 20) throw new C.UserError('Too many at once.')
    return c.json(await Promise.all(parts.map(async (p) => {
      if (!PART.test(p)) return { status: 404, body: { error: 'Not found.' } }
      const res = await app.request(new URL(`/api${p}`, c.req.url).href, { headers: { cookie: c.req.header('cookie')! } })
      return { status: res.status, body: await res.json() }
    })))
  })
  app.post('/logout', (c) => { deleteCookie(c, COOKIE, { path: '/' }); return c.json({ ok: true }) })

  // People
  app.post('/me/name', async (c) => { await P.rename(db, c.get('user').id, (await body(c, P.OwnName)).name); return c.json({ ok: true }) })
  app.post('/me/password', async (c) => {
    const f = await body(c, P.OwnPassword)
    await P.changePassword(db, c.get('user').id, f.old, f.password)
    await startSession(c, c.get('user').id) // all other sessions of this person have ended
    return c.json({ ok: true })
  })
  app.get('/people', async (c) => { adminOnly(c, 'manage people'); return c.json(await P.people(db)) })
  app.post('/people', async (c) => { adminOnly(c, 'manage people'); return c.json({ password: await P.addPerson(db, await body(c, P.NewPerson), c.get('user').name) }) })
  app.post('/people/:id/password', async (c) => { adminOnly(c, 'manage people'); return c.json({ password: await P.resetPassword(db, num(c)) }) })
  app.post('/people/:id/remove', async (c) => { adminOnly(c, 'manage people'); await P.removePerson(db, num(c), c.get('user')); return c.json({ ok: true }) })

  app.get('/policy', (c) => c.json({ offer: POLICY.offer, items: POLICY.offerItems, message: POLICY.campaign.message, testers: POLICY.testers, score: POLICY.score, ai: POLICY.aiBudget }))

  // Goals
  app.get('/runs', async (c) => {
    const rows = await db.rows(
      `SELECT r.id, r.goal, r.status, r.stage, r.created_by, r.created_at, r.plan->'districts' AS districts,
         (SELECT COALESCE(sum(cost_usd), 0)::float8 FROM steps s WHERE s.run_id = r.id) AS cost,
         (SELECT count(*)::int FROM leads l WHERE l.run_id = r.id AND l.chosen) AS picked,
         (SELECT count(*)::int FROM campaigns k WHERE k.run_id = r.id AND k.status = 'draft') AS drafts,
         (SELECT count(*)::int FROM campaigns k WHERE k.run_id = r.id AND k.status = 'approved') AS approved,
         (SELECT count(*)::int FROM hand_checks h WHERE h.run_id = r.id AND h.verdict IS NOT NULL) AS checked
       FROM runs r ORDER BY r.id DESC LIMIT 50`)
    // The portal list says who has finished installations in a district. Where it is saved, a goal finds the most.
    const lists = await db.rows<{ label: string }>(`SELECT label FROM snapshots WHERE method = 'hand' AND source_key = ANY($1) GROUP BY label ORDER BY max(id) DESC`, [SOURCES.filter((s) => s.type === 'portal').map((s) => s.key)])
    return c.json({ runs: rows, listsFor: lists.map((l) => l.label.split('|')[1]), sources: SOURCES.map((s) => ({ key: s.key, name: s.name, access: s.access })), ai: { month: (await spent(db, null)).month, limit: ai.monthLimit } })
  })
  app.post('/runs', async (c) => {
    const f = await body(c, z.object({ goal: z.string().trim().min(10, 'Please write a full sentence, for example "Find 20 reliable solar installers near Warangal".').max(400, 'Please keep it under 400 characters.'), pretendDown: z.array(z.string()).max(6).default([]) }))
    if (aiState() === 'missing') throw new C.UserError('No AI is connected yet. See the README, section "AI access".')
    if (ai.monthLimit !== null && (await spent(db, null)).month >= ai.monthLimit) throw new C.UserError(monthLimitReached(ai.monthLimit), 409)
    const busy = await db.one<{ id: number }>(`SELECT id FROM runs WHERE status IN ('queued', 'running') AND (lease_until > now() OR created_at > now() - interval '1 minute') LIMIT 1`)
    if (busy) throw new C.UserError(`Goal ${busy.id} is still running. One at a time, please.`, 409)
    const id = await createRun(db, f.goal, c.get('user').name, f.pretendDown.filter((k) => sourceByKey(k)))
    await start({ kind: 'run', id })
    return c.json({ id })
  })
  app.get('/runs/:id', async (c) => {
    const id = num(c)
    const run = await db.one<RunRow & { stuck: boolean }>(`SELECT *, (status IN ('queued', 'running') AND COALESCE(lease_until, created_at + interval '1 minute') < now()) AS stuck FROM runs WHERE id = $1`, [id])
    if (!run) throw new C.UserError('This goal does not exist.', 404)
    const steps = await db.rows('SELECT id, agent, action, status, summary, detail, url, model, tokens_in, tokens_out, cost_usd::float8 AS cost, ms, created_at FROM steps WHERE run_id = $1 AND id > $2 ORDER BY id LIMIT 600', [id, Number(c.req.query('after')) || 0])
    const byAgent = await db.rows(`SELECT agent, count(*) FILTER (WHERE model IS NOT NULL)::int AS calls, sum(tokens_in)::int AS tokens_in, sum(tokens_out)::int AS tokens_out, sum(cost_usd)::float8 AS cost FROM steps WHERE run_id = $1 GROUP BY agent ORDER BY cost DESC`, [id])
    const counts = await db.one(
      `SELECT count(*)::int AS found, count(*) FILTER (WHERE in_depth)::int AS in_depth, count(*) FILTER (WHERE verdict = 'verified')::int AS verified, count(*) FILTER (WHERE chosen)::int AS picked,
         count(*) FILTER (WHERE verdict = 'needs_review')::int AS needs_review, count(*) FILTER (WHERE verdict = 'not_enough_evidence')::int AS not_enough,
         (SELECT count(*)::int FROM campaigns WHERE run_id = $1 AND status = 'draft') AS drafts FROM leads WHERE run_id = $1`, [id])
    return c.json({ run, steps, byAgent, counts })
  })
  app.post('/runs/:id/resume', async (c) => {
    const id = num(c)
    const r = await db.one(`SELECT id FROM runs WHERE id = $1 AND status IN ('failed', 'queued', 'running') AND (lease_until IS NULL OR lease_until < now())`, [id])
    if (!r) throw new C.UserError('This goal is not waiting.', 409)
    await start({ kind: 'run', id })
    return c.json({ ok: true })
  })

  // Leads
  app.get('/runs/:id/leads', async (c) => {
    const id = num(c)
    const leads = await db.rows<{ id: number; name: string; address: string | null; pin: string | null; district: string | null; phones: string[]; emails: string[]; website: string | null; in_depth: boolean; chosen: boolean; findings: AnalystFindings | null; score: number; verdict: string; result: ScoreResult; review: string | null; review_note: string | null; reviewed_by: string | null }>(
      `SELECT b.id, b.name, b.address, b.pin, b.district, b.phones, b.emails, b.website, l.in_depth, l.chosen, l.findings, l.score, l.verdict, l.result, l.review, l.review_note, l.reviewed_by
       FROM leads l JOIN businesses b ON b.id = l.business_id WHERE l.run_id = $1 ORDER BY l.chosen DESC, l.score DESC, b.id`, [id])
    const evidence = await db.rows<{ business_id: number; id: number; source_key: string; source_name: string; kind: string; url: string; method: string; matched_by: string; data: FoundBusiness; seen_at: Date; snapshot_id: number | null }>(
      'SELECT e.* FROM evidence e JOIN leads l ON l.business_id = e.business_id WHERE l.run_id = $1 ORDER BY e.id', [id])
    // An older version of the reader sometimes quoted the row of a neighbour, or ran into the next row. Those are taken again from our saved copy.
    const wrong = evidence.filter((e) => ['state_list', 'older_list'].includes(e.kind) && (!showsName(e.data.name, e.data.quote) || / \/ \d{1,4}\.? \|/.test(e.data.quote)))
    const copies = wrong.length ? await db.rows<{ id: number; content: string }>('SELECT id, content FROM snapshots WHERE $1::jsonb @> to_jsonb(id)', [json([...new Set(wrong.map((e) => e.snapshot_id))])]) : []
    for (const e of wrong) {
      const quote = quoteFor(e.data, copies.find((s) => s.id === e.snapshot_id)?.content ?? '')
      if (showsName(e.data.name, quote)) e.data.quote = quote
    }
    // What the hand check found wrong is shown next to the words of the AI, so nobody reads a known mistake about a firm as a fact
    const mistakes = await db.rows<{ id: number; kind: string; subject: string; url: string | null; verdict: 'wrong' | 'unclear'; note: string | null }>(
      `SELECT id, kind, subject, url, verdict, note FROM hand_checks WHERE run_id = $1 AND verdict IN ('wrong', 'unclear') ORDER BY id`, [id])
    return c.json({
      leads: leads.map((l) => {
        const own = ofThisGoal(evidence.filter((e) => e.business_id === l.id), l.findings)
        const names = [l.name, ...own.map((e) => e.data.name)], urls = [l.findings?.website?.url, ...own.map((e) => e.url)]
        return {
          ...l, name: decoded(l.name), address: l.address && decoded(l.address), phones: l.phones.map(maskPhone), emails: l.emails.map(maskEmail),
          evidence: own.map((e) => ({ id: e.id, source: e.source_name, kind: e.kind, url: e.url, method: e.method, matchedBy: e.matched_by, seenAt: e.seen_at, name: e.data.name, quote: maskText(decoded(e.data.quote)), snapshotId: e.snapshot_id })),
          mistakes: mistakes.filter((m) => names.some((n) => m.subject === n || m.subject.startsWith(`${n} / `)) && (!m.url || urls.includes(m.url))).map((m) => ({ ...m, note: m.note && maskText(m.note) })),
        }
      }),
    })
  })
  app.post('/runs/:id/leads/:business/review', async (c) => {
    const id = num(c)
    const f = await body(c, z.object({ review: z.enum(['accepted', 'rejected']).nullable(), note: z.string().trim().max(300).default('') }))
    const done = await db.one('UPDATE leads SET review = $3, review_note = $4, reviewed_by = $5 WHERE run_id = $1 AND business_id = $2 RETURNING business_id', [id, num(c, 'business'), f.review, f.note || null, f.review ? c.get('user').name : null])
    if (!done) throw new C.UserError('This lead does not exist.', 404)
    const run = await db.one<RunRow>('SELECT plan FROM runs WHERE id = $1', [id])
    const picked = await chooseLeads(db, id, run!.plan!.count)
    return c.json({ picked })
  })
  /** Our saved copy of a source, as proof when the page changes. */
  app.get('/snapshots/:id', async (c) => {
    const s = await db.one<{ url: string; content: string; method: string; fetched_at: Date }>('SELECT url, content, method, fetched_at FROM snapshots WHERE id = $1', [num(c)])
    if (!s) throw new C.UserError('Not found.', 404)
    return c.text(`Saved copy of ${s.url}\nTaken on ${new Date(s.fetched_at).toISOString().slice(0, 16).replace('T', ' ')} UTC (${s.method === 'hand' ? 'copied by a person' : s.method === 'archive' ? 'from the Internet Archive' : 'read by the program'})\n\n${s.content.slice(0, 400_000)}`)
  })

  /** The same copy as a page: lists as tables, a website as its words. */
  app.get('/snapshots/:id/view', async (c) => {
    const s = await db.one<{ id: number; source_key: string; url: string; content: string; method: string; label: string | null; added_by: string | null; fetched_at: Date }>('SELECT id, source_key, url, content, method, label, added_by, fetched_at FROM snapshots WHERE id = $1', [num(c)])
    if (!s) throw new C.UserError('This saved copy does not exist.', 404)
    const [state, district] = (s.label ?? '').split('|')
    return c.json({
      id: s.id, source: sourceByKey(s.source_key)?.name ?? `Website ${s.source_key.replace(/^web:/, '')}`, place: [district, state].filter((x) => !!x).map((x) => placeName(x!)).join(', '),
      url: s.url, method: s.method, by: s.added_by, at: s.fetched_at, blocks: readable(s),
    })
  })

  // Campaigns
  app.get('/runs/:id/campaigns', async (c) => {
    const id = num(c)
    const run = await db.one<RunRow>('SELECT * FROM runs WHERE id = $1', [id])
    if (!run?.plan) return c.json({ segments: [], campaigns: [], money: null })
    const groups = await groupsOf(db, id, await leadFacts(db, id, run.plan))
    const rows = await db.rows<C.CampaignRow & { created_at: Date }>('SELECT * FROM campaigns WHERE run_id = $1 ORDER BY segment_id, id', [id])
    const origin = new URL(c.req.url).origin
    const campaigns = await Promise.all(rows.map(async (k) => {
      const [log, testers, joined, insights, results] = await Promise.all([
        db.rows('SELECT who, action, detail, at FROM campaign_log WHERE campaign_id = $1 ORDER BY id', [k.id]),
        db.rows<{ id: number; label: string; token: string }>('SELECT id, label, token, sent_at, opened_at, joined_at, declined_at, decline_reason FROM testers WHERE campaign_id = $1 ORDER BY id', [k.id]),
        db.rows<{ name: string; phone: string; id: number }>(`SELECT m.id, m.name, m.phone, m.district, m.kind, m.years, m.reserved, m.created_at, m.code, COALESCE((SELECT sum(points) FROM points p WHERE p.member_id = m.id), 0)::int AS points, EXISTS (SELECT 1 FROM points p WHERE p.member_id = m.id AND p.reason = 'training') AS trained FROM members m WHERE m.campaign_id = $1 ORDER BY m.id`, [k.id]),
        db.rows<{ id: number; results: Results; suggestions: Suggestion[]; used_in: number | null; created_at: Date }>('SELECT id, results, suggestions, used_in, created_at FROM insights WHERE campaign_id = $1 ORDER BY id DESC', [k.id]),
        resultsOf(ctx(id), k.id),
      ])
      return {
        ...k, log, results, isProof: isProof(results),
        testers: testers.map((t) => ({ ...t, link: `${origin}/join/${t.token}` })),
        members: joined.map((m) => ({ ...m, phone: maskPhone(m.phone) })), insights,
        problems: [...checkOffer(k.offer, k.places).errors, ...textProblems(k.texts, langCode(run.plan!.state), k.offer, k.back_translation)],
      }
    }))
    const planned = await plannedSpend(db, id)
    return c.json({
      segments: groups.map((s) => ({ id: s.id, name: s.name, reason: s.reason, rule: ruleInWords(s.rule), businesses: s.members.map((m) => ({ id: m.id, name: m.name, installs: m.installs, score: m.score })) })),
      campaigns, money: { total: POLICY.offer.totalBudget, perEngineer: POLICY.offer.maxPerEngineer, planned, committed: await C.committedFor(db, id), reserved: campaigns.reduce((n, k) => n + k.members.reduce((x, m) => x + ((m as { reserved?: number }).reserved ?? 0), 0), 0) },
      language: run.plan.language, lang: langCode(run.plan.state),
    })
  })
  app.post('/runs/:id/campaigns', async (c) => {
    const id = num(c)
    if (!(await redoCampaigns(db, id))) throw new C.UserError('This goal is not ready for that yet.', 409)
    await start({ kind: 'run', id })
    return c.json({ ok: true })
  })
  const runOf = async (campaignId: number) => {
    const r = await db.one<{ run_id: number }>('SELECT run_id FROM campaigns WHERE id = $1', [campaignId])
    if (!r) throw new C.UserError('This campaign does not exist.', 404)
    return r.run_id
  }
  app.put('/campaigns/:id', async (c) => {
    const id = num(c)
    return c.json({ problems: await C.edit(ctx(await runOf(id)), id, c.get('user').name, await body(c, C.EditForm)) })
  })
  app.post('/campaigns/:id/approve', async (c) => { await C.approve(db, num(c), c.get('user').name); return c.json({ ok: true }) })
  app.post('/campaigns/:id/reject', async (c) => {
    await C.reject(db, num(c), c.get('user').name, (await body(c, z.object({ reason: z.string().trim().max(300).default('') }))).reason)
    return c.json({ ok: true })
  })

  // Testers and results
  app.post('/campaigns/:id/testers', async (c) => {
    const f = await body(c, z.object({ label: z.string(), agreed: z.boolean() }))
    return c.json({ id: await C.addTester(db, num(c), c.get('user').name, f.label, f.agreed) })
  })
  app.post('/testers/:id/sent', async (c) => { await C.markSent(db, num(c), c.get('user').name); return c.json({ ok: true }) })
  app.post('/members/:id/training', async (c) => { await C.givePoints(db, num(c), 'training'); return c.json({ ok: true }) })
  app.post('/campaigns/:id/learn', async (c) => {
    const id = num(c)
    const runId = await runOf(id)
    if (!(await resultsOf(ctx(runId), id)).sent) throw new C.UserError('Nothing was sent yet, so there is nothing to learn from.')
    const job = await createJob(db, runId, 'learn', { campaignId: id }, c.get('user').name)
    await start({ kind: 'job', id: job })
    return c.json({ job })
  })
  app.post('/insights/:id/use', async (c) => {
    const id = num(c)
    const f = await body(c, z.object({ picked: z.array(z.number().int().min(0)).min(1, 'Pick at least one suggestion.') }))
    const i = await db.one<{ campaign_id: number; used_in: number | null }>('SELECT campaign_id, used_in FROM insights WHERE id = $1', [id])
    if (!i) throw new C.UserError('Not found.', 404)
    if (i.used_in) throw new C.UserError('A new version was already made from these suggestions.', 409)
    const job = await createJob(db, await runOf(i.campaign_id), 'next_version', { campaignId: i.campaign_id, insightId: id, picked: f.picked }, c.get('user').name)
    await start({ kind: 'job', id: job })
    return c.json({ job })
  })
  app.get('/jobs/:id', async (c) => {
    const j = await db.one(`SELECT status, error, (status IN ('queued', 'running') AND created_at < now() - interval '5 minutes') AS stuck FROM jobs WHERE id = $1`, [num(c)])
    if (!j) throw new C.UserError('Not found.', 404)
    return c.json(j)
  })

  // Hand check
  app.get('/runs/:id/checks', async (c) => {
    const id = num(c)
    return c.json({
      checks: await db.rows('SELECT id, kind, subject, claim, quote, url, verdict, note, checked_by, checked_at FROM hand_checks WHERE run_id = $1 ORDER BY id', [id]),
      elsewhere: await db.rows(`SELECT run_id AS goal, count(*)::int AS checked, count(*) FILTER (WHERE verdict = 'right')::int AS "right" FROM hand_checks WHERE run_id <> $1 AND verdict IS NOT NULL GROUP BY run_id ORDER BY run_id DESC`, [id]),
    })
  })
  app.post('/checks/:id', async (c) => {
    const f = await body(c, z.object({ verdict: z.enum(['right', 'wrong', 'unclear']).nullable(), note: z.string().trim().max(500).default('') }))
    const r = await db.one('UPDATE hand_checks SET verdict = $2, note = $3, checked_by = $4, checked_at = now() WHERE id = $1 RETURNING id', [num(c), f.verdict, f.note || null, c.get('user').name])
    if (!r) throw new C.UserError('Not found.', 404)
    return c.json({ ok: true })
  })

  // Hand lookups, and files of lists that do not open from where this server stands
  const FILE_STEPS = ['Open the link on your own computer and save the PDF.', 'Choose the saved file here. The next goal uses it when the site does not answer.']
  app.get('/lookups', async (c) => c.json({
    sources: SOURCES.filter((s) => s.type !== 'register').map((s) => ({ key: s.key, name: s.name, url: s.url, steps: s.steps ?? FILE_STEPS, perDistrict: s.type === 'portal', kind: s.type === 'pdf' ? 'pdf' : s.type === 'portal' ? 'page' : 'text', states: s.states })),
    states: STATES, districts: DISTRICTS,
    saved: await db.rows('SELECT id, source_key, label, added_by, fetched_at, length(content) AS size FROM snapshots WHERE method = \'hand\' ORDER BY id DESC LIMIT 60'),
  }))
  app.post('/lookups', async (c) => {
    const f = await body(c, z.object({
      source: z.string(), state: z.enum(STATES), district: z.string().default(''),
      text: z.string().max(400_000, 'This text is too long.').default(''), file: z.string().max(5_500_000, 'This file is too big. 4 MB is the most.').default(''),
      day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Please pick a date.').optional(),
    }))
    const s = sourceByKey(f.source)
    if (!s || s.type === 'register') throw new C.UserError('This source is not looked up by hand.')
    // Somewhere on earth it is already tomorrow
    if (f.day && new Date(f.day).getTime() > Date.now() + 14 * 3600_000) throw new C.UserError('The date is in the future.')
    const portal = s.type === 'portal'
    if (portal && !DISTRICTS[f.state]!.includes(f.district)) throw new C.UserError('Please pick a district.')
    if (s.states !== 'all' && !s.states.includes(f.state)) throw new C.UserError('This list is for another state.')
    let text = f.text
    let read: { read: number; unit: 'vendors' | 'pages' }
    if (s.type === 'pdf') {
      const bytes = new Uint8Array(Buffer.from(f.file, 'base64'))
      if (new TextDecoder('latin1').decode(bytes.slice(0, 5)) !== '%PDF-') throw new C.UserError('Please choose the PDF file of this list.')
      text = await textOf(bytes).catch(() => { throw new C.UserError('This PDF has no readable text.') })
      read = { read: text.match(/^\[page \d+\]$/gm)?.length ?? 1, unit: 'pages' }
    } else {
      read = { read: portal ? parsePortalList(text, f.district).length : parseDeactivated(text).length, unit: 'vendors' }
      if (!read.read) throw new C.UserError('No vendor could be read from this. Please follow the steps for this source once more.')
    }
    await db.rows(`INSERT INTO snapshots (source_key, url, content, hash, method, label, added_by, fetched_at) VALUES ($1, $2, $3, $4, 'hand', $5, $6, COALESCE($7::timestamptz, now()))`,
      [s.key, s.url, text.replaceAll('\u0000', ''), sha(text), lookupLabel(f.state, portal ? f.district : ''), c.get('user').name, f.day ?? null])
    return c.json(read)
  })

  // Data
  app.get('/data', async (c) => c.json(await retention(db)))
  app.post('/data/review-date', async (c) => {
    const f = await body(c, z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Please pick a date.') }))
    await setReviewDate(db, f.day)
    return c.json(await retention(db))
  })
  app.post('/data/delete', async (c) => {
    adminOnly(c, 'delete the data')
    const f = await body(c, z.object({ word: z.string() }))
    if (f.word !== 'DELETE') throw new C.UserError('Please type DELETE to confirm.')
    await deleteEverything(db)
    return c.json({ ok: true })
  })

  return app
}
