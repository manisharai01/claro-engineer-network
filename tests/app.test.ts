import { beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/server/app.ts'
import type { Db } from '../src/server/db.ts'
import { maskText } from '../src/server/mask.ts'
import { work, workJob } from '../src/server/runs.ts'
import { TEXT } from '../src/shared/join-text.ts'
import { newDb } from './helpers/fakes.ts'
import { addLookup, portalText, town, townAi } from './helpers/town.ts'

let db: Db
let app: ReturnType<typeof createApp>
let busy: Promise<void> = Promise.resolve()
const env = { ADMIN_PASSWORD: 'admin-test', REVIEWER_PASSWORD: 'review-test', ANTHROPIC_API_KEY: 'x' }

beforeEach(async () => {
  db = await newDb()
  app = createApp({ db, ai: townAi(), env, start: async (w) => { const d = { db, ai: townAi(), net: town() }; busy = w.kind === 'run' ? work(d, w.id) : workJob(d, w.id) } })
})

const call = async (path: string, o: { body?: unknown; method?: string; cookie?: string; headers?: Record<string, string> } = {}) => {
  const res = await app.request('/api' + path, {
    method: o.method ?? (o.body === undefined ? 'GET' : 'POST'),
    headers: { ...(o.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(o.cookie ? { cookie: o.cookie } : {}), ...o.headers },
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
  })
  const text = await res.text()
  return { status: res.status, text, json: (() => { try { return JSON.parse(text) } catch { return null } })(), cookie: res.headers.get('set-cookie')?.split(';')[0] }
}
const loginAs = async (password: string) => (await call('/login', { body: { name: 'Mani', password } })).cookie!

describe('login', () => {
  it('nothing of the team can be read without a login', async () => {
    for (const p of ['/me', '/runs', '/runs/1', '/runs/1/leads', '/runs/1/campaigns', '/runs/1/checks', '/lookups', '/data', '/snapshots/1', '/policy']) expect((await call(p)).status, p).toBe(401)
    for (const p of ['/runs', '/campaigns/1/approve', '/campaigns/1/reject', '/campaigns/1/testers', '/lookups', '/data/delete', '/checks/1']) expect((await call(p, { body: {} })).status, p).toBe(401)
  })
  it('a changed cookie is refused', async () => {
    const cookie = await loginAs('review-test')
    expect((await call('/me', { cookie })).json).toMatchObject({ name: 'Mani', role: 'reviewer' })
    const [head, body] = cookie.split('=')
    const forged = Buffer.from(JSON.stringify({ name: 'X', role: 'admin', until: 9e15 })).toString('base64url')
    expect((await call('/me', { cookie: `${head}=${forged}.${body!.split('.')[1]}` })).status).toBe(401)
  })
  it('stops after eight wrong passwords', async () => {
    for (let i = 0; i < 8; i++) expect((await call('/login', { body: { name: 'Mani', password: 'x' } })).status).toBe(401)
    expect((await call('/login', { body: { name: 'Mani', password: 'review-test' } })).status).toBe(429)
  })
  it('takes no changes from other websites', async () => {
    const cookie = await loginAs('review-test')
    expect((await call('/runs', { cookie, body: { goal: 'Find 8 solar installers near Hanumakonda' }, headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403)
  })
  it('only the admin can delete the data', async () => {
    expect((await call('/data/delete', { cookie: await loginAs('review-test'), body: { word: 'DELETE' } })).status).toBe(400)
    expect((await call('/data/delete', { cookie: await loginAs('admin-test'), body: { word: 'DELETE' } })).status).toBe(200)
  })
})

describe('the whole way, from the typed goal to a tester who joins', () => {
  it('works through the same calls the screens make', async () => {
    const cookie = await loginAs('review-test')
    expect((await call('/lookups', { cookie, body: { source: 'pmsuryaghar', state: 'TELANGANA', district: 'HANUMAKONDA', text: portalText() } })).json).toEqual({ read: 10 })
    const { id } = (await call('/runs', { cookie, body: { goal: 'Find 8 reliable solar installers near Hanumakonda and get them to join us.' } })).json
    expect((await call('/runs', { cookie, body: { goal: 'Another goal at the same time please' } })).status).toBe(409)
    await busy
    expect((await call(`/runs/${id}`, { cookie })).json).toMatchObject({ run: { status: 'ready', stage: 'done' }, counts: { picked: 8 } })

    const leads = await call(`/runs/${id}/leads`, { cookie })
    expect(leads.json.leads).toHaveLength(10)
    expect(leads.text).not.toMatch(/90000000\d\d/) // phones are shortened on screen
    const saved = leads.json.leads[0].evidence[0].snapshotId
    expect((await call(`/snapshots/${saved}`, { cookie })).text).toContain('Saved copy of https://')

    const page = (await call(`/runs/${id}/campaigns`, { cookie })).json
    expect(page.campaigns).toHaveLength(2)
    const c = page.campaigns[0].id
    expect((await call(`/campaigns/${c}/testers`, { cookie, body: { label: 'Asha', agreed: true } })).status).toBe(409)
    expect((await call(`/campaigns/${c}/approve`, { cookie, body: {} })).status).toBe(200)
    const t = (await call(`/campaigns/${c}/testers`, { cookie, body: { label: 'Asha', agreed: true } })).json.id
    await call(`/testers/${t}/sent`, { cookie, body: {} })
    const link = (await call(`/runs/${id}/campaigns`, { cookie })).json.campaigns[0].testers[0].link as string
    const token = link.split('/').pop()!

    // From here on the tester's phone, without a login
    expect((await call(`/join/${token}`)).json).toMatchObject({ open: true, name: 'Asha', lang: 'te' })
    await call(`/join/${token}/open`, { body: {} })
    const joined = await call(`/join/${token}`, { body: { name: 'Asha Verma', phone: '9000000077', kind: 'contractor', district: 'WARANGAL', years: 3, skills: ['rooftop'], consent: true, consentText: TEXT.te.consent, showOnBoard: true } })
    const board = await call(`/board/${joined.json.code}`)
    expect(board.json).toMatchObject({ district: 'WARANGAL', me: { points: 70, name: 'Asha V.' } })
    expect(board.text).not.toContain('9000000077')

    // Back to the manager: the AI learns from it and writes a draft, not a sent campaign
    await call(`/campaigns/${c}/learn`, { cookie, body: {} })
    await busy
    const insight = (await call(`/runs/${id}/campaigns`, { cookie })).json.campaigns[0].insights[0]
    const job = (await call(`/insights/${insight.id}/use`, { cookie, body: { picked: [0] } })).json.job
    await busy
    expect((await call(`/jobs/${job}`, { cookie })).json.status).toBe('done')
    const after = (await call(`/runs/${id}/campaigns`, { cookie })).json.campaigns
    expect(after.filter((x: { status: string; parent_id: number }) => x.status === 'draft' && x.parent_id === c)).toHaveLength(1)
  })

  it('a person can overrule the picked list, and it is noted who did', async () => {
    const cookie = await loginAs('review-test')
    await addLookup(db)
    const { id } = (await call('/runs', { cookie, body: { goal: 'Find 8 reliable solar installers near Hanumakonda.' } })).json
    await busy
    const lead = (await call(`/runs/${id}/leads`, { cookie })).json.leads[0]
    await call(`/runs/${id}/leads/${lead.id}/review`, { cookie, body: { review: 'rejected', note: 'We know them already' } })
    const now = (await call(`/runs/${id}/leads`, { cookie })).json.leads.find((l: { id: number }) => l.id === lead.id)
    expect(now).toMatchObject({ chosen: false, review: 'rejected', reviewed_by: 'Mani' })
  })
})

describe('small things that must not go wrong', () => {
  it('shortens phones and emails in quotes', () => {
    expect(maskText('Call 90000 00011 or +91 9000000012, info@lake.in, boss[at]lake[dot]in')).toBe('Call 90••••••11 or 90••••••12, in••@lake.in, bo••[at]lake[dot]in')
    expect(maskText('Hanumakonda 506001, 237 installations, 1-2-345')).toBe('Hanumakonda 506001, 237 installations, 1-2-345')
  })
  it('every join text is there in every language, in its own script', () => {
    const script = { te: /\p{Script=Telugu}/u, hi: /\p{Script=Devanagari}/u, mr: /\p{Script=Devanagari}/u }
    const all = (o: object): string[] => Object.values(o).flatMap((v) => (typeof v === 'string' ? [v] : all(v)))
    for (const l of ['te', 'hi', 'mr'] as const) for (const s of all(TEXT[l])) expect(script[l].test(s), `${l}: ${s}`).toBe(true)
    for (const l of ['en', 'te', 'hi', 'mr'] as const) {
      expect(TEXT[l].hello).toContain('{name}')
      expect(TEXT[l].offer.referral_bonus).toMatch(/\{amount\}[\s\S]*\{n\}/)
      expect(TEXT[l].toNext).toContain('{n}')
    }
  })
})
