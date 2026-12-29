import { createHash, createHmac, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto'
import { json, type Db } from './db.ts'

/** Login for the team: one account per person in the database, a signed cookie, and a stop after too many wrong tries. */

export interface User { id: number; login: string; name: string; role: 'admin' | 'reviewer' }
export const COOKIE = 'team'
export const SESSION_DAYS = 3
const MAX_WRONG = 8

/* ---------- Passwords ---------- */

/** One of the settings OWASP advises for scrypt. A try takes 16 MB and a noticeable moment, so guessing is slow. */
const COST = { N: 2 ** 14, r: 8, p: 5 }
const derive = (password: string, salt: Buffer, cost: typeof COST) =>
  new Promise<Buffer>((done, fail) => scrypt(password.normalize('NFKC'), salt, 32, cost, (e, key) => (e ? fail(e) : done(key))))

/** What is saved instead of the password: the settings, a random salt and the key made from both. */
export async function hashPassword(password: string, cost = COST): Promise<string> {
  const salt = randomBytes(16)
  const key = await derive(password, salt, cost)
  return ['scrypt', cost.N, cost.r, cost.p, salt.toString('base64url'), key.toString('base64url')].join(':')
}

export async function passwordFits(password: string, hash: string): Promise<boolean> {
  const [, N, r, p, salt, key] = hash.split(':')
  const got = await derive(password, Buffer.from(salt!, 'base64url'), { N: Number(N), r: Number(r), p: Number(p) })
  return timingSafeEqual(got, Buffer.from(key!, 'base64url'))
}

/** Random, and easy to read out: letters and numbers that look alike are left out. */
export function newPassword(): string {
  const signs = 'abcdefghjkmnpqrstuvwxyz23456789'
  const part = () => Array.from({ length: 5 }, () => signs[randomInt(signs.length)]).join('')
  return [part(), part(), part(), part()].join('-')
}

/* ---------- Session ---------- */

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

export async function makeSession(db: Db, id: number): Promise<string> {
  const { no } = (await db.one<{ no: number }>('SELECT session_no AS no FROM users WHERE id = $1', [id]))!
  const body = Buffer.from(JSON.stringify({ id, no, until: Date.now() + SESSION_DAYS * 864e5 })).toString('base64url')
  return `${body}.${sign(await secretOf(db), body)}`
}

/** Looks the person up every time, so a removed account or a new password ends the session at once. */
export async function readSession(db: Db, cookie: string | undefined): Promise<User | null> {
  const [body, mark] = (cookie ?? '').split('.')
  if (!body || !mark || !same(mark, sign(await secretOf(db), body))) return null
  const s = JSON.parse(Buffer.from(body, 'base64url').toString()) as { id?: number; no?: number; until: number }
  if (!s.id || !s.no || s.until < Date.now()) return null
  return db.one<User>('SELECT id, login, name, role FROM users WHERE id = $1 AND session_no = $2', [s.id, s.no])
}

/* ---------- Login ---------- */

type EnvVars = Record<string, string | undefined>
/** Fits to no password. Checked for unknown login names, so they take as long as a wrong password. */
const NOBODY = ['scrypt', COST.N, COST.r, COST.p, randomBytes(16).toString('base64url'), randomBytes(32).toString('base64url')].join(':')

/**
 * Without an admin nobody could add people. So the first accounts come from the environment: "admin", and
 * "reviewer" when its password is set. This happens once, after that only the database counts.
 */
async function firstAccounts(db: Db, env: EnvVars): Promise<boolean> {
  if (await db.one(`SELECT id FROM users WHERE role = 'admin' LIMIT 1`)) return true
  if (!env.ADMIN_PASSWORD) return false
  const first = [['admin', 'Claro Admin', env.ADMIN_PASSWORD], ['reviewer', 'Claro Reviewer', env.REVIEWER_PASSWORD]] as const
  const rows = await Promise.all(first.flatMap(([role, name, password]) => (password ? [hashPassword(password).then((hash) => [role, name, hash])] : [])))
  await db.tx(async (q) => {
    for (const r of rows) await q.rows(`INSERT INTO users (login, role, name, password_hash, added_by) VALUES ($1, $1, $2, $3, 'the setup') ON CONFLICT (login) DO NOTHING`, r)
  })
  return true
}

export type LoginResult = { ok: true; user: User } | { ok: false; error: string; status: 401 | 429 | 503 }

export async function login(db: Db, env: EnvVars, from: string, name: string, password: string): Promise<LoginResult> {
  const tries = await db.one<{ n: number }>(`SELECT count(*)::int AS n FROM login_attempts WHERE who = $1 AND at > now() - interval '15 minutes'`, [from])
  if (tries!.n >= MAX_WRONG) return { ok: false, status: 429, error: 'Too many wrong tries. Please wait 15 minutes.' }
  if (!(await firstAccounts(db, env))) return { ok: false, status: 503, error: 'No passwords are set up yet.' }
  // The full name works too, people remember it better than the login name
  const found = await db.one<User & { password_hash: string }>(
    'SELECT id, login, name, role, password_hash FROM users WHERE lower($1) IN (login, lower(name)) ORDER BY login = lower($1) DESC LIMIT 1', [name.trim().replace(/\s+/g, ' ')])
  // Unknown names get the same answer too, so nobody can find out which ones exist
  const fits = await passwordFits(password, found?.password_hash ?? NOBODY)
  if (!found || !fits) {
    await db.rows('INSERT INTO login_attempts (who) VALUES ($1)', [from])
    return { ok: false, status: 401, error: 'The login name or the password is not right.' }
  }
  await db.rows('DELETE FROM login_attempts WHERE who = $1', [from])
  await db.rows('UPDATE users SET last_login = now() WHERE id = $1', [found.id])
  const { password_hash: _, ...user } = found
  return { ok: true, user }
}
