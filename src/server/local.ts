import { existsSync } from 'node:fs'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { createApp, type Work } from './app.ts'
import { openLocalDb } from './db-local.ts'
import { aiFromEnv } from './llm.ts'
import { deleteIfDue } from './retention.ts'
import { work, workJob } from './runs.ts'

/** Runs everything on a laptop: database inside Node, work in the same process. */

const db = await openLocalDb(process.env.DATA_DIR ?? '.data/db')
const ai = aiFromEnv(process.env)
await deleteIfDue(db)

const start = async (w: Work) => {
  void (w.kind === 'run' ? work({ db, ai }, w.id) : workJob({ db, ai }, w.id)).catch((e) => console.error(e))
}
const app = new Hono()
app.route('/', createApp({ db, ai, env: process.env, start }))
if (existsSync('dist')) {
  app.use('/*', serveStatic({ root: './dist' }))
  app.get('/*', serveStatic({ path: './dist/index.html' }))
}
const port = Number(process.env.PORT) || 3400
serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => console.log(`Ready on http://localhost:${port}`))
