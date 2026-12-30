/** Talks to the server. Every failure becomes an Error with a text a person can read. */
export class LoginNeeded extends Error {}
/** The server answered no. `key` is the name of the same sentence in the texts of the join page. */
export class Refused extends Error { status = 0; key?: string }

export function failure(status: number, body: unknown): Error {
  const said = body as { error?: string; key?: string } | null
  if (status === 401) return new LoginNeeded(said?.error)
  return Object.assign(new Refused(said?.error ?? 'Something went wrong. Please try again.'), { status, key: said?.key })
}

/**
 * One request after the other. When a second one comes while the first is still open, Netlify starts one more copy of the
 * server for it, and that takes seconds. Nobody waits longer than five seconds for the request before, it may hang.
 */
let before: Promise<unknown> = Promise.resolve()
function inLine<T>(job: () => Promise<T>): Promise<T> {
  const mine = Promise.race([before, new Promise((r) => setTimeout(r, 5000))]).then(job)
  before = mine.catch(() => {})
  return mine
}

/** The path can also be a function, which is asked when it is the turn of this request. */
export async function api<T = unknown>(path: string | (() => string), options: { method?: 'GET' | 'POST' | 'PUT'; body?: unknown } = {}): Promise<T> {
  const method = options.method ?? (options.body === undefined ? 'GET' : 'POST')
  let res: Response
  try {
    res = await inLine(() => fetch('/api' + (typeof path === 'string' ? path : path()), method === 'GET' ? {} : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(options.body ?? {}) }))
  } catch {
    throw new Error('No connection. Please check your internet and try again.')
  }
  const data = (await res.json().catch(() => null)) as T | null
  // A wrong password also answers 401, but there the text of the server counts
  if (!res.ok) throw path === '/login' ? failure(400, data) : failure(res.status, data)
  return data as T
}
export const post = <T = unknown>(path: string, body: unknown = {}) => api<T>(path, { body })
