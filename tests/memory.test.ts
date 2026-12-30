import { beforeEach, describe, expect, it, vi } from 'vitest'

/** What the browser keeps, so that pages open without waiting. The server here answers when the test says so. */

class Storage {
  items = new Map<string, string>()
  getItem = (k: string) => this.items.get(k) ?? null
  setItem = (k: string, v: string) => void this.items.set(k, v)
  removeItem = (k: string) => void this.items.delete(k)
}
let tab: Storage, browser: Storage, leaveThePage: () => void
let sent: { url: string; answer: (body: unknown, status?: number) => Promise<void>; fail: () => Promise<void> }[]
const moment = () => new Promise((r) => setTimeout(r, 0))
/** Loads the app again, as the browser does with a page */
const open = () => { vi.resetModules(); return import('../src/web/memory.ts') }
const goal = (steps: number[], created_at = 'monday') => ({ run: { id: 3, created_at }, steps: steps.map((id) => ({ id })) })
const ok = (...bodies: unknown[]) => bodies.map((body) => ({ status: 200, body }))

beforeEach(() => {
  tab = new Storage(); browser = new Storage(); sent = []
  vi.stubGlobal('sessionStorage', tab)
  vi.stubGlobal('localStorage', browser)
  vi.stubGlobal('addEventListener', (_: string, f: () => void) => { leaveThePage = f })
  vi.stubGlobal('fetch', (url: string) => new Promise((yes, no) => sent.push({
    url: decodeURIComponent(url),
    answer: async (body, status = 200) => { yes(new Response(JSON.stringify(body), { status })); await moment() },
    fail: async () => { no(new TypeError('offline')); await moment() },
  })))
})

describe('what the browser keeps', () => {
  it('sends one request after the other, and everything that waits goes into the next one', async () => {
    const m = await open()
    void m.load('/me', '/runs'); await moment()
    void m.load('/data'); void m.load('/lookups', '/data'); await moment()
    expect(sent.map((s) => s.url)).toEqual(['/api/many?path=/me&path=/runs'])
    await sent[0]!.answer(ok({ name: 'Mani' }, { runs: [] }))
    expect(m.look('/me')?.data).toEqual({ name: 'Mani' })
    expect(sent.map((s) => s.url)).toEqual(['/api/many?path=/me&path=/runs', '/api/many?path=/data&path=/lookups'])
    await sent[1]!.answer(ok({ counts: {} }, { saved: [] }))
    expect([m.look('/data')?.data, m.look('/lookups')?.data]).toEqual([{ counts: {} }, { saved: [] }])
  })
  it('never asks for more than the server answers at once', async () => {
    const m = await open()
    void m.load('/me'); await moment()
    for (let goal = 1; goal <= 6; goal++) void m.load(`/runs/${goal}`, ...m.tabsOf(goal)) // someone clicks through many goals while the server wakes up
    await sent[0]!.answer({ name: 'Mani' })
    await sent[1]!.answer(ok(...Array(12).fill({ steps: [] })))
    expect(sent.slice(1).map((s) => s.url.split('path=').length - 1)).toEqual([12, 12])
    expect(m.look('/runs/3/checks')).toBeDefined()
  })
  it('asks for the page of a visitor alone, because the shared request needs a login', async () => {
    const m = await open()
    m.loadFirst('/join/abc'); void m.load('/board/XY'); await moment()
    await sent[0]!.answer({ name: 'Asha' })
    expect(sent.map((s) => s.url)).toEqual(['/api/join/abc', '/api/board/XY'])
  })

  it('throws an older answer away when a newer question is on its way', async () => {
    const m = await open()
    void m.load('/runs/3/campaigns')
    await moment()
    void m.load('/runs/3/campaigns') // after an approval, for example
    await sent[0]!.answer({ status: 'draft' })
    expect(m.look('/runs/3/campaigns')).toBeUndefined()
    await sent[1]!.answer({ status: 'approved' })
    expect(m.look('/runs/3/campaigns')?.data).toEqual({ status: 'approved' })
  })

  it('asks only for the new steps of a log', async () => {
    const m = await open()
    void m.load('/runs/3'); await moment(); await sent[0]!.answer(goal([1, 2]))
    void m.load('/runs/3'); await moment()
    expect(sent[1]!.url).toBe('/api/runs/3?after=2')
    await sent[1]!.answer(goal([2, 3, 4]))
    expect(m.look('/runs/3')?.data).toEqual(goal([1, 2, 3, 4]))
  })
  it('does not mix the logs of two goals that had the same number', async () => {
    const m = await open()
    void m.load('/runs/3'); await moment(); await sent[0]!.answer(goal([1, 2]))
    void m.load('/runs/3'); await moment(); await sent[1]!.answer(goal([], 'after the deletion'))
    expect(sent[2]!.url).toBe('/api/runs/3')
    await sent[2]!.answer(goal([1], 'after the deletion'))
    expect(m.look('/runs/3')?.data).toEqual(goal([1], 'after the deletion'))
  })

  it('keeps the page without a connection, but not what the server says is gone', async () => {
    const m = await open()
    void m.load('/runs/3/leads'); await moment(); await sent[0]!.answer({ leads: [] })
    void m.load('/runs/3/leads'); await moment(); await sent[1]!.fail()
    expect(m.look('/runs/3/leads')).toMatchObject({ data: { leads: [] }, error: { message: 'No connection. Please check your internet and try again.' } })
    void m.load('/runs/3/leads'); await moment(); await sent[2]!.answer({ error: 'This goal does not exist.' }, 404)
    expect(m.look('/runs/3/leads')).toMatchObject({ data: null, error: { message: 'This goal does not exist.' } })
  })

  it('forgets everything when the login has ended', async () => {
    const m = await open()
    void m.load('/me', '/runs'); await moment(); await sent[0]!.answer(ok({ name: 'Mani' }, { runs: [] }))
    expect(browser.items.size).toBe(1)
    void m.load('/runs'); await moment(); await sent[1]!.answer({ error: 'Please log in.' }, 401)
    leaveThePage()
    expect([m.look('/me'), m.look('/runs'), browser.items.size]).toEqual([undefined, undefined, 0])
    expect(tab.getItem('kept')).not.toContain('Mani')
  })

  it('starts with the last answers when the page is loaded again, and only then', async () => {
    const m = await open()
    void m.load('/me', '/runs'); await moment(); await sent[0]!.answer(ok({ name: 'Mani' }, { runs: [] }))
    leaveThePage()
    const again = await open()
    expect(again.look('/runs')?.data).toEqual({ runs: [] })
    expect(again.isNew('/runs')).toBe(false) // so the page asks the server too

    tab = new Storage(); vi.stubGlobal('sessionStorage', tab) // another tab knows the name, but none of the data
    const other = await open()
    expect([other.look('/me')?.data, other.look('/runs')]).toEqual([{ name: 'Mani' }, undefined])
  })
  it('does not read what an older version of the app has kept', async () => {
    tab.setItem('kept', JSON.stringify({ version: 'https://site/assets/index-old.js', answers: [['/runs', { rows: [] }]] }))
    expect((await open()).look('/runs')).toBeUndefined()
  })

  it('reads the other pages ahead: the small ones, then the newest finished goals, nothing twice', async () => {
    const m = await open()
    void m.load('/me', '/runs/7'); await moment(); void m.fetchOthers('admin'); await moment()
    await sent[0]!.answer(ok({ name: 'Mani' }, goal([])))
    expect(sent[1]!.url).toBe('/api/many?path=/runs&path=/lookups&path=/data&path=/people')
    await sent[1]!.answer(ok({ runs: [{ id: 8, status: 'running' }, { id: 7, status: 'ready' }, { id: 6, status: 'ready' }] }, {}, {}, []))
    expect(sent[2]!.url).toBe('/api/many?path=/runs/7/leads&path=/runs/7/campaigns&path=/runs/7/checks')
    await sent[2]!.answer(ok({}, {}, {}))
    expect(sent[3]!.url).toBe('/api/many?path=/runs/6&path=/runs/6/leads&path=/runs/6/campaigns&path=/runs/6/checks')
    await sent[3]!.answer(ok(goal([]), {}, {}, {}))
    expect(sent).toHaveLength(4)
  })

  it('knows what each page needs', async () => {
    const { needs } = await open()
    expect(Object.fromEntries(['/', '/goals/3', '/goals/3/log', '/goals/3/leads', '/goals/3/nonsense', '/saved/9?name=A%20B', '/lookups', '/people', '/account', '/join/abc?lang=en', '/board/XY'].map((p) => [p, needs(p)]))).toEqual({
      '/': ['/runs'], '/goals/3': ['/runs/3'], '/goals/3/log': ['/runs/3'], '/goals/3/leads': ['/runs/3', '/runs/3/leads'], '/goals/3/nonsense': ['/runs/3'],
      '/saved/9?name=A%20B': ['/snapshots/9/view'], '/lookups': ['/lookups'], '/people': ['/people'], '/account': [], '/join/abc?lang=en': ['/join/abc'], '/board/XY': ['/board/XY'],
    })
  })
})
