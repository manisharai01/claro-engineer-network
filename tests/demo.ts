import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { createApp } from '../src/server/app.ts'
import { openLocalDb } from '../src/server/db-local.ts'
import { work, workJob } from '../src/server/runs.ts'
import { addLookup, town, townAi } from './helpers/town.ts'

/**
 * The real screens with an invented town and a scripted AI: no key, no internet, nothing is kept.
 * Only for looking at the screens and for clicking through changes. Build first: npm run build
 */
const db = await openLocalDb()
await addLookup(db)
const env = { ADMIN_PASSWORD: 'demo', REVIEWER_PASSWORD: 'demo', ANTHROPIC_API_KEY: 'not-used' }
const app = new Hono()
app.route('/', createApp({
  db, ai: { ...townAi(), monthLimit: 1 }, env,
  start: async (w) => { const deps = { db, ai: townAi(), net: town() }; void (w.kind === 'run' ? work(deps, w.id) : workJob(deps, w.id)) },
}))
app.use('/*', serveStatic({ root: './dist' }))
app.get('/*', serveStatic({ path: './dist/index.html' }))
const port = Number(process.env.PORT) || 3401
serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => console.log(`Invented data on http://localhost:${port} (login: admin or reviewer, password: ${env.ADMIN_PASSWORD})`))
