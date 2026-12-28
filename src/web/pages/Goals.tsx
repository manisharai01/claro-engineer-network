import { useState } from 'react'
import { api, post } from '../api.ts'
import type { RunLine, SourceInfo } from '../types.ts'
import { Button, day, go, Link, list, Loading, Pill, place, usd, useLoad } from '../ui.tsx'

const EXAMPLES = ['Find 20 reliable solar installers near Warangal and get them to join us.', 'Find 15 experienced rooftop solar firms in Nizamabad district.', 'We need 10 dependable solar contractors around Nashik.']

export function statusPill(r: { status: string; drafts?: number }) {
  if (r.status === 'ready') return r.drafts ? <Pill tone="warn">Waiting for approval</Pill> : <Pill tone="good">Ready</Pill>
  if (r.status === 'failed') return <Pill tone="bad">Stopped</Pill>
  if (r.status === 'refused') return <Pill tone="grey">Not possible</Pill>
  return <Pill tone="info">Working</Pill>
}

export default function Goals({ ready }: { ready: boolean }) {
  const { data, error } = useLoad<{ runs: RunLine[]; sources: SourceInfo[]; ai: { month: number; limit: number | null } }>(() => api('/runs'), [])
  const [goal, setGoal] = useState('')
  const [down, setDown] = useState<string[]>([])
  const start = async () => { const r = await post<{ id: number }>('/runs', { goal, pretendDown: down }); go(`/goals/${r.id}/log`) }
  return (
    <>
      <section className="card start">
        <h1><label htmlFor="goal">Who are we looking for?</label></h1>
        <textarea id="goal" rows={3} value={goal} onChange={(e) => setGoal(e.target.value)} placeholder={EXAMPLES[0]} maxLength={400} />
        <div className="chips" aria-label="Examples">{EXAMPLES.map((x) => <button key={x} type="button" className="chip" onClick={() => setGoal(x)}>{x}</button>)}</div>
        <details>
          <summary>Test option: pretend a source is down</summary>
          <p className="muted small">Shows how the run recovers. It uses our last copy or the Internet Archive, and goes on without the source if neither exists.</p>
          {data?.sources.filter((s) => s.access === 'auto').map((s) => (
            <label key={s.key} className="tick"><input type="checkbox" checked={down.includes(s.key)} onChange={(e) => setDown(e.target.checked ? [...down, s.key] : down.filter((k) => k !== s.key))} />{s.name}</label>
          ))}
        </details>
        <Button kind="main" run={start} disabled={!ready || goal.trim().length < 10}>Start</Button>
        {data?.ai.limit != null && <p className="muted small">AI cost in the last 30 days: {usd(data.ai.month)} of {usd(data.ai.limit)}. At the limit the AI stops, so that the free hosting stays online.</p>}
      </section>
      <h2>Goals so far</h2>
      {!data ? <Loading error={error} /> : !data.runs.length ? <p className="muted">None yet. Type the first one above.</p> : (
        <ul className="rows">
          {data.runs.map((r) => (
            <li key={r.id}>
              <Link to={`/goals/${r.id}/${r.status === 'ready' ? 'campaigns' : 'log'}`} className="row">
                <span className="grow"><strong>{r.goal}</strong><small className="muted">{day(r.created_at)} · {r.created_by}{r.districts ? ` · ${list(r.districts.map(place))}` : ''}</small></span>
                <span className="muted small nowrap">{r.picked ? `${r.picked} picked · ` : ''}{usd(r.cost)}</span>
                {statusPill(r)}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
