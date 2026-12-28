import { getDatabase } from '@netlify/database'
import { sign, secretOf } from '../src/server/auth.ts'
import { fromPool, type Db } from '../src/server/db.ts'
import { aiFromEnv } from '../src/server/llm.ts'

/** What the three hosted functions have in common. */
export const db: Db = fromPool(getDatabase().pool as never)
export const ai = aiFromEnv(process.env)

/** Only our own server can start work: the request carries a mark made with the secret in the database. */
export const markOf = async (kind: string, id: number, at: number) => sign(await secretOf(db), `${kind}:${id}:${at}`)
