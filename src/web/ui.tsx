import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type AnchorHTMLAttributes, type ReactNode } from 'react'
import type { Lang } from '../shared/join-text.ts'
import { ahead, isNew, keep, load, look, needs, watch } from './memory.ts'

/** Small shared pieces: the router, buttons that wait, notices and number formats. */

const listeners = new Set<() => void>()
export function go(path: string) {
  history.pushState(null, '', path)
  listeners.forEach((l) => l())
  window.scrollTo(0, 0)
}
window.addEventListener('popstate', () => listeners.forEach((l) => l()))
export function usePath() {
  const [path, set] = useState(location.pathname)
  useEffect(() => { const l = () => set(location.pathname); listeners.add(l); return () => { listeners.delete(l) } }, [])
  return path
}
/** Its page is read when the mouse rests on the link, so most of it is there at the click. */
let aim: ReturnType<typeof setTimeout>
const rest = (to: string) => { clearTimeout(aim); aim = setTimeout(() => void ahead(...needs(to)), 80) }
export const Link = ({ to, ...more }: { to: string } & AnchorHTMLAttributes<HTMLAnchorElement>) => (
  <a href={to} {...more} onPointerEnter={() => rest(to)} onPointerLeave={() => clearTimeout(aim)} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); go(to) }} />
)

/** The answer for this path. What is already here is shown at once, and the server is asked again. */
export function useLoad<T>(path: string) {
  const entry = useSyncExternalStore(watch, () => look(path))
  const reload = useCallback(() => load(path), [path])
  useEffect(() => { if (!isNew(path)) void load(path) }, [path])
  return { data: (entry?.data ?? null) as T | null, error: entry?.error ?? null, reload, setData: (d: T) => keep(path, d) }
}

/** The language of the public pages. A choice made by tapping stays for the next page and the next visit. */
export function useLang(own: Exclude<Lang, 'en'> | undefined): [Lang, (l: Lang) => void] {
  const [lang, setLang] = useState<Lang>('en')
  useEffect(() => {
    if (!own) return
    let kept: string | null = null
    try { kept = localStorage.getItem('lang') } catch { /* storage can be switched off */ }
    // The link in an English message asks for English. What a person picked on the page counts more.
    setLang((kept ?? new URLSearchParams(location.search).get('lang')) === 'en' ? 'en' : own)
  }, [own])
  useEffect(() => { document.documentElement.lang = lang }, [lang])
  return [lang, (l) => { setLang(l); try { localStorage.setItem('lang', l) } catch { /* then it is only for this page */ } }]
}

export function Button({ run, children, kind = 'plain', confirm, disabled, small }: { run: () => Promise<unknown> | void; children: ReactNode; kind?: 'main' | 'plain' | 'danger'; confirm?: string; disabled?: boolean; small?: boolean }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  return (
    <span className="btn-wrap">
      <button type="button" className={`btn ${kind} ${small ? 'small' : ''}`} disabled={busy || disabled} aria-busy={busy}
        onClick={async () => {
          if (confirm && !window.confirm(confirm)) return
          setBusy(true); setError('')
          try { await run() } catch (e) { if (mounted.current) setError((e as Error).message) } finally { if (mounted.current) setBusy(false) }
        }}>
        {busy ? 'Please wait…' : children}
      </button>
      {error && <span className="error-text" role="alert">{error}</span>}
    </span>
  )
}

export const Notice = ({ tone = 'info', children }: { tone?: 'info' | 'warn' | 'bad' | 'good'; children: ReactNode }) => <div className={`notice ${tone}`} role={tone === 'bad' ? 'alert' : tone === 'good' ? 'status' : undefined}>{children}</div>
export const Pill = ({ tone, children }: { tone: 'good' | 'warn' | 'bad' | 'grey' | 'info'; children: ReactNode }) => <span className={`pill ${tone}`}>{children}</span>
/** For visitors with a link: what they see until it opens, and when it does not. */
export const OpeningLink = ({ error }: { error: Error | null }) => (
  <main className="mobile">
    {!error ? <Loading /> : <><h1>This page does not open</h1><Notice tone="bad">{error.message}</Notice><p>If it stays like this, please ask the person who sent you the link for a new one.</p></>}
  </main>
)
/** Grey shapes where the page will be. They are seen only when the first answer takes longer than a moment. */
export const Loading = ({ error }: { error?: Error | null }) => (error ? <Notice tone="bad">{error.message}</Notice> : <div className="waiting" role="status" aria-label="Loading"><i /><i /><i /><i /></div>)
export const Out = ({ href, children }: { href: string; children: ReactNode }) => <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>

export const rs = (n: number) => '₹' + n.toLocaleString('en-IN')
export const usd = (n: number) => (n === 0 ? '$0' : n < 0.01 ? '<$0.01' : '$' + n.toFixed(2))
export const day = (d: string) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
export const clock = (d: string) => new Date(d).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
export { listOf as list, placeName as place } from '../shared/types.ts'
