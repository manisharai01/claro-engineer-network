import { useEffect, useState, type FormEvent } from 'react'
import { post } from './api.ts'
import { fetchOthers, forget, load, look, needs } from './memory.ts'
import Account from './pages/Account.tsx'
import Data from './pages/Data.tsx'
import Goal from './pages/Goal.tsx'
import Goals from './pages/Goals.tsx'
import Lookups from './pages/Lookups.tsx'
import People from './pages/People.tsx'
import Saved from './pages/Saved.tsx'
import type { Me } from './types.ts'
import { go, Link, Notice, useLoad, usePath } from './ui.tsx'

function Login() {
  const [login, setLogin] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true); setError('')
    try {
      await post('/login', { login, password })
      // The first page comes together with the name, so there is nothing to wait for after this
      await load('/me', ...needs(location.pathname))
      if (!look('/me')?.data) throw new Error('The login did not work. Please try again.')
    } catch (x) { setError((x as Error).message); setBusy(false) }
  }
  return (
    <main className="login">
      <h1>Engineer Network</h1>
      <p className="muted">Finds solar installers, checks them and prepares the invitation. A person approves everything that goes out.</p>
      <form onSubmit={submit} className="card">
        <label>Login name<input value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} required /></label>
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
  const me = useLoad<Me>('/me')
  const role = me.data?.role
  // A saved copy opens in a tab of its own and is closed again, so nothing else is read there
  useEffect(() => { if (role && !location.pathname.startsWith('/saved/')) void fetchOthers(role) }, [role])
  // Who was never here sees the login at once. The question to the server is on its way and wakes it up meanwhile.
  if (!me.data) return <Login />
  const [, first, second, third] = path.split('/')
  const logout = async () => { await post('/logout'); forget({ me: true }); go('/') }
  return (
    <>
      <header className="top">
        <Link to="/" className="brand"><img src="/icon.svg" alt="" width="26" height="26" />Engineer Network</Link>
        <nav aria-label="Main">
          <Link to="/" aria-current={!first || first === 'goals' ? 'page' : undefined}>Goals</Link>
          <Link to="/lookups" aria-current={first === 'lookups' || first === 'saved' ? 'page' : undefined}>Lookups</Link>
          <Link to="/data" aria-current={first === 'data' ? 'page' : undefined}>Data</Link>
          {me.data.role === 'admin' && <Link to="/people" aria-current={first === 'people' ? 'page' : undefined}>People</Link>}
        </nav>
        <span className="who"><Link to="/account" aria-current={first === 'account' ? 'page' : undefined}>{me.data.name}</Link><button className="linklike" onClick={() => void logout()}>Log out</button></span>
      </header>
      <main className="page">
        {me.data.ai === 'missing' && <Notice tone="warn">No AI is connected yet, so a new goal cannot start. The README explains how to connect one.</Notice>}
        {me.data.ai === 'local' && <Notice tone="info">This copy runs on a small local test model ({me.data.models.fast}). Its results are only good for trying the screens.</Notice>}
        {first === 'goals' && second ? <Goal id={Number(second)} tab={third ?? 'log'} key={second} />
          : first === 'lookups' ? <Lookups /> : first === 'saved' && second ? <Saved id={second} key={second} />
            : first === 'data' ? <Data admin={me.data.role === 'admin'} />
              : first === 'people' && me.data.role === 'admin' ? <People me={me.data} />
                : first === 'account' ? <Account me={me.data} changed={me.reload} />
                  : <Goals ready={me.data.ai !== 'missing'} />}
      </main>
    </>
  )
}
