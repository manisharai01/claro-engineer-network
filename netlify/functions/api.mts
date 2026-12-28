import type { Config } from '@netlify/functions'
import { createApp, type Work } from '../../src/server/app.ts'
import { ai, db, markOf } from '../shared.ts'

/** Answers the browser. Long work goes to the background function. */
export default async (req: Request) => {
  const start = async (w: Work) => {
    const at = Date.now()
    const res = await fetch(new URL('/internal/work', req.url), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...w, at, mark: await markOf(w.kind, w.id, at) }),
    })
    if (!res.ok) throw new Error(`The worker did not start (${res.status})`)
  }
  return createApp({ db, ai, env: process.env, start }).fetch(req)
}

export const config: Config = { path: '/api/*' }
