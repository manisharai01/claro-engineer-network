/** Talks to the server. Every failure becomes an Error with a text a person can read. */
export class LoginNeeded extends Error {}
/** `key` is the name of the same sentence in the texts of the join page. */
export class Refused extends Error { key?: string }

export async function api<T = unknown>(path: string, options: { method?: 'GET' | 'POST' | 'PUT'; body?: unknown } = {}): Promise<T> {
  const method = options.method ?? (options.body === undefined ? 'GET' : 'POST')
  let res: Response
  try {
    res = await fetch('/api' + path, method === 'GET' ? {} : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(options.body ?? {}) })
  } catch {
    throw new Error('No connection. Please check your internet and try again.')
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string; key?: string }) | null
  if (res.status === 401 && path !== '/login') throw new LoginNeeded(data?.error)
  if (!res.ok) throw Object.assign(new Refused(data?.error ?? 'Something went wrong. Please try again.'), { key: data?.key })
  return data as T
}
export const post = <T = unknown>(path: string, body: unknown = {}) => api<T>(path, { body })
