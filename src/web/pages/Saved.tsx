import { useEffect, useState } from 'react'
import type { SavedBlock, SavedCopy } from '../../shared/types.ts'
import { api } from '../api.ts'
import { day, Link, Loading, Notice, Out, useLoad } from '../ui.tsx'

const HOW = { auto: 'Read by the program', hand: 'Saved', archive: 'Copy from the Internet Archive' }
const toFirst = () => document.querySelector('.copy .hit')?.scrollIntoView({ block: 'center' })
const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '')

/** Our copy of a source, as proof when the page changes. A lead opens it with ?name=, so that its row is the first thing to see. */
export default function Saved({ id }: { id: string }) {
  const { data, error } = useLoad<SavedCopy>(() => api(`/snapshots/${id}/view`), [id])
  const [asked] = useState(() => new URLSearchParams(location.search).get('name') ?? '')
  const [find, setFind] = useState(asked)
  useEffect(() => { if (data && asked) toFirst() }, [data, asked])
  if (!data) return <Loading error={error} />
  const word = plain(find)
  const hit = (row: string[]) => plain(row.join('')).includes(word)
  const total = data.blocks.reduce((n, b) => n + (b.rows?.length ?? 0), 0)
  const hits = data.blocks.reduce((n, b) => n + (b.rows?.filter(hit).length ?? 0), 0)
  const only = !!word && hits > 0
  // In a PDF one firm can take several rows. So nothing is hidden there, the rows with the name are marked.
  const spread = data.blocks.some((b) => b.rows && !b.head)
  const blocks: SavedBlock[] = only && !spread ? data.blocks.map((b) => ({ head: b.head, rows: b.rows?.filter(hit) })).filter((b) => b.rows?.length) : data.blocks
  return (
    <>
      {!asked && data.method === 'hand' && <p className="small"><Link to="/lookups">← Back to Lookups</Link></p>}
      <h1>{data.source}</h1>
      <p className="muted">{[data.place, `${HOW[data.method]}${data.by ? ` by ${data.by}` : ''} on ${day(data.at)}`].filter(Boolean).join(' · ')}</p>
      <p>This is our copy of the source from that day. It stays as proof when the page changes. Mobile numbers and emails are shortened. <Out href={data.url}>Open the original</Out></p>
      {total > 5 && <label className="find">Search in this list<input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder={spread ? 'Name or place' : 'Name'} /></label>}
      {total > 5 && <p className="small muted" aria-live="polite">{only ? `${hits} of ${total} rows` : `${total} rows`}{only && spread && <>, marked below. <button className="linklike" onClick={toFirst}>Go to the first one</button></>}</p>}
      {!!word && !hits && total > 0 && <Notice>No row contains “{find}”, so you see the whole copy.</Notice>}
      {!blocks.length && <Notice tone="warn">This copy has no text that can be shown.</Notice>}
      {blocks.map((b, i) => (
        <section key={i} className={b.rows ? 'card scroll' : undefined}>
          {b.title && <h2>{b.title}</h2>}
          {b.text && <p className="pre">{b.text}</p>}
          {b.rows && <table className={b.head ? 'copy cards' : 'copy'}>
            {b.head && <thead><tr>{b.head.map((h) => <th key={h}>{h}</th>)}</tr></thead>}
            <tbody>{b.rows.map((r, n) => <tr key={n} className={only && spread && hit(r) ? 'hit' : undefined}>{r.map((x, m) => <td key={m} data-label={b.head?.[m]}>{x}</td>)}</tr>)}</tbody>
          </table>}
        </section>
      ))}
      <p className="small"><Out href={`/api/snapshots/${data.id}`}>Plain text, exactly as our program read it (with the full phone numbers)</Out></p>
    </>
  )
}
