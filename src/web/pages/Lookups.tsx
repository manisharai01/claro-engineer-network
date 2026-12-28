import { useState } from 'react'
import { api, post } from '../api.ts'
import type { LookupPage } from '../types.ts'
import { Button, day, Loading, Notice, Out, place, useLoad } from '../ui.tsx'

export default function Lookups() {
  const { data, error, reload } = useLoad<LookupPage>(() => api('/lookups'), [])
  const [source, setSource] = useState('pmsuryaghar')
  const [state, setState] = useState('TELANGANA')
  const [district, setDistrict] = useState('')
  const [text, setText] = useState('')
  const [said, setSaid] = useState('')
  if (!data) return <Loading error={error} />
  const s = data.sources.find((x) => x.key === source)!
  return (
    <>
      <h1>Lookups by hand</h1>
      <p>Some public sites do not let programs in, for example with a CAPTCHA. The system does not go around that. A person opens the page, copies it and pastes it here, and the evidence is marked “looked up by hand”.</p>
      <section className="card">
        <label>Source<select value={source} onChange={(e) => { setSource(e.target.value); setSaid('') }}>{data.sources.map((x) => <option key={x.key} value={x.key}>{x.name}</option>)}</select></label>
        <ol className="small">{s.steps.map((x) => <li key={x}>{x}</li>)}</ol>
        <p><Out href={s.url}>Open {s.name}</Out></p>
        <div className="decide">
          <label>State<select value={state} onChange={(e) => { setState(e.target.value); setDistrict('') }}>{data.states.map((x) => <option key={x} value={x}>{place(x)}</option>)}</select></label>
          {s.perDistrict && <label>District<select value={district} onChange={(e) => setDistrict(e.target.value)}><option value="">Please choose</option>{data.districts[state]!.map((d) => <option key={d} value={d}>{place(d)}</option>)}</select></label>}
        </div>
        <label>Text of the page<textarea rows={8} value={text} onChange={(e) => setText(e.target.value)} /></label>
        <Button kind="main" disabled={text.length < 20 || (s.perDistrict && !district)} run={async () => { const r = await post<{ read: number }>('/lookups', { source, state, district, text }); setSaid(`${r.read} vendors read and saved.`); setText(''); await reload() }}>Read and save</Button>
        {said && <Notice tone="good">{said}</Notice>}
      </section>
      <h2>Saved</h2>
      {!data.saved.length ? <p className="muted">Nothing yet.</p> : <ul className="rows">{data.saved.map((x) => { const [st, d] = x.label.split('|'); return <li key={x.id} className="row"><span className="grow"><strong>{data.sources.find((y) => y.key === x.source_key)?.name}</strong><small className="muted">{[d && place(d), place(st!)].filter(Boolean).join(', ')} · {x.added_by} · {day(x.fetched_at)}</small></span><a href={`/api/snapshots/${x.id}`} target="_blank" rel="noreferrer">Show</a></li> })}</ul>}
    </>
  )
}
