import { useState, type FormEvent } from 'react'
import { api, LoginNeeded, post } from './api.ts'
import Data from './pages/Data.tsx'
import Goal from './pages/Goal.tsx'
import Goals from './pages/Goals.tsx'
import Lookups from './pages/Lookups.tsx'
import type { Me } from './types.ts'
import { go, Link, Loading, Notice, useLoad, usePath } from './ui.tsx'

function Login({ done }: { done: () => void }) {
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true); setError('')
    try { await post('/login', { name, password }); done() } catch (x) { setError((x as Error).message); setBusy(false) }
  }
  return (
    <main className="login">
      <h1>Engineer Network</h1>
      <p className="muted">Finds solar installers, checks them and prepares the invitation. A person approves everything that goes out.</p>
      <form onSubmit={submit} className="card">
        <label>Your name<input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required minLength={2} /><small>Shown next to everything you approve.</small></label>
        <label>Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required /></label>
        {error && <Notice tone="bad">{error}</Notice>}
        <button className="btn main" disabled={busy}>{busy ? 'Please wait…' : 'Log in'}</button>
      </form>
      <p className="muted small">Demo for a hiring assignment. Not an official Claro Energy product.</p>
    </main>
  )
}

export default function Team() {
  const path = usePath()
  const me = useLoad<Me>(() => api('/me'), [])
  if (me.error instanceof LoginNeeded) return <Login done={() => { void me.reload() }} />
  if (!me.data) return <main className="page"><Loading error={me.error} /></main>
  const [, first, second, third] = path.split('/')
  const logout = async () => { await post('/logout'); go('/'); await me.reload() }
  return (
    <>
      <header className="top">
        <Link to="/" className="brand"><img src="/icon.svg" alt="" width="26" height="26" />Engineer Network</Link>
        <nav aria-label="Main">
          <Link to="/" aria-current={!first || first === 'goals' ? 'page' : undefined}>Goals</Link>
          <Link to="/lookups" aria-current={first === 'lookups' ? 'page' : undefined}>Lookups</Link>
          <Link to="/data" aria-current={first === 'data' ? 'page' : undefined}>Data</Link>
        </nav>
        <span className="who">{me.data.name}<button className="linklike" onClick={() => void logout()}>Log out</button></span>
      </header>
      <main className="page">
        {me.data.ai === 'missing' && <Notice tone="warn">No AI is connected yet, so a new goal cannot start. The README explains how to connect one.</Notice>}
        {me.data.ai === 'local' && <Notice tone="info">This copy runs on a small local test model ({me.data.models.fast}). Its results are only good for trying the screens.</Notice>}
        {first === 'goals' && second ? <Goal id={Number(second)} tab={third ?? 'log'} key={second} />
          : first === 'lookups' ? <Lookups />
            : first === 'data' ? <Data admin={me.data.role === 'admin'} />
              : <Goals ready={me.data.ai !== 'missing'} />}
      </main>
    </>
  )
}
