import { useState } from 'react'
import { post } from '../api.ts'
import type { Me } from '../types.ts'
import { Button, Notice } from '../ui.tsx'

/** Everyone can change their own name and password. */
export default function Account({ me, changed }: { me: Me; changed: () => Promise<void> }) {
  const [name, setName] = useState(me.name)
  const [old, setOld] = useState('')
  const [password, setPassword] = useState('')
  const [done, setDone] = useState('')
  const saveName = async () => { setDone(''); await post('/me/name', { name }); await changed(); setDone('Your name is saved.') }
  const savePassword = async () => {
    setDone('')
    await post('/me/password', { old, password })
    setOld(''); setPassword(''); setDone('Your new password works from now on. You are logged out on all other devices.')
  }
  return (
    <>
      <h1>Your account</h1>
      <p className="muted">Login name: {me.login}</p>
      {done && <Notice tone="good">{done}</Notice>}
      <section className="card">
        <h2>Name</h2>
        <div className="decide">
          <label>Your name<input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={40} /></label>
          <Button run={saveName} disabled={name.trim().length < 2 || name.trim() === me.name}>Save the name</Button>
        </div>
        <p className="muted small">Shown next to everything you approve.</p>
      </section>
      <section className="card">
        <h2>Password</h2>
        <div className="decide">
          <label>Old password<input type="password" value={old} onChange={(e) => setOld(e.target.value)} autoComplete="current-password" /></label>
          <label>New password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" /></label>
          <Button run={savePassword} disabled={!old || password.length < 10}>Change the password</Button>
        </div>
        <p className="muted small">At least 10 characters.</p>
      </section>
    </>
  )
}
