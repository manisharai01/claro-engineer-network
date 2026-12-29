import { useState } from 'react'
import { asLines, inWords, type Names } from '../lines.ts'
import type { RunInfo } from '../types.ts'
import { clock, list, Out, Pill, place, usd } from '../ui.tsx'

const AGENT: Record<string, string> = { planner: 'Planner', scout: 'Scout', reader: 'Reader', analyst: 'Analyst', campaign: 'Campaign manager', translator: 'Translator', learner: 'Learner', system: 'System' }

function Lines({ detail, names }: { detail: unknown; names: Names }) {
  const calls = (detail as { calls?: unknown }).calls
  return <div className="lines">{asLines(calls ?? detail, names).map((l, i) => <div key={i} style={{ paddingLeft: `${l.depth}rem` }}>{l.text}</div>)}</div>
}

export default function RunLog({ info, working }: { info: RunInfo; working: boolean }) {
  const [only, setOnly] = useState<'all' | 'problems' | string>('all')
  const { run, steps, counts, byAgent } = info
  const p = run.plan
  const names: Names = Object.fromEntries((p?.sources ?? []).map((s) => [s.key, s.name]))
  const cost = byAgent.reduce((n, a) => n + a.cost, 0)
  const shown = steps.filter((s) => (only === 'all' ? true : only === 'problems' ? s.status !== 'ok' : s.agent === only))
  // Who watches a goal run sees the new steps at the top. Later the log reads like a story.
  if (working) shown.reverse()
  // The list of businesses is made at the end of the search. A 0 before that would look like a result.
  const searching = working && (run.stage === 'plan' || run.stage === 'scout')
  const soFar = (n: number) => (searching && !n ? '…' : n)
  const numbers: [string, string | number][] = [['Businesses found', soFar(counts.found)], ['Checked in depth', soFar(counts.in_depth)], ['Verified', soFar(counts.verified)], ['Picked for this goal', soFar(counts.picked)], ['AI cost', usd(cost)], ['Cost per picked lead', counts.picked ? usd(cost / counts.picked) : '–']]
  const last = steps.at(-1)
  return (
    <>
      {working && last && <p className="now-line"><span className="live">Now</span> <strong>{AGENT[last.agent] ?? last.agent}</strong> <span className="muted">{last.action}</span> {inWords(last.summary, names)}</p>}
      <dl className="numbers">{numbers.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {p && (
        <section className="card">
          <h2>The plan</h2>
          <p><strong>{p.count} businesses</strong> in {list(p.districts.map(place))}, {place(p.state)}. Messages in English and {p.language}.</p>
          <p><strong>Reliable means:</strong> {p.reliableMeans}</p>
          <ul className="plain">{p.sources.map((s) => <li key={s.key}><strong>{s.name}</strong> {s.access === 'hand' && <Pill tone="grey">looked up by hand</Pill>} <span className="muted">{s.why}</span></li>)}</ul>
          {!!p.assumptions.length && <><h3>What it had to assume</h3><ul>{p.assumptions.map((a) => <li key={a}>{a}</li>)}</ul></>}
        </section>
      )}
      <section className="card">
        <div className="head-line">
          <h2>Every step{working && <span className="live"> live, newest first</span>}</h2>
          <label className="inline">Show <select value={only} onChange={(e) => setOnly(e.target.value)}><option value="all">everything ({steps.length})</option><option value="problems">only problems ({steps.filter((s) => s.status !== 'ok').length})</option>{byAgent.map((a) => <option key={a.agent} value={a.agent}>{AGENT[a.agent] ?? a.agent}</option>)}</select></label>
        </div>
        <ol className="log">
          {shown.map((s) => (
            <li key={s.id} className={s.status}>
              <time dateTime={s.created_at}>{clock(s.created_at)}</time>
              <div>
                <strong>{AGENT[s.agent] ?? s.agent}</strong> <span className="muted">{s.action}</span>
                <p>{inWords(s.summary, names)}{s.url && <> <Out href={s.url}>source</Out></>}</p>
                {s.detail != null && <details><summary>Details</summary><Lines detail={s.detail} names={names} /></details>}
              </div>
              <span className="muted small nowrap">{s.model ? `${usd(s.cost)} · ${(s.tokens_in + s.tokens_out).toLocaleString('en-IN')} tokens` : ''}</span>
            </li>
          ))}
        </ol>
        {!shown.length && <p className="muted">Nothing here.</p>}
      </section>
      {cost > 0 && (
        <section className="card">
          <h2>What it cost</h2>
          <div className="scroll"><table><thead><tr><th>Agent</th><th className="r">AI calls</th><th className="r">Tokens read</th><th className="r">Tokens written</th><th className="r">Cost</th></tr></thead>
            <tbody>{byAgent.filter((a) => a.calls).map((a) => <tr key={a.agent}><td>{AGENT[a.agent]}</td><td className="r">{a.calls}</td><td className="r">{a.tokens_in.toLocaleString('en-IN')}</td><td className="r">{a.tokens_out.toLocaleString('en-IN')}</td><td className="r">${a.cost.toFixed(4)}</td></tr>)}</tbody></table></div>
        </section>
      )}
    </>
  )
}
