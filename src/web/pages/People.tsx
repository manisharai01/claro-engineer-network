import { useState } from 'react'
import { api, post } from '../api.ts'
import type { Me, Person } from '../types.ts'
import { Button, day, Loading, Notice, Pill, useLoad } from '../ui.tsx'

export default function People({ me }: { me: Me }) {
  const { data, error, reload } = useLoad<Person[]>(() => api('/people'), [])
  const [name, setName] = useState('')
  const [login, setLogin] = useState('')
  const [role, setRole] = useState<Person['role']>('reviewer')
  const [fresh, setFresh] = useState<{ login: string; password: string } | null>(null)
  if (!data) return <Loading error={error} />

  const add = async () => {
    const { password } = await post<{ password: string }>('/people', { name, login, role })
    setFresh({ login: login.trim().toLowerCase(), password })
    setName(''); setLogin(''); setRole('reviewer')
    await reload()
  }
  const reset = async (p: Person) => setFresh({ login: p.login, password: (await post<{ password: string }>(`/people/${p.id}/password`)).password })
  const remove = async (p: Person) => { await post(`/people/${p.id}/remove`); setFresh(null); await reload() }

  return (
    <>
      <h1>People</h1>
      <p className="muted">Everyone has their own account, so each approval shows who made it.</p>
      {fresh && (
        <Notice tone="good">
          <p>Login name <strong>{fresh.login}</strong>, password <code>{fresh.password}</code></p>
          <p className="small">The password is shown only now. Give it to the person yourself. After the login they can change it with a click on their name at the top.</p>
        </Notice>
      )}
      <ul className="rows people">
        {data.map((p) => (
          <li key={p.id}>
            <div>
              <strong>{p.name}</strong> <Pill tone={p.role === 'admin' ? 'info' : 'grey'}>{p.role}</Pill>
              <small className="muted">Login name {p.login}. {p.last_login ? `Last login on ${day(p.last_login)}` : 'Never logged in'}. Added by {p.added_by} on {day(p.created_at)}.</small>
            </div>
            {p.id === me.id ? <span className="muted small">This is you</span> : (
              <div className="actions">
                <Button small run={() => reset(p)} confirm={`Make a new password for ${p.name}? The old one stops working at once.`}>New password</Button>
                <Button small kind="danger" run={() => remove(p)} confirm={`Remove the account of ${p.name}? They are logged out at once.`}>Remove</Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <section className="card">
        <h2>Add a person</h2>
        <div className="decide">
          <label>Name<input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" maxLength={40} /></label>
          <label>Login name<input value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={40} /></label>
          <label>Role<select value={role} onChange={(e) => setRole(e.target.value as Person['role'])}><option value="reviewer">Reviewer</option><option value="admin">Admin</option></select></label>
          <Button kind="main" run={add} disabled={name.trim().length < 2 || login.trim().length < 3}>Add</Button>
        </div>
        <p className="muted small">A reviewer can do the whole work, from the goal to the campaigns. An admin can also manage people and delete all data. The app makes a password and shows it once.</p>
      </section>
    </>
  )
}
