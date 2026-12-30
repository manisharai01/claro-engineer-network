import { beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/server/app.ts'
import { hashPassword } from '../src/server/auth.ts'
import type { Db } from '../src/server/db.ts'
import { aiFromEnv } from '../src/server/llm.ts'
import { maskText } from '../src/server/mask.ts'
import { EditForm } from '../src/server/campaigns.ts'
import { work, workJob } from '../src/server/runs.ts'
import { TEXT } from '../src/shared/join-text.ts'
import { newDb, tinyPdf } from './helpers/fakes.ts'
import { addLookup, portalText, town, townAi } from './helpers/town.ts'

let db: Db
let app: ReturnType<typeof createApp>
let busy: Promise<void> = Promise.resolve()
const env = { ADMIN_PASSWORD: 'admin-test', REVIEWER_PASSWORD: 'review-test', ANTHROPIC_API_KEY: 'x' }

/** With a cheap hash: the real one is slow on purpose. */
const account = async (login: string, role: string, password: string) =>
  db.rows(`INSERT INTO users (login, name, role, password_hash, added_by) VALUES ($1, $2, $3, $4, 'test')`, [login, role === 'admin' ? 'Admin' : 'Mani', role, await hashPassword(password, { N: 2, r: 1, p: 1 })])

beforeEach(async () => {
  db = await newDb()
  await account('admin', 'admin', env.ADMIN_PASSWORD)
  await account('reviewer', 'reviewer', env.REVIEWER_PASSWORD)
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
const loginAs = async (password: string, login = password === env.ADMIN_PASSWORD ? 'admin' : 'reviewer') => (await call('/login', { body: { login, password } })).cookie!

describe('login', () => {
  it('nothing of the team can be read without a login', async () => {
    for (const p of ['/me', '/runs', '/runs/1', '/runs/1/leads', '/runs/1/campaigns', '/runs/1/checks', '/lookups', '/data', '/snapshots/1', '/snapshots/1/view', '/policy', '/people', '/many?path=/me']) expect((await call(p)).status, p).toBe(401)
    for (const p of ['/runs', '/campaigns/1/approve', '/campaigns/1/reject', '/campaigns/1/testers', '/lookups', '/data/delete', '/checks/1', '/people', '/people/1/password', '/people/1/remove', '/me/name', '/me/password']) expect((await call(p, { body: {} })).status, p).toBe(401)
  })
  it('a changed cookie is refused', async () => {
    const cookie = await loginAs('review-test')
    expect((await call('/me', { cookie })).json).toMatchObject({ name: 'Mani', role: 'reviewer' })
    const [head, body] = cookie.split('=')
    const forged = Buffer.from(JSON.stringify({ id: 1, no: 1, until: 9e15 })).toString('base64url')
    expect((await call('/me', { cookie: `${head}=${forged}.${body!.split('.')[1]}` })).status).toBe(401)
  })
  it('stops after eight wrong passwords', async () => {
    for (let i = 0; i < 8; i++) expect((await call('/login', { body: { login: 'reviewer', password: 'x' } })).status).toBe(401)
    expect((await call('/login', { body: { login: 'reviewer', password: 'review-test' } })).status).toBe(429)
  })
  it('takes no changes from other websites', async () => {
    const cookie = await loginAs('review-test')
    expect((await call('/runs', { cookie, body: { goal: 'Find 8 solar installers near Hanumakonda' }, headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403)
  })
  it('only an admin can delete the data, and the accounts stay', async () => {
    expect((await call('/data/delete', { cookie: await loginAs('review-test'), body: { word: 'DELETE' } })).status).toBe(403)
    const cookie = await loginAs('admin-test')
    expect((await call('/data/delete', { cookie, body: { word: 'DELETE' } })).status).toBe(200)
    expect((await call('/people', { cookie })).json).toHaveLength(2)
  })
})

describe('accounts', () => {
  it('makes the first two from the environment, once, and saves no password', async () => {
    await db.rows('DELETE FROM users')
    expect((await call('/login', { body: { login: ' Admin ', password: 'admin-test' } })).json).toMatchObject({ login: 'admin', name: 'Claro Admin', role: 'admin' })
    const saved = await db.rows<{ login: string; role: string; password_hash: string }>('SELECT * FROM users ORDER BY login')
    expect(saved.map((u) => [u.login, u.role])).toEqual([['admin', 'admin'], ['reviewer', 'reviewer']])
    expect(JSON.stringify(saved)).not.toMatch(/admin-test|review-test/)
    expect(saved[0]!.password_hash).toMatch(/^scrypt:16384:8:5:[\w-]{22}:[\w-]{43}$/)
    // From now on only the database counts
    app = createApp({ db, ai: townAi(), env: { ADMIN_PASSWORD: 'another-one' }, start: async () => {} })
    expect(await loginAs('another-one', 'admin')).toBeUndefined()
    expect(await loginAs('admin-test')).toBeTruthy()
    // The way back when the only admin password is lost
    await db.rows(`DELETE FROM users WHERE login = 'admin'`)
    expect(await loginAs('another-one', 'admin')).toBeTruthy()
    expect(await loginAs('review-test')).toBeTruthy()
  })
  it('needs a password in the environment before anyone can log in', async () => {
    await db.rows('DELETE FROM users')
    app = createApp({ db, ai: townAi(), env: {}, start: async () => {} })
    expect(await call('/login', { body: { login: 'admin', password: '' } })).toMatchObject({ status: 503, json: { error: 'No passwords are set up yet.' } })
  })
  it('does not tell which login names exist', async () => {
    const tries = await Promise.all(['reviewer', 'somebody'].map((login) => call('/login', { body: { login, password: 'wrong' } })))
    expect(tries.map((t) => [t.status, t.json.error])).toEqual(Array(2).fill([401, 'The login name or the password is not right.']))
  })
  it('an admin adds a person, who then works under their own name', async () => {
    const admin = await loginAs('admin-test')
    const add = (login: string, name = 'Hana Rao') => call('/people', { cookie: admin, body: { name, login, role: 'reviewer' } })
    const { password } = (await add('Hana')).json
    expect(password).toMatch(/^([a-z2-9]{5}-){3}[a-z2-9]{5}$/)
    const hana = await loginAs(password, 'hana')
    expect((await call('/me', { cookie: hana })).json).toMatchObject({ login: 'hana', name: 'Hana Rao', role: 'reviewer' })
    await call('/lookups', { cookie: hana, body: { source: 'pmsuryaghar', state: 'TELANGANA', district: 'HANUMAKONDA', text: portalText(), day: '2026-12-20' } })
    expect((await call('/lookups', { cookie: hana })).json.saved[0].added_by).toBe('Hana Rao')
    expect((await add('hana', 'Hana Das')).json.error).toContain('taken')
    expect((await add('hana2', 'hana  rao')).json.error).toContain('taken')
    expect(await loginAs(password, ' HANA  rao')).toBeTruthy() // the full name works at the login too
    expect((await add('two words', 'Two Words')).status).toBe(400)
    expect((await call('/people', { cookie: admin })).text).not.toContain('scrypt')
  })
  it('a removed person is out at once, and nobody can remove their own account', async () => {
    const admin = await loginAs('admin-test')
    const reviewer = await loginAs('review-test')
    const list = (await call('/people', { cookie: admin })).json as { id: number; login: string }[]
    const remove = (login: string) => call(`/people/${list.find((p) => p.login === login)!.id}/remove`, { cookie: admin, body: {} })
    expect((await call('/runs', { cookie: reviewer })).status).toBe(200)
    expect((await remove('reviewer')).status).toBe(200)
    expect((await call('/runs', { cookie: reviewer })).status).toBe(401)
    expect(await loginAs('review-test')).toBeUndefined()
    expect((await remove('admin')).json.error).toContain('own account')
  })
  it('a new password ends the other sessions', async () => {
    const phone = await loginAs('review-test')
    const laptop = await loginAs('review-test')
    const change = (old: string, password: string) => call('/me/password', { cookie: laptop, body: { old, password } })
    expect((await change('wrong', 'a much longer one')).json.error).toContain('old password')
    expect((await change('review-test', 'short')).json.error).toContain('10 characters')
    const now = (await change('review-test', 'a much longer one')).cookie!
    expect((await call('/me', { cookie: now })).status).toBe(200)
    expect((await call('/me', { cookie: phone })).status).toBe(401)
    expect(await loginAs('review-test')).toBeUndefined()

    const admin = await loginAs('admin-test')
    const id = (await call('/me', { cookie: now })).json.id
    const { password } = (await call(`/people/${id}/password`, { cookie: admin, body: {} })).json
    expect((await call('/me', { cookie: now })).status).toBe(401)
    expect(await loginAs(password, 'reviewer')).toBeTruthy()
  })
  it('a reviewer cannot manage people or take the name of another person', async () => {
    const cookie = await loginAs('review-test')
    for (const [path, body] of [['/people', undefined], ['/people', { name: 'Eve', login: 'eve', role: 'admin' }], ['/people/1/password', {}], ['/people/1/remove', {}]] as const) expect((await call(path, { cookie, body })).status, path).toBe(403)
    expect((await call('/me/name', { cookie, body: { name: 'ADMIN' } })).status).toBe(409)
    expect((await call('/me/name', { cookie, body: { name: ' Hammad ' } })).status).toBe(200)
    expect((await call('/me/name', { cookie, body: { name: 'hammad' } })).status).toBe(200)
    expect((await call('/me', { cookie })).json).toMatchObject({ login: 'reviewer', name: 'hammad' })
    expect((await call('/people', { cookie: await loginAs('admin-test') })).json).toHaveLength(2)
  })
})

describe('lookups', () => {
  const pdf = (lines: string[]) => Buffer.from(tinyPdf(lines)).toString('base64')
  it('takes the PDF of a list that does not open from here', async () => {
    const cookie = await loginAs('review-test')
    const send = (body: object) => call('/lookups', { cookie, body: { source: 'tgnpdcl_2020', state: 'TELANGANA', ...body } })
    const file = pdf(['List of vendors', '1 Hillpeak Energies, 1-2-3 Lake Road, Hanumakonda 506001, 9000000001', '2 Lotus Bay Solar, 4-5 Fort Street, Warangal 506002'])
    expect((await send({ file })).json).toEqual({ read: 1, unit: 'pages' })
    const saved = (await call('/lookups', { cookie })).json.saved[0]
    expect(saved).toMatchObject({ source_key: 'tgnpdcl_2020', label: 'TELANGANA|', added_by: 'Mani' })
    expect((await call(`/snapshots/${saved.id}`, { cookie })).text).toContain('Hillpeak Energies')
    const view = await call(`/snapshots/${saved.id}/view`, { cookie })
    expect(view.json).toMatchObject({ source: 'TGNPDCL empanelled vendors 2020-21', place: 'Telangana', method: 'hand', by: 'Mani', blocks: [{ title: 'Page 1' }, { text: expect.stringContaining('Hillpeak Energies') }] })
    expect(view.text).not.toContain('9000000001')
    expect((await call('/snapshots/9999/view', { cookie })).status).toBe(404)
    expect((await send({ file: Buffer.from('<html>').toString('base64') })).json.error).toContain('PDF')
    expect((await send({ file: pdf([]) })).json.error).toContain('no readable text')
    expect((await send({ file, state: 'MAHARASHTRA' })).json.error).toContain('another state')
    expect((await send({ file, day: '2099-01-01' })).json.error).toContain('future')
    expect((await call('/lookups', { cookie, body: { source: 'udyam', state: 'TELANGANA', text: 'x'.repeat(50) } })).status).toBe(400)
  })
})

describe('AI spending', () => {
  it('a monthly limit protects the free hosting, with your own key it is the one that is set', () => {
    const gateway = { ANTHROPIC_API_KEY: 'x', ANTHROPIC_BASE_URL: 'https://site.example/.netlify/ai/' }
    expect(aiFromEnv(gateway).monthLimit).toBe(1)
    expect(aiFromEnv({ ...gateway, AI_MONTH_LIMIT: '0.5' }).monthLimit).toBe(0.5)
    expect(aiFromEnv({ ...gateway, AI_MONTH_LIMIT: '3' }).monthLimit).toBe(1.2)
    expect(aiFromEnv({ ANTHROPIC_API_KEY: 'x' }).monthLimit).toBeNull()
    expect(aiFromEnv({ ANTHROPIC_API_KEY: 'x', AI_MONTH_LIMIT: '3' }).monthLimit).toBe(3)
  })
  it('at the monthly limit no new goal starts', async () => {
    app = createApp({ db, ai: { ...townAi(), monthLimit: 1 }, env, start: async () => {} })
    const cookie = await loginAs('review-test')
    const goal = 'Find 8 reliable solar installers near Hanumakonda.'
    await db.rows(`INSERT INTO steps (agent, action, summary, cost_usd, created_at) VALUES ('planner', 'x', 'x', 5, now() - interval '31 days'), ('planner', 'x', 'x', 0.9, now() - interval '3 days')`)
    expect((await call('/runs', { cookie })).json).toMatchObject({ ai: { month: 0.9, limit: 1 }, listsFor: [] })
    expect((await call('/runs', { cookie, body: { goal } })).status).toBe(200)
    await db.rows(`INSERT INTO steps (agent, action, summary, cost_usd) VALUES ('planner', 'x', 'x', 0.1)`)
    expect((await call('/runs', { cookie, body: { goal } })).json.error).toContain('$1.00 for 30 days')
  })
})

describe('the whole way, from the typed goal to a tester who joins', () => {
  it('works through the same calls the screens make', async () => {
    const cookie = await loginAs('review-test')
    expect((await call('/lookups', { cookie, body: { source: 'pmsuryaghar', state: 'TELANGANA', district: 'HANUMAKONDA', text: portalText(), day: '2026-12-20' } })).json).toEqual({ read: 10, unit: 'vendors' })
    expect((await call('/runs', { cookie })).json.listsFor).toEqual(['HANUMAKONDA'])
    const { id } = (await call('/runs', { cookie, body: { goal: 'Find 8 reliable solar installers near Hanumakonda and get them to join us.' } })).json
    expect((await call('/runs', { cookie, body: { goal: 'Another goal at the same time please' } })).status).toBe(409)
    await busy
    expect((await call(`/runs/${id}`, { cookie })).json).toMatchObject({ run: { status: 'ready', stage: 'done' }, counts: { picked: 8 } })

    const leads = await call(`/runs/${id}/leads`, { cookie })
    expect(leads.json.leads).toHaveLength(10)
    expect(leads.text).not.toMatch(/90000000\d\d/) // phones are shortened on screen
    // The evidence carries the day of the lookup, not the day of the run
    expect(leads.json.leads[0].evidence.find((e: { method: string }) => e.method === 'hand').seenAt).toMatch(/^2026-12-20/)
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
    // The screens ask for several things at once. The link must lead to the real address of the site there too.
    const many = await app.request(`https://our-site.example/api/many?path=/runs/${id}/campaigns&path=/runs`, { headers: { cookie } })
    expect((await many.json())[0].body.campaigns[0].testers[0].link).toBe(`https://our-site.example/join/${token}`)

    // From here on the tester's phone, without a login
    expect((await call(`/join/${token}`)).json).toMatchObject({ open: true, name: 'Asha', lang: 'te' })
    await call(`/join/${token}/open`, { body: {} })
    const joined = await call(`/join/${token}`, { body: { name: 'Asha Verma', phone: '9000000077', kind: 'contractor', district: 'WARANGAL', years: 3, skills: ['rooftop'], consent: true, consentText: TEXT.te.consent, showOnBoard: true } })
    const board = await call(`/board/${joined.json.code}`)
    expect(board.json).toMatchObject({ district: 'WARANGAL', me: { points: 70, name: 'Asha' } })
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

  it('a wrong quote from an older version is taken again from the saved copy', async () => {
    const cookie = await loginAs('review-test')
    await addLookup(db)
    const { id } = (await call('/runs', { cookie, body: { goal: 'Find 8 reliable solar installers near Hanumakonda.' } })).json
    await busy
    type Shown = { name: string; evidence: { kind: string; quote: string }[] }
    const quotes = async () => ((await call(`/runs/${id}/leads`, { cookie })).json.leads as Shown[]).flatMap((l) => l.evidence.filter((e) => e.kind === 'state_list').map((e) => `${l.name}: ${e.quote}`))
    const right = await quotes()
    expect(right.length).toBeGreaterThan(5)
    // The row of a neighbour, and a quote that runs into the next row
    await db.rows(`UPDATE evidence SET data = data || '{"quote": "9 | Some Other Firm | Lake Road"}'::jsonb WHERE kind = 'state_list'`)
    expect(await quotes()).toEqual(right)
    await db.rows(`UPDATE evidence SET data = data || jsonb_build_object('quote', '1 | ' || (data->>'name') || ' | Lake Road / 2 | Some Other Firm') WHERE kind = 'state_list'`)
    expect(await quotes()).toEqual(right)
  })
})

describe('several questions in one request', () => {
  const many = (paths: string[], cookie?: string) => call(`/many?${new URLSearchParams(paths.map((p) => ['path', p]))}`, { cookie })
  it('gives the same answers as one by one', async () => {
    const cookie = await loginAs('admin-test')
    await addLookup(db)
    await call('/runs', { cookie, body: { goal: 'Find 8 reliable solar installers near Hanumakonda' } })
    await busy
    const paths = ['/me', '/runs', '/runs/1', '/runs/1?after=5', '/runs/1/leads', '/runs/1/campaigns', '/runs/1/checks', '/lookups', '/data', '/snapshots/1/view']
    const { json } = await many(paths, cookie)
    for (const [i, p] of paths.entries()) expect(json[i], p).toEqual({ status: 200, body: (await call(p, { cookie })).json })
    expect(json[3].body.steps.length).toBeLessThan(json[2].body.steps.length)
  })
  it('gives no more rights than one by one', async () => {
    expect((await many(['/me', '/runs'])).status).toBe(401)
    const status = async (paths: string[], cookie: string) => (await many(paths, cookie)).json.map((x: { status: number }) => x.status)
    expect(await status(['/me', '/people', '/runs/99'], await loginAs('review-test'))).toEqual([200, 403, 404])
    // Only what the pages read: no text of a saved copy with full phone numbers, no question inside a question
    expect(await status(['/people', '/snapshots/1', '/many?path=/me', '/./many?path=/me', '/../api/many', '/logout', 'https://example.com/'], await loginAs('admin-test'))).toEqual([200, 404, 404, 404, 404, 404, 404])
    expect((await many(Array(21).fill('/me'), await loginAs('admin-test'))).status).toBe(400)
  })
})

describe('small things that must not go wrong', () => {
  it('shortens phones and emails in quotes', () => {
    expect(maskText('sales.team@hillpeak.inservice.team@hillpeak.in')).toBe('sa••@hi••@hillpeak.in')
    expect(maskText('Office 09000000011, 0870-2444646')).toBe('Office 90••••••11, 0870-2444646')
    expect(maskText('Call 90000 00011 or +91 9000000012, info@lake.in, boss[at]lake[dot]in')).toBe('Call 90••••••11 or 90••••••12, in••@lake.in, bo••[at]lake[dot]in')
    expect(maskText('Hanumakonda 506001, 237 installations, 1-2-345')).toBe('Hanumakonda 506001, 237 installations, 1-2-345')
    expect(maskText('Call 9000 000 011, 900-000-0012 or +91 9000-000-013')).toBe('Call 90••••••11, 90••••••12 or 90••••••13')
    const address = 'H.No 6-1-99 506001, 8-7-650 506001, Plot 900 506 001'
    expect(maskText(address)).toBe(address)
  })
  it('a form error is a sentence for people, never the words of the checker', async () => {
    const form = { name: 'Asha Verma', phone: '9000000077', kind: 'freelancer', district: 'WARANGAL', years: 3, skills: [], consent: true, consentText: TEXT.te.consent, showOnBoard: true }
    const error = async (over: object) => (await call('/join/some-link', { body: { ...form, ...over } })).json.error as string
    for (const years of [2010, 2.5, -3, 'ten']) expect(await error({ years })).toBe('Please write your years of experience as a whole number from 0 to 60, or leave it empty.')
    expect(await error({ years: null })).toBe('This link does not work any more.')
    expect(await error({ name: 'A' })).toBe('Please write your name.')
    expect(await error({ kind: 'robot' })).toBe('Something in the form is not right. Please check the fields and try again.')
    const texts = { english: { first: '', followup: '' }, regional: { first: '', followup: '' } }
    for (const places of [0, 2.5, 9000, null]) expect(EditForm.safeParse({ angle: 'Same angle', offer: [], places, texts }).error!.issues[0]!.message).toBe('Please write the places as a whole number from 1 to 5,000.')
  })
  it('shows which goal has checked answers, also on the page of another goal', async () => {
    const cookie = await loginAs('review-test')
    await db.rows(`INSERT INTO runs (goal, created_by) VALUES ('Goal one', 'Mani'), ('Goal two', 'Mani')`)
    await db.rows(`INSERT INTO hand_checks (run_id, kind, subject, claim, verdict) VALUES (1, 'k', 's', 'a', 'right'), (1, 'k', 's', 'b', 'wrong'), (1, 'k', 's', 'c', NULL)`)
    const { runs } = (await call('/runs', { cookie })).json as { runs: { id: number; checked: number }[] }
    expect(runs.map((r) => [r.id, r.checked])).toEqual([[2, 0], [1, 2]])
    expect((await call('/runs/2/checks', { cookie })).json.elsewhere).toEqual([{ goal: 1, checked: 2, right: 1 }])
    expect((await call('/runs/1/checks', { cookie })).json.elsewhere).toEqual([])
  })
  it('shows a mistake from the hand check on the page of that firm, and nowhere else', async () => {
    const cookie = await loginAs('review-test')
    await addLookup(db)
    await call('/runs', { cookie, body: { goal: 'Find 8 reliable solar installers near Hanumakonda' } })
    await busy
    const checks = (await call('/runs/1/checks', { cookie })).json.checks as { id: number; kind: string; subject: string; url: string }[]
    const say = async (kind: string, verdict: string, note: string) => {
      const c = checks.find((x) => x.kind === kind)!
      expect((await call(`/checks/${c.id}`, { cookie, body: { verdict, note } })).status).toBe(200)
      return c
    }
    const summary = await say('Summary', 'wrong', 'The website does show an email, sales@some-firm.in')
    const record = await say('Record read from a page', 'unclear', '')
    await say('Address comparison', 'right', 'Fine')
    type Shown = { name: string; evidence: { name: string; url: string }[]; mistakes: { kind: string; verdict: string; note: string | null; subject: string }[] }
    const leads = (await call('/runs/1/leads', { cookie })).json.leads as Shown[]
    const shown = leads.flatMap((l) => l.mistakes.map((m) => ({ firm: l, ...m }))).sort((a, b) => a.kind.localeCompare(b.kind))
    expect(shown.map((m) => [m.kind, m.verdict, m.note])).toEqual([['Record read from a page', 'unclear', null], ['Summary', 'wrong', 'The website does show an email, sa••@some-firm.in']])
    expect(shown[0]!.firm.evidence.some((e) => e.name === record.subject && e.url === record.url)).toBe(true)
    expect(shown[1]!.firm.name).toBe(summary.subject)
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
