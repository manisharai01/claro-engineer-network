import { useState } from 'react'
import { parseDeactivated, parsePortalList, textOfFile } from '../../core/portal.ts'
import { post } from '../api.ts'
import { load } from '../memory.ts'
import type { LookupPage } from '../types.ts'
import { Button, day, Link, Loading, Notice, Out, place, useLoad } from '../ui.tsx'

const read = (f: File, how: 'text' | 'base64') => new Promise<string>((ok, no) => {
  const r = new FileReader()
  r.onload = () => ok(how === 'text' ? String(r.result) : (String(r.result).split(',')[1] ?? ''))
  r.onerror = () => no(new Error('This file could not be read.'))
  if (how === 'text') r.readAsText(f)
  else r.readAsDataURL(f)
})

export default function Lookups() {
  const { data, error } = useLoad<LookupPage>('/lookups')
  const today = new Date().toLocaleDateString('en-CA')
  const [source, setSource] = useState('pmsuryaghar')
  const [state, setState] = useState('TELANGANA')
  const [district, setDistrict] = useState('')
  const [text, setText] = useState('')
  const [file, setFile] = useState('')
  const [when, setWhen] = useState(today)
  const [said, setSaid] = useState<{ text: string; good: boolean } | null>(null)
  const [picks, setPicks] = useState(0) // a new number empties the file field
  if (!data) return <Loading error={error} />
  const s = data.sources.find((x) => x.key === source)!
  const inState = s.states === 'all' ? state : s.states[0]!
  const empty = () => { setText(''); setFile(''); setPicks(picks + 1) }
  // A saved page is read here, so that only the list of vendors is sent
  const choose = async (f: File) => {
    if (s.kind === 'pdf') { setSaid(null); setFile(await read(f, 'base64')); return }
    const t = textOfFile(await read(f, 'text'))
    const n = (s.kind === 'page' ? parsePortalList(t, '') : parseDeactivated(t)).length
    setFile(n ? t : '')
    setSaid({ good: n > 0, text: n ? `${n} vendors found in this file.${s.perDistrict && !district ? ' Now choose the district.' : ''}` : 'No vendor was found in this file. Please save the page once more as "Webpage, Complete", with the list open.' })
  }
  return (
    <>
      <h1>Lookups by hand</h1>
      <p>Some public sites do not let programs in, for example with a CAPTCHA. The system does not go around that. A person opens the page and brings it here, and the evidence is marked “looked up by hand”.</p>
      <section className="card">
        <label>Source<select value={source} onChange={(e) => { setSource(e.target.value); setSaid(null); empty() }}>{data.sources.map((x) => <option key={x.key} value={x.key}>{x.name}</option>)}</select></label>
        {s.kind === 'pdf' && <p>The program reads this list by itself. Add the file only when the site does not answer our server, for example because it is closed to other countries.</p>}
        <ol className="small">{s.steps.map((x) => <li key={x}>{x}</li>)}</ol>
        <p><Out href={s.url}>Open {s.name}</Out></p>
        <div className="decide">
          {s.states === 'all' && <label>State<select value={state} onChange={(e) => { setState(e.target.value); setDistrict('') }}>{data.states.map((x) => <option key={x} value={x}>{place(x)}</option>)}</select></label>}
          {s.perDistrict && <label>District<select value={district} onChange={(e) => setDistrict(e.target.value)}><option value="">Please choose</option>{data.districts[inState]!.map((d) => <option key={d} value={d}>{place(d)}</option>)}</select></label>}
          <label>Day you opened it<input type="date" value={when} max={today} onChange={(e) => setWhen(e.target.value)} /></label>
        </div>
        {s.kind === 'text' && <label>Text of the page<textarea rows={8} value={text} onChange={(e) => setText(e.target.value)} /></label>}
        <label>{{ pdf: 'PDF file', page: 'The saved page', text: 'Or a file' }[s.kind]}<input key={picks} type="file" accept={s.kind === 'pdf' ? '.pdf,application/pdf' : '.html,.htm,.mhtml,.txt,text/html,text/plain'} onChange={async (e) => { const f = e.target.files?.[0]; if (f) await choose(f) }} /></label>
        <Button kind="main" disabled={(!file && text.length < 20) || !when || (s.perDistrict && !district)} run={async () => {
          const r = await post<{ read: number; unit: string }>('/lookups', { source, state: inState, district: s.perDistrict ? district : '', day: when, ...(s.kind === 'pdf' ? { file } : { text: file || text }) })
          setSaid({ good: true, text: `${r.read} ${r.read === 1 ? r.unit.slice(0, -1) : r.unit} read and saved.` }); empty()
          await load('/lookups', '/runs') // the page of the goals says for which districts a list is saved
        }}>Read and save</Button>
        {said && <Notice tone={said.good ? 'good' : 'bad'}>{said.text}</Notice>}
      </section>
      <h2>Saved</h2>
      {!data.saved.length ? <p className="muted">Nothing yet.</p> : <ul className="rows">{data.saved.map((x) => { const [st, d] = x.label.split('|'); return <li key={x.id} className="row"><span className="grow"><strong>{data.sources.find((y) => y.key === x.source_key)?.name}</strong><small className="muted">{[d && place(d), place(st!)].filter(Boolean).join(', ')} · {x.added_by} · {day(x.fetched_at)}</small></span><Link to={`/saved/${x.id}`}>Show</Link></li> })}</ul>}
    </>
  )
}
