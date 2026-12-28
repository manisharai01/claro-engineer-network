import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { fromPglite, type Db } from './db.ts'

const MIGRATIONS = 'netlify/database/migrations'

/** Opens the laptop database and applies the same migration files the host applies. */
export async function openLocalDb(dir?: string): Promise<Db> {
  if (dir) mkdirSync(dir, { recursive: true })
  const lite = await PGlite.create(dir ?? 'memory://')
  await lite.exec('CREATE TABLE IF NOT EXISTS _local_migrations (name text PRIMARY KEY)')
  const done = new Set((await lite.query<{ name: string }>('SELECT name FROM _local_migrations')).rows.map((r) => r.name))
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(file)) continue
    await lite.exec('BEGIN')
    await lite.exec(readFileSync(join(MIGRATIONS, file), 'utf8'))
    await lite.query('INSERT INTO _local_migrations (name) VALUES ($1)', [file])
    await lite.exec('COMMIT')
  }
  return fromPglite(lite)
}
