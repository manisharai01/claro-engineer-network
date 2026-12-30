import { useState } from 'react'
import { post } from '../api.ts'
import { forget } from '../memory.ts'
import type { DataPage } from '../types.ts'
import { Button, day, Loading, Notice, useLoad } from '../ui.tsx'

export default function Data({ admin }: { admin: boolean }) {
  const { data, error, setData, reload } = useLoad<DataPage>('/data')
  const [when, setWhen] = useState<string | null>(null)
  const [word, setWord] = useState('')
  if (!data) return <Loading error={error} />
  const names: Record<string, string> = { businesses: 'Businesses', evidence: 'Pieces of evidence', snapshots: 'Saved copies of pages', members: 'People who joined', testers: 'Testers' }
  return (
    <>
      <h1>Collected data</h1>
      <dl className="numbers">{Object.entries(data.counts).map(([k, v]) => <div key={k}><dt>{names[k]}</dt><dd>{v}</dd></div>)}</dl>
      <section className="card">
        <h2>Deletion</h2>
        <p>{data.deleteOn ? <>Everything is deleted automatically on <strong>{day(data.deleteOn)}</strong>{data.reviewDate ? `, 30 days after the review on ${day(data.reviewDate)}.` : ', 60 days after the first goal. Enter the review date to make it 30 days after the review.'}</> : 'There is nothing to delete.'}</p>
        <div className="decide"><label>Date of the review<input type="date" value={when ?? data.reviewDate ?? ''} onChange={(e) => setWhen(e.target.value)} /></label><Button disabled={!when} run={async () => { setData(await post<DataPage>('/data/review-date', { day: when })); setWhen(null) }}>Save the date</Button></div>
        {data.lastDeleted && <p className="muted small">Last deleted on {day(data.lastDeleted)}.</p>}
      </section>
      {admin ? (
        <section className="card">
          <h2>Delete now</h2>
          <Notice tone="warn">This removes all goals, businesses, evidence, campaigns, members and logs. It cannot be undone. The accounts of the team stay.</Notice>
          <div className="decide"><label>Type DELETE to confirm<input value={word} onChange={(e) => setWord(e.target.value)} /></label><Button kind="danger" disabled={word !== 'DELETE'} run={async () => { await post('/data/delete', { word }); forget({ me: false }); setWord(''); await reload() }}>Delete everything</Button></div>
        </section>
      ) : <p className="muted">Only an admin can delete the data by hand.</p>}
    </>
  )
}
