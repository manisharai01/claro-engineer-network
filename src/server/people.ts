import { z } from 'zod'
import { hashPassword, newPassword, passwordFits, type User } from './auth.ts'
import { UserError } from './campaigns.ts'
import type { Db } from './db.ts'

/** The accounts of the team. An admin adds and removes people, everyone changes their own name and password. */

const Name = z.string().transform((s) => s.trim().replace(/\s+/g, ' ')).pipe(z.string().min(2, 'Please write a name with at least 2 letters.').max(40, 'Please write a shorter name.'))
export const NewPerson = z.object({
  name: Name,
  login: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9._-]{2,39}$/, 'A login name has 3 to 40 letters or numbers, without spaces. Dots and dashes are fine.'),
  role: z.enum(['admin', 'reviewer']),
})
export const OwnName = z.object({ name: Name })
export const OwnPassword = z.object({ old: z.string().max(200), password: z.string().min(12, 'The new password needs at least 12 characters.').max(200) })

export type Person = User & { added_by: string; created_at: string; last_login: string | null }
export const people = (db: Db) => db.rows<Person>('SELECT id, login, name, role, added_by, created_at, last_login FROM users ORDER BY id')

/** Approvals are saved with the name, so nobody may take the name of another person. */
async function nameIsFree(db: Db, name: string, id = 0): Promise<void> {
  if (await db.one('SELECT id FROM users WHERE lower(name) = lower($1) AND id <> $2', [name, id])) throw new UserError(`Somebody else has the name "${name}" already. Please change it a little, so that approvals stay clear.`, 409)
}

/** Gives back the password. The admin sees it once and hands it over, only its hash is kept. */
export async function addPerson(db: Db, p: z.infer<typeof NewPerson>, by: string): Promise<string> {
  await nameIsFree(db, p.name)
  const password = newPassword()
  const made = await db.one('INSERT INTO users (login, name, role, password_hash, added_by) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (login) DO NOTHING RETURNING id',
    [p.login, p.name, p.role, await hashPassword(password), by])
  if (!made) throw new UserError(`The login name "${p.login}" is taken. Please choose another one.`, 409)
  return password
}

/** Ends all sessions of this person too. */
async function savePassword(db: Db, id: number, password: string): Promise<void> {
  const saved = await db.one('UPDATE users SET password_hash = $2, session_no = session_no + 1 WHERE id = $1 RETURNING id', [id, await hashPassword(password)])
  if (!saved) throw new UserError('This account does not exist any more.', 404)
}

export async function resetPassword(db: Db, id: number): Promise<string> {
  const password = newPassword()
  await savePassword(db, id, password)
  return password
}

export async function changePassword(db: Db, id: number, old: string, password: string): Promise<void> {
  const me = await db.one<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [id])
  if (!me || !(await passwordFits(old, me.password_hash))) throw new UserError('The old password is not right.')
  await savePassword(db, id, password)
}

export async function rename(db: Db, id: number, name: string): Promise<void> {
  await nameIsFree(db, name, id)
  await db.rows('UPDATE users SET name = $2 WHERE id = $1', [id, name])
}

/** The name stays next to everything this person approved. */
export async function removePerson(db: Db, id: number, by: User): Promise<void> {
  // Whoever removes others is an admin and stays, so there is always one left
  if (id === by.id) throw new UserError('You cannot remove your own account.')
  if (!(await db.one('DELETE FROM users WHERE id = $1 RETURNING id', [id]))) throw new UserError('This account does not exist any more.', 404)
}
