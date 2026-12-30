import { useState } from 'react'
import { post } from '../api.ts'
import { load } from '../memory.ts'
import type { RunLine, SourceInfo } from '../types.ts'
import { Button, day, go, Link, list, Loading, Notice, Pill, place, usd, useLoad } from '../ui.tsx'

const EXAMPLES = [(d: string) => `Find 20 reliable solar installers near ${d} and get them to join us.`, (d: string) => `Find 15 experienced rooftop solar firms in ${d} district.`, (d: string) => `We need 10 dependable solar contractors around ${d}.`]

export function statusPill(r: { status: string; drafts?: number }) {
  if (r.status === 'ready') return r.drafts ? <Pill tone="warn">Waiting for approval</Pill> : <Pill tone="good">Ready</Pill>
  if (r.status === 'failed') return <Pill tone="bad">Stopped</Pill>
  if (r.status === 'refused') return <Pill tone="grey">Not possible</Pill>
  return <Pill tone="info">Working</Pill>
}

export default function Goals({ ready }: { ready: boolean }) {
  const { data, error } = useLoad<{ runs: RunLine[]; listsFor: string[]; sources: SourceInfo[]; ai: { month: number; limit: number | null } }>('/runs')
  const [goal, setGoal] = useState('')
  const [down, setDown] = useState<string[]>([])
  const start = async () => {
    const r = await post<{ id: number }>('/runs', { goal, pretendDown: down })
    await load(`/runs/${r.id}`)
    go(`/goals/${r.id}/log`)
  }
  if (!data) return <Loading error={error} />
  const places = data.listsFor.map(place)
  return (
    <>
      <section className="card start">
        <h1><label htmlFor="goal">Who are we looking for?</label></h1>
        <textarea id="goal" rows={3} value={goal} onChange={(e) => setGoal(e.target.value)} placeholder={EXAMPLES[0]!('Warangal')} maxLength={400} />
        <div className="chips" role="group" aria-label="Examples">{(places.length ? places : ['Warangal']).slice(0, 3).map((p, i) => EXAMPLES[i]!(p)).map((x) => <button key={x} type="button" className="chip" onClick={() => setGoal(x)}>{x}</button>)}</div>
        {places.length
          ? <p className="muted small">The vendor list of the national solar portal is saved for {list(places)}. For another district <Link to="/lookups">save its list first</Link>, which takes about 3 minutes. Without it no firm can reach “verified”, because only this list shows finished installations.</p>
          : <Notice tone="warn">First <Link to="/lookups">save the vendor list of the district</Link> from the national solar portal, which takes about 3 minutes. Without it no firm can reach “verified”, because only this list shows finished installations.</Notice>}
        <details>
          <summary>Test option: pretend a source is down</summary>
          <p className="muted small">Shows how the run recovers. It uses our last copy or the Internet Archive, and goes on without the source if neither exists.</p>
          {data.sources.filter((s) => s.access === 'auto').map((s) => (
            <label key={s.key} className="tick"><input type="checkbox" checked={down.includes(s.key)} onChange={(e) => setDown(e.target.checked ? [...down, s.key] : down.filter((k) => k !== s.key))} />{s.name}</label>
          ))}
        </details>
        <Button kind="main" run={start} disabled={!ready || goal.trim().length < 10}>Start</Button>
        {data.ai.limit != null && <p className="muted small">AI cost in the last 30 days: {usd(data.ai.month)} of {usd(data.ai.limit)}. At the limit the AI stops by itself.</p>}
      </section>
      <h2>Goals so far</h2>
      {!data.runs.length ? <p className="muted">None yet. Type the first one above.</p> : (
        <ul className="rows">
          {data.runs.map((r) => (
            <li key={r.id}>
              <Link to={`/goals/${r.id}/${r.status === 'ready' ? 'campaigns' : 'log'}`} className="row">
                <span className="grow"><strong>{r.goal}</strong><small className="muted">{day(r.created_at)} · {r.created_by}{r.districts ? ` · ${list(r.districts.map(place))}` : ''}</small></span>
                <span className="muted small nowrap">{r.picked ? `${r.picked} picked · ` : ''}{r.checked ? `${r.checked} answers checked · ` : ''}{usd(r.cost)}</span>
                {statusPill(r)}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
