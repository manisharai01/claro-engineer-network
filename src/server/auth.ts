import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { json, type Db } from './db.ts'

/** Login for the team. Two passwords from the environment, a signed cookie, and a stop after too many wrong tries. */

export interface Session { name: string; role: 'admin' | 'reviewer' }
export const COOKIE = 'team'
const DAYS = 3
const MAX_WRONG = 8

/** A secret made once and kept in the database, so nobody has to set one up. */
export async function secretOf(db: Db): Promise<string> {
  const read = async () => (await db.one<{ value: string }>(`SELECT value FROM settings WHERE key = 'secret'`))?.value
  const have = await read()
  if (have) return have
  await db.rows(`INSERT INTO settings (key, value) VALUES ('secret', $1::jsonb) ON CONFLICT DO NOTHING`, [json(randomBytes(32).toString('hex'))])
  return (await read())!
}

export const sign = (secret: string, text: string) => createHmac('sha256', secret).update(text).digest('base64url')
const same = (a: string, b: string) => {
  const h = (s: string) => createHash('sha256').update(s).digest()
  return timingSafeEqual(h(a), h(b))
}

export async function makeSession(db: Db, s: Session): Promise<string> {
  const body = Buffer.from(JSON.stringify({ ...s, until: Date.now() + DAYS * 864e5 })).toString('base64url')
  return `${body}.${sign(await secretOf(db), body)}`
}

export async function readSession(db: Db, cookie: string | undefined): Promise<Session | null> {
  const [body, mark] = (cookie ?? '').split('.')
  if (!body || !mark || !same(mark, sign(await secretOf(db), body))) return null
  try {
    const s = JSON.parse(Buffer.from(body, 'base64url').toString()) as Session & { until: number }
    return s.until > Date.now() ? { name: s.name, role: s.role } : null
  } catch {
    return null
  }
}

export type LoginResult = { ok: true; session: Session } | { ok: false; error: string; status: 400 | 401 | 429 | 503 }

export async function login(db: Db, env: Record<string, string | undefined>, from: string, name: string, password: string): Promise<LoginResult> {
  if (!env.ADMIN_PASSWORD || !env.REVIEWER_PASSWORD) return { ok: false, status: 503, error: 'No passwords are set up yet.' }
  const who = name.trim().slice(0, 40)
  if (who.length < 2) return { ok: false, status: 400, error: 'Please write your name. It is shown next to what you approve.' }
  const tries = await db.one<{ n: number }>(`SELECT count(*)::int AS n FROM login_attempts WHERE who = $1 AND at > now() - interval '15 minutes'`, [from])
  if (tries!.n >= MAX_WRONG) return { ok: false, status: 429, error: 'Too many wrong tries. Please wait 15 minutes.' }
  const role = same(password, env.ADMIN_PASSWORD) ? 'admin' : same(password, env.REVIEWER_PASSWORD) ? 'reviewer' : null
  if (!role) {
    await db.rows('INSERT INTO login_attempts (who) VALUES ($1)', [from])
    return { ok: false, status: 401, error: 'That password is not right.' }
  }
  await db.rows('DELETE FROM login_attempts WHERE who = $1', [from])
  return { ok: true, session: { name: who, role } }
}
