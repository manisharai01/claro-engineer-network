/**
 * One small database interface with two engines behind it:
 * Netlify Database (Postgres) when hosted, PGlite (Postgres inside Node) on a laptop and in tests.
 */

export interface Query {
  rows<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>
  one<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null>
}
export interface Db extends Query {
  /** Everything inside succeeds together or not at all. */
  tx<T>(fn: (q: Query) => Promise<T>): Promise<T>
}

/** JSON columns are always written as text, both engines read that the same way. */
export const json = (v: unknown) => JSON.stringify(v ?? null)

type Runner = (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }>
const wrap = (run: Runner): Query => ({
  rows: async <T,>(sql: string, params: unknown[] = []) => (await run(sql, params)).rows as T[],
  one: async <T,>(sql: string, params: unknown[] = []) => ((await run(sql, params)).rows[0] as T) ?? null,
})

/** The part of pg.Pool that is used here. */
interface PoolLike {
  query: Runner
  connect(): Promise<{ query: Runner; release(): void }>
}

export function fromPool(pool: PoolLike): Db {
  return {
    ...wrap((sql, params) => pool.query(sql, params)),
    async tx(fn) {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const out = await fn(wrap((sql, params) => client.query(sql, params)))
        await client.query('COMMIT')
        return out
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {})
        throw e
      } finally {
        client.release()
      }
    },
  }
}

interface LiteLike {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>
  transaction<T>(fn: (tx: { query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }> }) => Promise<T>): Promise<T>
}

export function fromPglite(lite: LiteLike): Db {
  return {
    ...wrap((sql, params) => lite.query(sql, params)),
    tx: (fn) => lite.transaction((t) => fn(wrap((sql, params) => t.query(sql, params)))),
  }
}

/** Postgres error codes that mean "a limit in the database said no". */
export const isCheckError = (e: unknown) => (e as { code?: string })?.code === '23514'
export const isDuplicate = (e: unknown) => (e as { code?: string })?.code === '23505'
