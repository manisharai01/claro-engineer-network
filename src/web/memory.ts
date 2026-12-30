import { api, failure, LoginNeeded, Refused } from './api.ts'
import type { Me, Person, RunInfo, RunLine } from './types.ts'

/**
 * Keeps what the server has answered, so a page that was read once is on the screen at once.
 * Every page still asks again when it opens, and changes only when the new answer is there.
 */
export interface Kept { data: unknown; error: Error | null; at: number }
const kept = new Map<string, Kept>()
/** The newest question for each path. An older answer that comes late is thrown away. */
const asked = new Map<string, Promise<void>>()

const watchers = new Set<() => void>()
export const watch = (tell: () => void) => { watchers.add(tell); return () => { watchers.delete(tell) } }
const tellAll = () => watchers.forEach((tell) => tell())
export const look = (path: string) => kept.get(path)

/* ---------- What stays for the next visit ---------- */

/** Everything stays while the tab is open, also when the page is loaded again. The browser deletes it with the tab. */
const TAB = 'kept'
/** Only who is logged in here stays longer, so the frame of the app is there at once. It is no proof of a login, the server checks that. */
const ME = 'me'
/** A new version of the app does not read what an older one has kept. */
const VERSION = import.meta.url
try {
  const old = JSON.parse(sessionStorage.getItem(TAB) ?? 'null') as { version: string; answers: [string, unknown][] } | null
  if (old?.version === VERSION) for (const [path, data] of old.answers) kept.set(path, { data, error: null, at: 0 })
  const me = JSON.parse(localStorage.getItem(ME) ?? 'null') as Me | null
  if (me) kept.set('/me', { data: me, error: null, at: 0 })
} catch { /* storage can be switched off, then every visit starts empty */ }
addEventListener('pagehide', () => {
  const answers = [...kept].filter(([, k]) => k.data).map(([path, k]) => [path, k.data])
  try { sessionStorage.setItem(TAB, JSON.stringify({ version: VERSION, answers })) } catch { /* too much for the browser */ }
})

export function keep(path: string, data: unknown, error: Error | null = null) {
  kept.set(path, { data, error, at: Date.now() })
  if (path === '/me' && !error) try { localStorage.setItem(ME, JSON.stringify(data)) } catch { /* see above */ }
  tellAll()
}

/** After a logout nothing stays. After deleting the data only the person who is logged in stays. */
export function forget({ me }: { me: boolean }) {
  asked.clear()
  for (const path of [...kept.keys()]) if (me || path !== '/me') kept.delete(path)
  try { sessionStorage.removeItem(TAB); if (me) localStorage.removeItem(ME) } catch { /* see above */ }
  tellAll()
}

/* ---------- Asking the server ---------- */

/** The log of a goal is long and only grows, so only its new steps are sent. */
const logOf = (path: string) => (/^\/runs\/\d+$/.test(path) ? (kept.get(path)?.data as RunInfo | null | undefined) : null)
function question(path: string): string {
  const last = logOf(path)?.steps.at(-1)
  return last ? `${path}?after=${last.id}` : path
}

/**
 * What is wanted while another request is still open goes out together, as the next request.
 * The server answers up to 20 questions at once, so a bundle that has 10 takes no more.
 */
const FULL = 10
interface Bundle { paths: Set<string>; done: Promise<void> }
let next: Bundle | null = null
function bundle(): Bundle {
  const paths = new Set<string>()
  const done: Promise<void> = api<unknown>(() => {
    if (next?.paths === paths) next = null
    return paths.size === 1 ? question([...paths][0]!) : `/many?${new URLSearchParams([...paths].map((p) => ['path', question(p)]))}`
  }).then(
    (all) => (paths.size === 1 ? [all] : (all as { status: number; body: unknown }[]).map((a) => (a.status < 400 ? a.body : failure(a.status, a.body)))),
    (e: Error) => [...paths].map(() => e),
  ).then((all) => {
    // Only the answer to the newest question counts
    const mine = [...paths].map((path, i) => ({ path, answer: all[i] })).filter(({ path }) => asked.get(path) === done)
    if (mine.some(({ answer }) => answer instanceof LoginNeeded)) return forget({ me: true })
    for (const { path, answer } of mine) { asked.delete(path); take(path, answer) }
  })
  return { paths, done }
}

function take(path: string, answer: unknown) {
  const old = kept.get(path)?.data ?? null, log = logOf(path)
  // Without a connection the page keeps its last good answer. What the server says is gone, is gone.
  if (answer instanceof Error) return keep(path, answer instanceof Refused && answer.status < 500 ? null : old, answer)
  if (!log) return keep(path, answer)
  const now = answer as RunInfo
  // After a deletion the numbers of the goals start again. Then this is another goal, and its whole log is needed.
  if (now.run.created_at !== log.run.created_at) { kept.delete(path); return void load(path) }
  keep(path, { ...now, steps: [...log.steps, ...now.steps.filter((s) => s.id > (log.steps.at(-1)?.id ?? 0))] })
}

/** The pages of visitors are asked for alone, the shared request is only for people with a login. */
const forVisitors = (path: string) => /^\/(join|board)\//.test(path)

/** Reads all these paths, with as few requests as possible. */
export function load(...paths: string[]): Promise<void> {
  if (next && next.paths.size >= FULL) next = null
  const mine = paths.some(forVisitors) ? bundle() : (next ??= bundle())
  for (const path of paths) {
    // An old failure is not shown again while the next try is on its way
    if (!kept.get(path)?.data) kept.delete(path)
    mine.paths.add(path)
    asked.set(path, mine.done)
  }
  tellAll()
  return mine.done
}
/** The first request of a visit. It leaves while the screens are still loading. */
export function loadFirst(address: string) {
  const paths = needs(address)
  void load(...(paths.some(forVisitors) ? paths : ['/me', ...paths]))
}

/** Reads only what is not here yet and not on its way. */
export async function ahead(...paths: string[]): Promise<void> {
  const missing = paths.filter((p) => !kept.get(p)?.data && !asked.has(p))
  if (missing.length) await load(...missing)
}

/** For a page that opens: an answer from a moment ago is new enough. */
export const isNew = (path: string) => asked.has(path) || Date.now() - (kept.get(path)?.at ?? 0) < 3000

/* ---------- Before a page is opened ---------- */

export const TABS = ['leads', 'campaigns', 'checks'] as const
export const tabsOf = (goal: number | string) => TABS.map((t) => `/runs/${goal}/${t}`)

/** What the page at this address reads from the server. */
export function needs(address: string): string[] {
  const [, first = '', second, third] = address.split(/[?#]/)[0]!.split('/')
  if (second && (first === 'join' || first === 'board')) return [`/${first}/${second}`]
  if (second && first === 'saved') return [`/snapshots/${second}/view`]
  if (second && first === 'goals') return [`/runs/${second}`, ...tabsOf(second).filter((path) => path.endsWith(`/${third}`))]
  if (first === 'account') return []
  return [['lookups', 'data', 'people'].includes(first) ? `/${first}` : '/runs']
}

/** Reads the other pages while the person looks at the first one, so that they open without waiting. Most used first. */
export async function fetchOthers(role: Person['role']): Promise<void> {
  await ahead('/runs', '/lookups', '/data', ...(role === 'admin' ? ['/people'] : []))
  const goals = (kept.get('/runs')?.data as { runs: RunLine[] } | null | undefined)?.runs ?? []
  for (const g of goals.filter((r) => r.status === 'ready').slice(0, 4)) await ahead(`/runs/${g.id}`, ...tabsOf(g.id))
}
