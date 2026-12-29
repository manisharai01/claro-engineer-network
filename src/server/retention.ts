import { POLICY } from '../shared/policy.ts'
import { json, type Db } from './db.ts'
import { spent } from './llm.ts'

/** Deletes everything that was collected, 30 days after the review. Runs every day and on a button. */

/** The accounts of the team are not collected data. */
const KEEP = ['settings', 'users']

export interface Retention { reviewDate: string | null; deleteOn: string | null; lastDeleted: string | null; counts: Record<string, number> }

const setting = async (db: Db, key: string) => (await db.one<{ value: string }>('SELECT value FROM settings WHERE key = $1', [key]))?.value ?? null
const put = (db: Db, key: string, value: unknown) =>
  db.rows('INSERT INTO settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, json(value)])
const plusDays = (day: string | Date, n: number) => new Date(new Date(day).getTime() + n * 864e5).toISOString().slice(0, 10)

export async function retention(db: Db): Promise<Retention> {
  const reviewDate = await setting(db, 'review_date')
  const first = await db.one<{ at: Date | null }>('SELECT LEAST((SELECT min(created_at) FROM runs), (SELECT min(fetched_at) FROM snapshots)) AS at')
  const R = POLICY.retention
  const counts: Record<string, number> = {}
  for (const t of ['businesses', 'evidence', 'snapshots', 'members', 'testers']) counts[t] = (await db.one<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`))!.n
  return {
    reviewDate, lastDeleted: await setting(db, 'last_deleted'), counts,
    deleteOn: reviewDate ? plusDays(reviewDate, R.daysAfterReview) : first?.at ? plusDays(first.at, R.daysIfNoReview) : null,
  }
}

export const setReviewDate = (db: Db, day: string) => put(db, 'review_date', day)

export async function deleteEverything(db: Db): Promise<void> {
  const tables = (await db.rows<{ t: string }>(`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public'`)).map((x) => x.t)
    .filter((t) => !KEEP.includes(t) && !t.startsWith('_') && !/migration/i.test(t) && OURS.has(t))
  // The log goes too, so the costs are kept as numbers. Otherwise a deletion would be a way around the AI limits.
  const { day, month } = await spent(db, null)
  await put(db, 'ai_before_deletion', { at: new Date().toISOString(), day, month })
  await db.rows(`TRUNCATE ${tables.join(', ')} RESTART IDENTITY CASCADE`)
  await db.rows(`DELETE FROM settings WHERE key = 'review_date'`)
  await put(db, 'last_deleted', new Date().toISOString().slice(0, 10))
}
const OURS = new Set(['login_attempts', 'runs', 'steps', 'snapshots', 'extracts', 'pins', 'businesses', 'evidence', 'leads', 'segments', 'budgets', 'campaigns', 'campaign_log', 'testers', 'members', 'points', 'insights', 'jobs', 'hand_checks'])

export async function deleteIfDue(db: Db, today = new Date()): Promise<boolean> {
  const { deleteOn } = await retention(db)
  if (!deleteOn || today.toISOString().slice(0, 10) < deleteOn) return false
  await deleteEverything(db)
  return true
}
