import Anthropic from '@anthropic-ai/sdk'
import { POLICY } from '../../shared/policy.ts'
import { checkSpend, costOf, type Ctx } from '../llm.ts'
import { logStep } from '../log.ts'
import { hostOf } from './fetch.ts'

/**
 * Web search through Claude's own search tool. Only page addresses are taken from the result, and
 * only by code, so the AI cannot invent one. Directories and social media are left out: their terms
 * limit copying, and private people's profiles are off limits.
 *
 * Search is a bonus. When the AI provider does not offer it, the run goes on without it.
 */
const LEFT_OUT = [
  'justdial.com', 'indiamart.com', 'sulekha.com', 'tradeindia.com', 'exportersindia.com', 'facebook.com', 'instagram.com', 'linkedin.com',
  'x.com', 'twitter.com', 'youtube.com', 'naukri.com', 'indeed.com', 'quora.com', 'google.com', 'zaubacorp.com', 'tofler.in', 'enfsolar.com',
]

const state = { off: false }
export const searchIsOff = (ctx: Ctx) => ctx.ai.local || state.off
const DID = 'searches the web'
export const searchesLeft = async (ctx: Ctx) =>
  (await ctx.db.one<{ n: number }>('SELECT count(*)::int AS n FROM steps WHERE run_id = $1 AND action = $2', [ctx.runId, DID]))!.n < POLICY.analyst.maxWebSearches

export async function searchWeb(ctx: Ctx, query: string): Promise<{ title: string; url: string }[]> {
  if (searchIsOff(ctx)) return []
  await checkSpend(ctx)
  const model = ctx.ai.models.fast
  const t0 = Date.now()
  try {
    const m = await ctx.ai.client.create({
      model, max_tokens: 4000,
      messages: [{ role: 'user', content: `Search the web once for: ${query}` }],
      tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 1, blocked_domains: LEFT_OUT, user_location: { type: 'approximate', country: 'IN' } }],
    })
    const hits = m.content.flatMap((b) => (b.type === 'web_search_tool_result' && Array.isArray(b.content) ? b.content : []))
      .map((r) => ({ title: r.title, url: r.url })).slice(0, 6)
    const searches = m.usage.server_tool_use?.web_search_requests ?? 1
    await logStep(ctx.db, ctx.runId, {
      agent: 'analyst', action: DID, model, ms: Date.now() - t0, costUsd: costOf(model, m.usage) + searches * 0.01,
      tokensIn: m.usage.input_tokens, tokensOut: m.usage.output_tokens,
      summary: `"${query}": ${hits.length ? [...new Set(hits.map((h) => hostOf(h.url)))].join(', ') : 'nothing useful'}`,
    })
    return hits
  } catch (e) {
    if (e instanceof Anthropic.BadRequestError || e instanceof Anthropic.NotFoundError || e instanceof Anthropic.PermissionDeniedError) state.off = true
    await logStep(ctx.db, ctx.runId, { agent: 'analyst', action: DID, status: 'warn', ms: Date.now() - t0, summary: state.off ? 'Web search is not offered by this AI provider. Going on without it.' : `Web search failed: ${(e as Error).message.slice(0, 200)}` })
    return []
  }
}
