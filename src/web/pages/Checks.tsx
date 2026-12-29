import { useState } from 'react'
import { api, post } from '../api.ts'
import type { Check } from '../types.ts'
import { Button, Link, Loading, Notice, Out, Pill, useLoad } from '../ui.tsx'

const NEED = 25
const TONE = { right: 'good', wrong: 'bad', unclear: 'grey' } as const

export default function Checks({ id }: { id: number }) {
  const { data, error, reload } = useLoad<{ checks: Check[]; elsewhere: { goal: number; checked: number; right: number }[] }>(() => api(`/runs/${id}/checks`), [id])
  const [at, setAt] = useState<number | null>(null)
  const [note, setNote] = useState('')
  if (!data) return <Loading error={error} />
  const all = data.checks
  if (!all.length) return <p className="muted">The list for the hand check is made when the analyst is finished.</p>
  const done = all.filter((c) => c.verdict)
  const kinds = [...new Set(all.map((c) => c.kind))]
  const current = all.find((c) => c.id === at) ?? all.find((c) => !c.verdict)
  const count = (kind: string | null, v: Check['verdict']) => all.filter((c) => (!kind || c.kind === kind) && c.verdict === v).length
  const decide = (verdict: 'right' | 'wrong' | 'unclear') => async () => { await post(`/checks/${current!.id}`, { verdict, note }); setNote(''); setAt(null); await reload() }
  return (
    <>
      <section className="card">
        <div className="head-line"><h2>{done.length} of {all.length} checked</h2>{done.length < NEED ? <Pill tone="warn">{NEED - done.length} more needed</Pill> : <Pill tone="good">Enough for the report</Pill>}</div>
        <p className="muted">Open the source and compare. These numbers go into the AI report, so please be strict.</p>
        {done.length < NEED && data.elsewhere.map((g) => <p key={g.goal}><Link to={`/goals/${g.goal}/checks`}>Goal {g.goal}</Link> is already checked: {g.right} of {g.checked} answers were right.</p>)}
        <div className="scroll"><table><thead><tr><th>What the AI did</th><th className="r">Right</th><th className="r">Wrong</th><th className="r">Unclear</th><th className="r">Open</th></tr></thead>
          <tbody>{kinds.map((k) => <tr key={k}><td>{k}</td>{(['right', 'wrong', 'unclear', null] as const).map((v) => <td className="r" key={String(v)}>{count(k, v)}</td>)}</tr>)}
            <tr className="sum"><td>Together</td>{(['right', 'wrong', 'unclear', null] as const).map((v) => <td className="r" key={String(v)}>{count(null, v)}</td>)}</tr></tbody></table></div>
      </section>
      {current ? (
        <section className="card" key={current.id}>
          <p className="muted small">{current.kind}</p>
          <h2>{current.subject}</h2>
          <div className="two">
            <div><h3>The AI says</h3><p className="pre">{current.claim}</p></div>
            <div><h3>The source says</h3><blockquote className="pre">{current.quote ?? 'No quote saved.'}</blockquote>{current.url && <Out href={current.url}>Open the source</Out>}</div>
          </div>
          <label>Note (optional)<input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="What was wrong?" /></label>
          <div className="decide"><Button kind="main" run={decide('right')}>Right</Button><Button kind="danger" run={decide('wrong')}>Wrong</Button><Button run={decide('unclear')}>Cannot tell</Button></div>
        </section>
      ) : <Notice tone="good">Everything is checked. {count(null, 'right')} of {done.length} were right.</Notice>}
      {!!done.length && <details className="card"><summary>Already checked</summary><ul className="plain">{done.map((c) => <li key={c.id} className="tester"><div className="grow"><strong>{c.subject}</strong><small className="muted">{c.kind}, {c.checked_by}{c.note ? `: ${c.note}` : ''}</small></div><Pill tone={TONE[c.verdict!]}>{c.verdict}</Pill><Button small run={() => { setAt(c.id); setNote(c.note ?? ''); window.scrollTo(0, 0) }}>Change</Button></li>)}</ul></details>}
    </>
  )
}
