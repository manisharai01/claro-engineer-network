import type { Config } from '@netlify/functions'
import { timingSafeEqual } from 'node:crypto'
import { work, workJob } from '../../src/server/runs.ts'
import { ai, db, markOf } from '../shared.ts'

/** Does the long work of a goal, up to 15 minutes. Goes on where it stopped when it is started again. */
export default async (req: Request) => {
  const b = (await req.json().catch(() => null)) as { kind?: string; id?: number; at?: number; mark?: string } | null
  if (!b?.id || !b.at || !b.mark || !['run', 'job'].includes(b.kind ?? '')) return
  const good = Buffer.from(await markOf(b.kind!, b.id, b.at))
  const given = Buffer.from(b.mark)
  if (good.length !== given.length || !timingSafeEqual(good, given) || Math.abs(Date.now() - b.at) > 10 * 60_000) return
  await (b.kind === 'run' ? work({ db, ai }, b.id) : workJob({ db, ai }, b.id))
}

export const config: Config = { path: '/internal/work', method: 'POST', background: true }
