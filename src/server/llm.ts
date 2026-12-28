import Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'
import { MODEL_PRICES, POLICY } from '../shared/policy.ts'
import type { Db } from './db.ts'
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
  return {
    client: { create: (p) => sdk.messages.create(p) },
    models: {
      smart: env.MODEL_SMART || (local ? 'qwen3.5:9b' : 'claude-opus-5-6'),
      fast: env.MODEL_FAST || (local ? 'qwen3.5:9b' : 'claude-haiku-5-5'),
    },
    local: !!local,
    parallel: Number(env.AI_PARALLEL) || (local ? 1 : 4),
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

/** Stops before the call that would go over the limit, not after it. */
async function checkSpend(ctx: Ctx) {
  const s = await ctx.db.one<{ run: number; day: number }>(
    `SELECT COALESCE(SUM(cost_usd) FILTER (WHERE run_id = $1), 0)::float8 AS run,
            COALESCE(SUM(cost_usd) FILTER (WHERE created_at > now() - interval '24 hours'), 0)::float8 AS day FROM steps`,
    [ctx.runId],
  )
  if (s && s.run >= POLICY.aiBudget.perRun) throw new BudgetError(`This goal has used its AI limit of $${POLICY.aiBudget.perRun}.`)
  if (s && s.day >= POLICY.aiBudget.perDay) throw new BudgetError(`Today's AI limit of $${POLICY.aiBudget.perDay} is used up.`)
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
  const message = await ctx.ai.client.create(full)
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
        const parsed = q.schema.safeParse(findJson(textOf(message)))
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
  throw new AiAnswerError(problem)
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
    const uses = message.stop_reason === 'tool_use' ? message.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use') : []
    const said = textOf(message).trim()
    await logStep(ctx.db, ctx.runId, {
      agent: a.agent, action: 'decides', model, tokensIn: tokensIn(message.usage), tokensOut: message.usage.output_tokens, costUsd: cost, ms,
      status: uses.length || message.stop_reason === 'end_turn' ? 'ok' : 'warn',
      summary: uses.length ? `${said ? said.slice(0, 300) + ' ' : ''}Next: ${uses.map((u) => u.name).join(', ')}` : said.slice(0, 400) || `Stopped: ${message.stop_reason}`,
      detail: uses.length ? { calls: uses.map((u) => ({ tool: u.name, input: u.input })) } : undefined,
    })

    messages.push({ role: 'assistant', content: message.content })
    if (!uses.length) {
      // One reminder. An agent that still only talks costs money and gets nowhere.
      if (message.stop_reason === 'refusal' || ++idle >= 2) return false
      messages.push({ role: 'user', content: `Continue with a tool call. When everything is done, call ${a.doneTool}.` })
      continue
    }

    idle = 0
    const results: Anthropic.ToolResultBlockParam[] = []
    let finished = false
    for (const u of uses) {
      const t = a.tools.find((x) => x.name === u.name)
      const parsed = t?.input.safeParse(u.input)
      try {
        if (!t) throw new Error(`There is no tool called ${u.name}.`)
        if (!parsed?.success) throw new Error(`Wrong input: ${z.prettifyError(parsed!.error)}`)
        const out = await t.run(parsed.data as never)
        results.push({ type: 'tool_result', tool_use_id: u.id, content: typeof out === 'string' ? out : JSON.stringify(out) })
        if (u.name === a.doneTool) finished = true
      } catch (e) {
        if (e instanceof BudgetError) throw e
        results.push({ type: 'tool_result', tool_use_id: u.id, is_error: true, content: (e as Error).message.slice(0, 1500) })
      }
    }
    if (finished) return true
    const left = a.maxTurns - turn
    messages.push({ role: 'user', content: left <= 2 ? [...results, { type: 'text', text: `Only ${left} turns left. Finish with ${a.doneTool}.` }] : results })
  }
  return false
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
