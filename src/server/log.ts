import { json, type Query } from './db.ts'

export type Agent = 'planner' | 'scout' | 'reader' | 'analyst' | 'campaign' | 'translator' | 'learner' | 'system'

export interface Step {
  agent: Agent
  action: string
  summary: string
  status?: 'ok' | 'warn' | 'error'
  detail?: unknown
  url?: string | null
  model?: string
  tokensIn?: number
  tokensOut?: number
  costUsd?: number
  ms?: number
}

/** Every step of every agent goes through here: what it did, what it found, what it cost. */
export async function logStep(q: Query, runId: number | null, s: Step): Promise<void> {
  await q.rows(
    `INSERT INTO steps (run_id, agent, action, status, summary, detail, url, model, tokens_in, tokens_out, cost_usd, ms)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12)`,
    [runId, s.agent, s.action, s.status ?? 'ok', s.summary.slice(0, 1000), json(s.detail ?? null), s.url ?? null, s.model ?? null,
      s.tokensIn ?? 0, s.tokensOut ?? 0, s.costUsd ?? 0, Math.round(s.ms ?? 0)],
  )
}
