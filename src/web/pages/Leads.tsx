import { useState } from 'react'
import { api, post } from '../api.ts'
import type { EvidenceInfo, Lead, Mistake } from '../types.ts'
import { Button, day, Loading, Notice, Out, Pill, place, useLoad } from '../ui.tsx'
import { WhatHelps } from '../WhatHelps.tsx'

const VERDICT = { verified: ['good', 'Verified'], needs_review: ['warn', 'Needs review'], not_enough_evidence: ['grey', 'Not enough evidence'] } as const
const MATCH: Record<string, string> = { first: 'first record', phone: 'same phone', email: 'same email', name: 'same name', ai: 'tied by the AI' }
const METHOD = { auto: 'read by the program', hand: 'looked up by hand', archive: 'from the Internet Archive' }

const Mistakes = ({ list }: { list: Mistake[] }) => list.map((m) => <Notice key={m.id} tone="warn"><strong>{m.verdict === 'wrong' ? 'There is a mistake here.' : 'This could not be decided.'}</strong> {m.note ?? 'Found in the hand check.'}</Notice>)

function Details({ lead: l, runId, done }: { lead: Lead; runId: number; done: () => Promise<void> }) {
  const [note, setNote] = useState(l.review_note ?? '')
  const site = l.findings?.website
  const ownSite = site?.status === 'belongs'
  const siteNote = site?.unreadable ? 'our program sees only its title, so it does not count yet' : !ownSite && 'may not be theirs, so it does not count'
  const about = (...kinds: string[]) => l.mistakes.filter((m) => kinds.includes(m.kind))
  const inRecord = (e: EvidenceInfo) => about('Record read from a page').filter((m) => m.subject === e.name && m.url === e.url)
  const review = (review: 'accepted' | 'rejected' | null) => async () => { await post(`/runs/${runId}/leads/${l.id}/review`, { review, note }); await done() }
  return (
    <div className="lead-details">
      {l.findings?.summary && <p className="summary">{l.findings.summary}</p>}
      <Mistakes list={about('Summary', 'Same business or not')} />
      {l.result.flags.map((f) => <Notice key={f.code} tone={f.serious ? 'warn' : 'info'}>{f.text}</Notice>)}
      <div className="two">
        <section>
          <h3>Why {l.score} points</h3>
          <ul className="parts">{l.result.parts.map((p) => (
            <li key={p.key}><span className="grow"><strong>{p.label}</strong><small className="muted">{p.why}</small></span>
              {p.max > 0 && <meter min={0} max={p.max} value={p.points} aria-label={`${p.label}: ${p.points} of ${p.max}`} />}
              <span className="pts">{p.points}{p.max > 0 && <span className="muted">/{p.max}</span>}</span></li>
          ))}</ul>
          {l.findings && <p className="small muted">Addresses: {l.findings.addressReason}{l.findings.website && <> Website: {l.findings.website.reason}</>}</p>}
          <Mistakes list={about('Address comparison', 'Website')} />
          {!!l.findings?.openQuestions.length && <><h3>Still open</h3><ul>{l.findings.openQuestions.map((q) => <li key={q}>{q}</li>)}</ul></>}
        </section>
        <section>
          <h3>Evidence</h3>
          <ul className="evidence">{l.evidence.map((e) => (
            <li key={e.id}>
              <span className="muted small">#{e.id}</span> <Out href={e.url}>{e.kind === 'website' && !ownSite ? 'Website found' : e.source}</Out> <span className="muted small">{METHOD[e.method]}, {day(e.seenAt)} · {(e.kind === 'website' && siteNote) || (MATCH[e.matchedBy] ?? e.matchedBy)}</span>
              <blockquote>{e.quote}</blockquote>
              {e.snapshotId && <a className="small" href={`/saved/${e.snapshotId}${e.kind === 'website' ? '' : `?name=${encodeURIComponent(e.name)}`}`} target="_blank" rel="noreferrer">our saved copy</a>}
              <Mistakes list={inRecord(e)} />
            </li>
          ))}</ul>
          <p className="small muted">{[l.phones.length && `Phone ${l.phones.join(', ')}`, l.emails.length && `email ${l.emails.join(', ')}`].filter(Boolean).join(' · ') || 'No phone or email in any source.'}</p>
        </section>
      </div>
      <div className="decide">
        <label className="grow">Note (optional)<input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="Why you decided this way" /></label>
        <Button run={review('accepted')} disabled={l.review === 'accepted'}>Accept</Button>
        <Button run={review('rejected')} disabled={l.review === 'rejected'}>Reject</Button>
        {l.review && <Button run={review(null)}>Undo</Button>}
      </div>
      {l.reviewed_by && <p className="small muted">{l.review === 'accepted' ? 'Accepted' : 'Rejected'} by {l.reviewed_by}{l.review_note ? `: ${l.review_note}` : ''}</p>}
    </div>
  )
}

export default function Leads({ id, finished, changed }: { id: number; finished: boolean; changed: () => Promise<void> }) {
  const { data, error, reload } = useLoad<{ leads: Lead[] }>(() => api(`/runs/${id}/leads`), [id])
  const [pick, setShow] = useState<'picked' | 'verified' | 'needs_review' | 'not_enough_evidence' | 'all' | null>(null)
  const [find, setFind] = useState('')
  const [open, setOpen] = useState<number | null>(null)
  const [decided, setDecided] = useState(false)
  if (!data) return <Loading error={error} />
  const all = data.leads
  if (!all.length) return <p className="muted">No businesses yet. They appear here when the search is finished.</p>
  const n = (f: (l: Lead) => boolean) => all.filter(f).length
  // Starts with the list that has something in it
  const show = pick ?? (all.some((l) => l.chosen) ? 'picked' : all.some((l) => l.verdict === 'needs_review') ? 'needs_review' : 'all')
  const filters = [['picked', 'Picked', n((l) => l.chosen)], ['verified', 'Verified', n((l) => l.verdict === 'verified')], ['needs_review', 'Needs review', n((l) => l.verdict === 'needs_review')], ['not_enough_evidence', 'Not enough evidence', n((l) => l.verdict === 'not_enough_evidence')], ['all', 'All', all.length]] as const
  const named = all.filter((l) => l.name.toLowerCase().includes(find.trim().toLowerCase()))
  const shown = named.filter((l) => show === 'all' || (show === 'picked' ? l.chosen : l.verdict === show))
  return (
    <>
      <p className="muted">The score is worked out by fixed rules from the evidence. The AI collects facts and gives no points.</p>
      {finished && <WhatHelps id={id} picked={n((l) => l.chosen)} undecided={n((l) => l.verdict === 'needs_review' && !l.review)} />}
      <div className="filters">
        <div className="chips" role="group" aria-label="Show">{filters.map(([k, label, count]) => <button key={k} type="button" className="chip" aria-pressed={show === k} onClick={() => setShow(k)}>{label} {count}</button>)}</div>
        <label className="inline"><span className="hidden">Search by name</span><input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search by name" /></label>
      </div>
      {decided && <Notice>You changed the list. On the Campaigns page you can have the campaigns written again for the new list.</Notice>}
      <ul className="rows">
        {shown.map((l) => {
          const [tone, label] = VERDICT[l.verdict]
          const installs = l.result.parts.find((p) => p.key === 'workNearby')
          return (
            <li key={l.id}>
              <button type="button" className="row" aria-expanded={open === l.id} onClick={() => setOpen(open === l.id ? null : l.id)}>
                <span className={`score ${tone}`}>{l.score}</span>
                <span className="grow"><strong>{l.name}</strong><small className="muted">{[installs?.points ? installs.why : null, `${l.result.sources} source${l.result.sources === 1 ? '' : 's'}`, l.district && `based in ${place(l.district)}`].filter(Boolean).join(' · ')}</small></span>
                {l.review && <Pill tone={l.review === 'accepted' ? 'good' : 'bad'}>{l.review === 'accepted' ? 'Accepted' : 'Rejected'}</Pill>}
                <Pill tone={tone}>{label}</Pill>
              </button>
              {open === l.id && <Details lead={l} runId={id} done={async () => { setDecided(true); await reload(); await changed() }} />}
            </li>
          )
        })}
      </ul>
      {!shown.length && (named.length && find.trim()
        ? <Notice>No business with “{find.trim()}” in its name is in this group. In the whole list there {named.length === 1 ? 'is 1' : `are ${named.length}`}. <button type="button" className="linklike" onClick={() => setShow('all')}>Search in all</button></Notice>
        : <p className="muted">No business fits this filter.</p>)}
    </>
  )
}
