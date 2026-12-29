import Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'
import { MODEL_PRICES, POLICY } from '../shared/policy.ts'
import type { Db, Query } from './db.ts'
import { logStep, type Agent } from './log.ts'

/**
 * The only file that talks to an AI model. It keeps the spending limits, checks every answer
 * against a fixed form, asks once more when the form is wrong, and logs the cost of each call.
 *
 * 'smart' plans and writes, 'fast' reads many pages cheaply. Both come from the environment, so
 * the same code runs on Netlify's AI Gateway, on an Anthropic key, or on a local model for free.
 */
export type Tier = 'smart' | 'fast'

/** The part of the Anthropic client that is used. Tests put a scripted one here. */
export interface AiClient {
  create(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message>
}

export interface AiConfig {
  client: AiClient
  models: Record<Tier, string>
  /** A local model does not know the fixed-answer setting, so the form goes into the prompt. */
  local: boolean
  /** How many AI calls may run side by side. */
  parallel: number
  /** Stop after this many dollars in 30 days. Null: only the limits per goal and per day. */
  monthLimit: number | null
}

export interface Ctx {
  db: Db
  ai: AiConfig
  runId: number | null
}

export function aiFromEnv(env: Record<string, string | undefined>): AiConfig {
  const local = env.AI_LOCAL_URL
  const sdk = local
    ? new Anthropic({ baseURL: local, apiKey: 'local', timeout: 300_000, maxRetries: 1 })
    : new Anthropic({ timeout: 120_000, maxRetries: 4 })
  // Netlify's AI Gateway sets its own address. With your own Anthropic key there is none.
  const onNetlifyCredits = !!env.ANTHROPIC_BASE_URL && !env.ANTHROPIC_BASE_URL.includes('api.anthropic.com')
  const { perMonthOnFreeCredits, mostOnFreeCredits } = POLICY.aiBudget
  const wanted = Number(env.AI_MONTH_LIMIT) || null
  return {
    client: { create: (p) => (local ? sdk.messages.create(p) : wholeAnswer(sdk, p)) },
    models: {
      smart: env.MODEL_SMART || (local ? 'qwen3.5:4b' : 'claude-opus-5-6'),
      fast: env.MODEL_FAST || (local ? 'qwen3.5:4b' : 'claude-haiku-5-5'),
    },
    local: !!local,
    parallel: Number(env.AI_PARALLEL) || (local ? 1 : 4),
    // A limit made for your own key must not empty the free credits when that key is taken out again
    monthLimit: local ? null : onNetlifyCredits ? Math.min(wanted ?? perMonthOnFreeCredits, mostOnFreeCredits) : wanted,
  }
}

/**
 * Takes the answer as a stream and gives it back whole. A long answer sent in one piece leaves the line
 * silent for a minute or more, and the servers in between hang up on silent lines.
 */
async function wholeAnswer(sdk: Anthropic, p: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> {
  try {
    return await sdk.messages.stream(p, { signal: AbortSignal.timeout(300_000) }).finalMessage()
  } catch (e) {
    // The SDK has already tried again when there was no connection or an error status. What is left is
    // an answer that broke off in the middle. It gets one more try, in one piece this time, in case a
    // server in between does not pass streams on.
    const triedBySdk = e instanceof Anthropic.APIConnectionError || (e instanceof Anthropic.APIError && !!e.status)
    if (triedBySdk || e instanceof Anthropic.APIUserAbortError || !(e instanceof Anthropic.AnthropicError)) throw e
    await new Promise((r) => setTimeout(r, 2000))
    return sdk.messages.create(p, { timeout: 240_000, maxRetries: 1 })
  }
}

export class BudgetError extends Error { override name = 'BudgetError' }
export class AiAnswerError extends Error { override name = 'AiAnswerError' }

export function costOf(model: string, u: Anthropic.Usage): number {
  // A local model costs nothing. A Claude model without a known price counts as the dearest one,
  // otherwise the spending limit would not see it.
  const p = MODEL_PRICES[model] ?? (model.startsWith('claude') ? Object.values(MODEL_PRICES).sort((a, b) => b.out - a.out)[0] : undefined)
  if (!p) return 0
  return (
    (u.input_tokens * p.in +
      u.output_tokens * p.out +
      (u.cache_read_input_tokens ?? 0) * p.cacheRead +
      (u.cache_creation_input_tokens ?? 0) * p.cacheWrite) /
    1_000_000
  )
}

/** What the AI has cost so far: this goal, the last 24 hours, the last 30 days. The costs from before a deletion still count. */
export async function spent(db: Query, runId: number | null) {
  return (await db.one<{ run: number; day: number; month: number }>(
    `WITH old AS (SELECT (value->>'at')::timestamptz AS at, (value->>'day')::float8 AS day, (value->>'month')::float8 AS month FROM settings WHERE key = 'ai_before_deletion')
     SELECT COALESCE(SUM(cost_usd) FILTER (WHERE run_id = $1), 0)::float8 AS run,
            COALESCE(SUM(cost_usd) FILTER (WHERE created_at > now() - interval '24 hours'), 0)::float8 + COALESCE((SELECT day FROM old WHERE at > now() - interval '24 hours'), 0) AS day,
            COALESCE(SUM(cost_usd) FILTER (WHERE created_at > now() - interval '30 days'), 0)::float8 + COALESCE((SELECT month FROM old WHERE at > now() - interval '30 days'), 0) AS month FROM steps`, [runId]))!
}
export const monthLimitReached = (limit: number) => `The AI limit of $${limit.toFixed(2)} for 30 days is used up, so the AI stops here. It protects the budget of this demo.`

/** Stops before a call when a limit is reached. */
export async function checkSpend(ctx: Ctx) {
  const s = await spent(ctx.db, ctx.runId)
  const B = POLICY.aiBudget
  if (s.run >= B.perRun) throw new BudgetError(`This goal has used its AI limit of $${B.perRun.toFixed(2)}.`)
  if (s.day >= B.perDay) throw new BudgetError(`Today's AI limit of $${B.perDay.toFixed(2)} is used up.`)
  if (ctx.ai.monthLimit !== null && s.month >= ctx.ai.monthLimit) throw new BudgetError(monthLimitReached(ctx.ai.monthLimit))
}

/**
 * The key or its account has a problem: a wrong or expired key, no credit, a spend limit. Every other call
 * would fail in the same way, so the work stops like at our own limits and can go on later.
 */
function accountProblem(e: unknown): BudgetError | null {
  if (!(e instanceof Anthropic.APIError)) return null
  const known = [401, 402, 403].includes(e.status ?? 0) || /spend_limit|billing/.test(e.errorCode ?? '')
  // An empty balance comes as a plain 400 without a code of its own, only the text tells
  if (!known && !/credit balance|usage limits/i.test(e.apiMessage ?? '')) return null
  return new BudgetError(`Claude does not accept our calls: "${(e.apiMessage ?? `error ${e.status}`).slice(0, 220)}" Please check the API key and its credit in the Claude Console, then try again.`)
}

interface CallInfo {
  agent: Agent
  action: string
  tier: Tier
  /** What the log line says. Gets the parsed answer. */
  summary?: (answer: unknown) => string
  url?: string
}

async function call(ctx: Ctx, info: CallInfo, params: Omit<Anthropic.MessageCreateParamsNonStreaming, 'model'>, effort: 'low' | 'medium' | 'high') {
  await checkSpend(ctx)
  const model = ctx.ai.models[info.tier]
  const t0 = Date.now()
  const full: Anthropic.MessageCreateParamsNonStreaming = { ...params, model }
  if (ctx.ai.local) {
    full.thinking = { type: 'disabled' }
    delete full.output_config
  } else {
    // Reading a page into a form needs no thinking. The bigger models always think, effort sets how much.
    if (info.tier === 'fast' && effort === 'low' && model.includes('haiku')) full.thinking = { type: 'disabled' }
    else full.output_config = { ...full.output_config, effort }
  }
  const message = await ctx.ai.client.create(full).catch((e) => { throw accountProblem(e) ?? e })
  message.content ??= [] // an answer can be empty, and some servers then send no list at all
  return { message, model, cost: costOf(model, message.usage), ms: Date.now() - t0 }
}

const textOf = (m: Anthropic.Message) => m.content.map((b) => (b.type === 'text' ? b.text : '')).join('')

/** Finds the JSON in an answer, also when a small model wraps it in words or a code fence. */
export function findJson(text: string): unknown {
  const cut = text.replace(/```(?:json)?/g, '')
  const start = cut.search(/[{[]/)
  if (start < 0) throw new Error('no JSON in the answer')
  const close = cut[start] === '{' ? '}' : ']'
  const end = cut.lastIndexOf(close)
  return JSON.parse(cut.slice(start, end + 1))
}

export interface AskInput<T> extends CallInfo {
  system: string
  user: string
  schema: z.ZodType<T>
  maxTokens: number
  effort?: 'low' | 'medium' | 'high'
}

/** One question, one answer in a fixed form. */
export async function askJson<T>(ctx: Ctx, q: AskInput<T>): Promise<T> {
  const jsonSchema = z.toJSONSchema(q.schema, { target: 'draft-7' }) as Record<string, unknown>
  const system = ctx.ai.local ? `${q.system}\n\nAnswer with JSON only, no other words. The JSON must fit this schema:\n${JSON.stringify(jsonSchema)}` : q.system
  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: q.user }]
  let problem = ''

  for (let attempt = 1; attempt <= 2; attempt++) {
    const { message, model, cost, ms } = await call(
      ctx, q,
      { max_tokens: q.maxTokens, system, messages, output_config: { format: { type: 'json_schema', schema: strictSchema(jsonSchema) } } },
      q.effort ?? 'low',
    )
    const usage = { model, tokensIn: tokensIn(message.usage), tokensOut: message.usage.output_tokens, costUsd: cost, ms }
    const reason = message.stop_reason as string
    if (reason === 'refusal') problem = 'the model declined to answer'
    else if (reason === 'max_tokens') problem = 'the answer was cut off, give a shorter one'
    else if (reason === 'schema_enforcement_failed') problem = 'the answer did not fit the form'
    else {
      try {
        const texts = message.content.flatMap((b) => (b.type === 'text' ? [b.text] : []))
        const parsed = q.schema.safeParse(findJson(texts.at(-1) ?? ''))
        if (parsed.success) {
          await logStep(ctx.db, ctx.runId, { agent: q.agent, action: q.action, summary: q.summary?.(parsed.data) ?? 'Answered', url: q.url, ...usage })
          return parsed.data
        }
        problem = z.prettifyError(parsed.error).slice(0, 600)
      } catch (e) {
        problem = `the answer was not valid JSON (${(e as Error).message})`
      }
    }
    await logStep(ctx.db, ctx.runId, {
      agent: q.agent, action: q.action, status: 'warn', url: q.url, ...usage,
      summary: `Answer not usable: ${problem}. ${attempt === 1 ? 'Asking once more.' : 'Giving up on this one.'}`,
    })
    // A fresh question with the problem added. The bad answer itself is not sent back.
    messages[0] = { role: 'user', content: `${q.user}\n\nYour last answer could not be used: ${problem}. Answer again.` }
  }
  // The log has the details, a person only needs to know what to do
  throw new AiAnswerError('The AI gave no usable answer, twice. Please try again. The log says what was wrong.')
}

/** The API wants every object closed and every field listed as required. */
export function strictSchema(node: unknown): Record<string, unknown> {
  const walk = (n: unknown): unknown => {
    if (Array.isArray(n)) return n.map(walk)
    if (!n || typeof n !== 'object') return n
    const o: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(n)) {
      // Limits like minLength are checked by zod after the answer comes back
      if (['$schema', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'minLength', 'maxLength', 'minItems', 'maxItems', 'pattern', 'default'].includes(k)) continue
      o[k] = walk(v)
    }
    if (o.type === 'object' && o.properties) {
      o.additionalProperties = false
      o.required = Object.keys(o.properties as object)
    }
    return o
  }
  return walk(node) as Record<string, unknown>
}

const tokensIn = (u: Anthropic.Usage) => u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)

export interface AgentTool<I = never> {
  name: string
  description: string
  input: z.ZodType<I>
  /** Returns what the agent gets to see. Throwing sends the message back as an error it can react to. */
  run(input: I): Promise<unknown>
}
export const tool = <I,>(t: AgentTool<I>) => t as unknown as AgentTool

export interface AgentInput {
  agent: Agent
  action: string
  tier: Tier
  system: string
  user: string
  tools: AgentTool[]
  maxTurns: number
  maxTokens: number
  effort?: 'low' | 'medium' | 'high'
  /** Name of the tool that ends the job. */
  doneTool: string
}

/**
 * An agent loop: the model picks a tool, code runs it, the model sees the result and picks again.
 * Ends when the done tool succeeds or the turns are used up. Returns true when it finished itself.
 */
export async function runAgent(ctx: Ctx, a: AgentInput): Promise<boolean> {
  const tools: Anthropic.Tool[] = a.tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: strictSchema(z.toJSONSchema(t.input, { target: 'draft-7' })) as unknown as Anthropic.Tool.InputSchema,
  }))
  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: a.user }]
  let idle = 0

  for (let turn = 1; turn <= a.maxTurns; turn++) {
    const { message, model, cost, ms } = await call(
      ctx, a,
      { max_tokens: a.maxTokens, system: a.system, tools, messages, ...(ctx.ai.local ? {} : { cache_control: { type: 'ephemeral' as const } }) },
      a.effort ?? 'medium',
    )
    const uses = message.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use')
    const complete = message.stop_reason === 'tool_use'
    const said = textOf(message).trim()
    await logStep(ctx.db, ctx.runId, {
      agent: a.agent, action: 'decides', model, tokensIn: tokensIn(message.usage), tokensOut: message.usage.output_tokens, costUsd: cost, ms,
      status: complete || message.stop_reason === 'end_turn' ? 'ok' : 'warn',
      summary: uses.length ? `${said ? said.slice(0, 300) + ' ' : ''}Next: ${uses.map((u) => u.name).join(', ')}` : said.slice(0, 400) || `Stopped: ${message.stop_reason}`,
      detail: uses.length ? { calls: uses.map((u) => ({ tool: u.name, input: u.input })) } : undefined,
    })

    if (message.stop_reason === 'refusal') return false
    if (message.content.length) messages.push({ role: 'assistant', content: message.content })
    if (!uses.length) {
      // One reminder. An agent that still only talks costs money and gets nowhere.
      if (++idle >= 2) return false
      messages.push({ role: 'user', content: `Continue with a tool call. When everything is done, call ${a.doneTool}.` })
      continue
    }

    idle = 0
    const results: Anthropic.ToolResultBlockParam[] = []
    let finished = false
    for (const u of uses) {
      const t = a.tools.find((x) => x.name === u.name)
      let parsed = t?.input.safeParse(u.input)
      if (!parsed?.success) parsed = t?.input.safeParse(unpacked(u.input))
      try {
        if (!complete) throw new Error('Your answer was cut off, so nothing was done here. Write less and call it again.')
        if (!t) throw new Error(`There is no tool called ${u.name}.`)
        if (!parsed?.success) throw new Error(`Wrong input: ${z.prettifyError(parsed!.error)}`)
        const out = await t.run(parsed.data as never)
        results.push({ type: 'tool_result', tool_use_id: u.id, content: typeof out === 'string' ? out : JSON.stringify(out) })
        if (u.name === a.doneTool) finished = true
      } catch (e) {
        if (e instanceof BudgetError) throw e
        const why = (e as Error).message.slice(0, 1500)
        results.push({ type: 'tool_result', tool_use_id: u.id, is_error: true, content: why })
        await logStep(ctx.db, ctx.runId, { agent: a.agent, action: 'is stopped by the checks', status: 'warn', summary: `${u.name}: ${why}` })
      }
    }
    if (finished) return true
    const left = a.maxTurns - turn
    messages.push({ role: 'user', content: left <= 2 ? [...results, { type: 'text', text: `Only ${left} turns left. Finish with ${a.doneTool}.` }] : results })
  }
  return false
}

/** Now and then a model writes an object or a list as text. Reading it here saves a round. */
function unpacked(input: unknown): unknown {
  if (!input || typeof input !== 'object') return input
  return Object.fromEntries(Object.entries(input).map(([k, v]) => {
    if (typeof v !== 'string' || !/^\s*[[{]/.test(v)) return [k, v]
    try { return [k, JSON.parse(v)] } catch { return [k, v] }
  }))
}

/** Runs jobs a few at a time and keeps going when one fails. */
export async function inParallel<T>(items: T[], limit: number, job: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items]
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) await job(next)
    }),
  )
}
