import { createHash } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import * as cheerio from 'cheerio'
import { POLICY } from '../../shared/policy.ts'
import type { Ctx } from '../llm.ts'
import { logStep } from '../log.ts'
import { pdfToPages } from './pdf.ts'

/**
 * Reads public pages politely: says who it is, follows robots.txt, waits between calls to one site,
 * tries again when a site stumbles, and falls back to the last good copy or the Internet Archive
 * when the site stays down. Every page that is used is kept as proof.
 */

export const USER_AGENT = 'Mozilla/5.0 (compatible; EngineerNetworkDemo/0.1; hiring assignment, reads public vendor lists)'

export interface Page {
  text: string
  url: string
  /** 'hand': the site did not answer, and a person had added the file. */
  method: 'auto' | 'archive' | 'hand'
  snapshotId: number
  hash: string
  fetchedAt: Date
}
export class SourceDown extends Error {}
export class NotAllowed extends Error {}

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>
export interface NetOptions {
  fetcher?: Fetcher
  /** Sites to treat as down. Used in tests and to show recovery in a demo. */
  pretendDown?: string[]
  pauseMs?: number
  timeoutMs?: number
  downloadMs?: number
}

export const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 24)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Pages come from the open web, so an address inside our own network is never opened. */
export async function assertPublic(raw: string, resolve = true): Promise<URL> {
  const u = new URL(raw)
  if (!/^https?:$/.test(u.protocol)) throw new NotAllowed('Only web pages can be opened.')
  if (u.port && !['80', '443'].includes(u.port)) throw new NotAllowed('Only normal web ports can be opened.')
  const host = u.hostname.toLowerCase()
  if (isIP(host.replace(/^\[|\]$/g, '')) || !host.includes('.') || /\.(local|localhost|internal|test|lan)$/.test(host)) throw new NotAllowed('That is not a public website.')
  if (resolve) {
    const found = await lookup(host, { all: true }).catch(() => { throw new SourceDown(`${host} does not exist`) })
    if (found.some((a) => /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|::$|f[cd]|fe80)/i.test(a.address))) throw new NotAllowed('That is not a public website.')
  }
  return u
}

const lastCall = new Map<string, number>()
async function bePolite(host: string, pauseMs: number) {
  const next = (lastCall.get(host) ?? 0) + pauseMs
  const now = Date.now()
  lastCall.set(host, Math.max(now, next))
  if (next > now) await sleep(next - now)
}

/** One request with a time limit. Follows redirects itself so each hop is checked. */
export async function politeFetch(url: string, init: RequestInit = {}, net: NetOptions = {}): Promise<Response> {
  const go = net.fetcher ?? fetch
  let target = url
  for (let hop = 0; hop < 5; hop++) {
    const u = await assertPublic(target, !net.fetcher)
    if (net.pretendDown?.some((h) => u.hostname === h || u.hostname.endsWith('.' + h))) throw new SourceDown(`${u.hostname} is switched off for this demo`)
    await bePolite(u.hostname, net.pauseMs ?? POLICY.fetch.pauseMs)
    const stop = new AbortController()
    const waiting = setTimeout(() => stop.abort(new SourceDown(NO_ANSWER)), net.timeoutMs ?? POLICY.fetch.timeoutMs)
    const res = await go(target, {
      ...init, redirect: 'manual', signal: stop.signal,
      headers: { 'user-agent': USER_AGENT, accept: '*/*', ...init.headers },
    }).finally(() => clearTimeout(waiting))
    // The site is awake. A big file on a slow line gets more time.
    setTimeout(() => stop.abort(new SourceDown('the download took too long')), net.downloadMs ?? POLICY.fetch.downloadMs).unref()
    const to = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null
    if (!to) return res
    target = new URL(to, target).href
    if (init.method === 'POST') init = { ...init, method: 'GET', body: undefined }
  }
  throw new SourceDown('Too many redirects')
}

const robots = new Map<string, Promise<string[]>>()
export const forgetRobots = () => robots.clear()

/**
 * The paths a site asks every robot to stay away from. No robots.txt means no such wish. A site that
 * does not even answer this question counts as down, as the robots.txt standard (RFC 9309) asks.
 */
function disallowed(origin: string, net: NetOptions): Promise<string[]> {
  let p = robots.get(origin)
  if (!p) {
    p = politeFetch(origin + '/robots.txt', {}, net).then(async (r) => {
      if (r.status >= 500) throw new SourceDown(`the site answered ${r.status}`)
      return r.ok ? parseRobots(await r.text()) : []
    })
    robots.set(origin, p)
    p.catch(() => robots.delete(origin))
  }
  return p
}

export function parseRobots(text: string): string[] {
  if (/<html|<!doctype/i.test(text)) return []
  const rules: string[] = []
  let forUs = false
  let inAgents = false
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim()
    const [k, ...rest] = line.split(':')
    const v = rest.join(':').trim()
    if (/^user-agent$/i.test(k ?? '')) {
      forUs = inAgents ? forUs || v === '*' : v === '*'
      inAgents = true
    } else if (line) {
      inAgents = false
      if (forUs && /^disallow$/i.test(k ?? '') && v) rules.push(v)
    }
  }
  return rules
}

const blockedBy = (path: string, rules: string[]) =>
  rules.find((r) => new RegExp('^' + r.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replaceAll('*', '.*').replace(/\$$/, '$')).test(path))

export async function assertRobots(url: string, net: NetOptions = {}) {
  const u = await assertPublic(url, false)
  const rule = blockedBy(u.pathname + u.search, await disallowed(u.origin, net))
  if (rule) throw new NotAllowed(`${u.hostname} asks robots not to read this page (${rule}).`)
}

async function bodyOf(res: Response): Promise<Uint8Array> {
  const size = Number(res.headers.get('content-length') ?? 0)
  if (size > POLICY.fetch.maxBytes) throw new SourceDown('The file is too big')
  const bytes = new Uint8Array(await res.arrayBuffer())
  if (bytes.length > POLICY.fetch.maxBytes) throw new SourceDown('The file is too big')
  return bytes
}

/** The words in a downloaded page or PDF. Throws when there is nothing to read in it. */
export async function textOf(bytes: Uint8Array): Promise<string> {
  const isPdf = new TextDecoder('latin1').decode(bytes.slice(0, 5)) === '%PDF-'
  const text = isPdf ? (await pdfToPages(bytes)).map((p, i) => `[page ${i + 1}]\n${p}`).join('\n') : new TextDecoder().decode(bytes)
  if (text.replace(/\[page \d+\]|\s/g, '').length < 80) throw new SourceDown(isPdf ? 'The PDF has no readable text, it is probably a scan' : 'The page is empty')
  return text
}

/** Reads a page or PDF and keeps a copy. The heart of "recovers when a site is down". */
export async function readPage(ctx: Ctx, sourceKey: string, url: string, net: NetOptions = {}): Promise<Page> {
  const t0 = Date.now()
  const old = await ctx.db.one<{ id: number; content: string; hash: string; method: 'auto' | 'hand'; fetched_at: Date }>(
    `SELECT id, content, hash, method, fetched_at FROM snapshots WHERE source_key = $1 AND url = $2 ORDER BY fetched_at DESC, id DESC LIMIT 1`, [sourceKey, url])
  let problem = ''
  try {
    for (let attempt = 0; attempt <= POLICY.fetch.retries; attempt++) {
      if (attempt) await sleep((net.pauseMs ?? 1000) * 2 ** attempt)
      try {
        await assertRobots(url, net)
        const res = await politeFetch(url, {}, net)
        if (res.status >= 500 || res.status === 429) throw new SourceDown(`the site answered ${res.status}`)
        if (!res.ok) { problem = `the site answered ${res.status}`; break }
        const raw = await textOf(await bodyOf(res))
        const text = sourceKey.startsWith('web:') ? slimHtml(raw) : raw
        const page = await keep(ctx, sourceKey, url, text, 'auto')
        await logStep(ctx.db, ctx.runId, {
          agent: 'scout', action: 'reads a page', url, ms: Date.now() - t0,
          summary: `Read ${hostOf(url)}: ${text.length.toLocaleString('en-IN')} characters${attempt ? `, worked on try ${attempt + 1}` : ''}`,
        })
        return page
      } catch (e) {
        if (e instanceof NotAllowed) throw e
        problem = reasonOf(e)
        // Some sites are closed to other countries and stay silent. Waiting again and again would hold up the whole run.
        if (problem === NO_ANSWER && (old || attempt)) break
      }
    }
  } catch (e) {
    if (e instanceof NotAllowed) {
      await logStep(ctx.db, ctx.runId, { agent: 'scout', action: 'reads a page', status: 'warn', url, summary: `Did not open ${hostOf(url)}: ${e.message}` })
      throw e
    }
    problem = reasonOf(e)
  }

  if (old) {
    const day = new Date(old.fetched_at).toISOString().slice(0, 10)
    await logStep(ctx.db, ctx.runId, {
      agent: 'scout', action: 'recovers', status: 'warn', url, ms: Date.now() - t0,
      summary: `${hostOf(url)} could not be opened (${problem}). Using ${old.method === 'hand' ? 'the file a person added, saved on' : 'our copy from'} ${day}.`,
    })
    return { text: old.content, url, method: old.method, snapshotId: old.id, hash: old.hash, fetchedAt: new Date(old.fetched_at) }
  }

  const archived = await fromArchive(url, net).catch(() => null)
  if (archived) {
    const page = await keep(ctx, sourceKey, archived.url, archived.text, 'archive')
    await logStep(ctx.db, ctx.runId, { agent: 'scout', action: 'recovers', status: 'warn', url: archived.url, ms: Date.now() - t0, summary: `${hostOf(url)} could not be opened (${problem}). Using the Internet Archive copy from ${archived.date}.` })
    return page
  }
  await logStep(ctx.db, ctx.runId, { agent: 'scout', action: 'reads a page', status: 'error', url, ms: Date.now() - t0, summary: `${hostOf(url)} could not be opened (${problem}) and there is no older copy.` })
  throw new SourceDown(problem)
}

/** Company pages can be a megabyte of scripts. The saved copy keeps the words and the links. */
export function slimHtml(html: string): string {
  const $ = cheerio.load(html)
  $('script,style,noscript,svg,iframe,template,link,meta').remove()
  $('*').contents().filter((_, n) => n.type === 'comment').remove()
  $('*').each((_, el) => { for (const name of Object.keys((el as { attribs?: Record<string, string> }).attribs ?? {})) if (name !== 'href') $(el).removeAttr(name) })
  return $.html().replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n')
}

export async function keep(ctx: Ctx, sourceKey: string, url: string, text: string, method: 'auto' | 'archive'): Promise<Page> {
  const hash = sha(text)
  const row = await ctx.db.one<{ id: number; fetched_at: Date }>(
    `INSERT INTO snapshots (source_key, url, content, hash, method) VALUES ($1, $2, $3, $4, $5) RETURNING id, fetched_at`,
    [sourceKey, url, text.replaceAll('\u0000', ''), hash, method])
  return { text, url, method, snapshotId: row!.id, hash, fetchedAt: new Date(row!.fetched_at) }
}

async function fromArchive(url: string, net: NetOptions): Promise<{ text: string; url: string; date: string } | null> {
  const res = await politeFetch('https://archive.org/wayback/available?url=' + encodeURIComponent(url), {}, { ...net, pretendDown: [] })
  const hit = ((await res.json()) as { archived_snapshots?: { closest?: { timestamp: string; status: string } } }).archived_snapshots?.closest
  if (!hit || hit.status !== '200') return null
  const at = `https://web.archive.org/web/${hit.timestamp}id_/${url}`
  const page = await politeFetch(at, {}, { ...net, pretendDown: [] })
  if (!page.ok) return null
  const t = hit.timestamp
  return { text: await textOf(await bodyOf(page)), url: at, date: `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}` }
}

export const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, '') } catch { return url } }

export const NO_ANSWER = 'no answer in time'
const IN_WORDS: Record<string, string> = {
  UND_ERR_CONNECT_TIMEOUT: NO_ANSWER, UND_ERR_HEADERS_TIMEOUT: NO_ANSWER, UND_ERR_BODY_TIMEOUT: NO_ANSWER, ETIMEDOUT: NO_ANSWER,
  ECONNREFUSED: 'it refuses the connection', ECONNRESET: 'it broke off the connection', UND_ERR_SOCKET: 'it broke off the connection',
  ENOTFOUND: 'the address does not exist', CERT_HAS_EXPIRED: 'its security certificate has expired',
}
export function reasonOf(e: unknown): string {
  const err = e as Error & { cause?: { code?: string } }
  const code = err.cause?.code
  if (code && /CERT|SIGNATURE|TLS/.test(code) && !IN_WORDS[code]) return 'its security certificate is not valid'
  return (code && (IN_WORDS[code] ?? code)) || err.message || 'unknown problem'
}
