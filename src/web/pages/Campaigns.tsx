import { useRef, useState } from 'react'
import { offerCost } from '../../core/limits.ts'
import { POLICY, type OfferItemKey } from '../../shared/policy.ts'
import type { Messages, OfferLine } from '../../shared/types.ts'
import { api, post } from '../api.ts'
import type { Campaign, CampaignPage, Insight, Tester } from '../types.ts'
import { Button, day, Loading, Notice, Pill, rs, useLoad } from '../ui.tsx'
import { WhatHelps } from '../WhatHelps.tsx'

const ITEMS = Object.entries(POLICY.offerItems) as [OfferItemKey, (typeof POLICY.offerItems)[OfferItemKey]][]
const REASON: Record<string, string> = { offer: 'the offer does not suit them', trust: 'they do not trust the message', time: 'no time now', other_company: 'works with another company', page: 'the page was hard to use', other: 'another reason', left: 'joined and left again' }
const fill = (text: string, name: string, link: string) => text.replaceAll('{name}', name).replaceAll('{link}', link)

const TEST_LINE = 'Test message for a hiring assignment. Not from Claro Energy, not a real offer.'

/** Waits for a small AI job that runs in the background. */
async function jobDone(id: number) {
  for (let i = 0; i < 150; i++) {
    await new Promise((r) => setTimeout(r, 2000))
    const j = await api<{ status: string; error: string | null; stuck: boolean }>(`/jobs/${id}`)
    if (j.status === 'done') return
    if (j.status === 'failed') throw new Error(j.error ?? 'The AI could not do this.')
    if (j.stuck) break
  }
  throw new Error('This took too long. Please try again.')
}

function Money({ page }: { page: CampaignPage }) {
  const m = page.money!
  const width = (n: number) => `${Math.min(100, (n / m.total) * 100)}%`
  return (
    <section className="card">
      <div className="head-line"><h2>Money for this goal</h2><span className="muted">Limit {rs(m.total)}, and {rs(m.perEngineer)} per engineer</span></div>
      <div className="bar" role="img" aria-label={`${rs(m.committed)} of ${rs(m.total)} approved, ${rs(m.planned)} if all drafts are approved`}><span className="soft" style={{ width: width(m.planned) }} /><span style={{ width: width(m.committed) }} /></div>
      <p className="small"><strong>{rs(m.committed)}</strong> approved, {rs(m.reserved)} of it promised to people who joined. With all drafts: {rs(m.planned)}.</p>
    </section>
  )
}

const sample = (text: string) => fill(text, 'Ravi', 'link to the join page')

function Phone({ text }: { text: string }) {
  return <div className="phone"><div className="bubble">{sample(text)}</div></div>
}

function Texts({ c }: { c: Campaign }) {
  const [lang, setLang] = useState<'regional' | 'english'>('english')
  const t: Messages = c.texts[lang]
  return (
    <div>
      <div className="chips" role="group" aria-label="Language"><button type="button" className="chip" aria-pressed={lang === 'english'} onClick={() => setLang('english')}>English</button><button type="button" className="chip" aria-pressed={lang === 'regional'} onClick={() => setLang('regional')}>{c.language}</button></div>
      <div className="two">
        <div><h4>WhatsApp message</h4><Phone text={t.first} />{lang === 'regional' && c.back_translation && <p className="small pre"><strong>Reads in English as:</strong> {sample(c.back_translation.first)}</p>}</div>
        <div><h4>Follow-up after 3 days</h4><Phone text={t.followup} />{lang === 'regional' && c.back_translation && <p className="small pre"><strong>Reads in English as:</strong> {sample(c.back_translation.followup)}</p>}</div>
      </div>
      {lang === 'regional' && <p className="small muted">{c.back_translation ? 'Translated back by another AI call that did not see the English text. A native speaker should still read it before real use.' : 'Not translated back yet. Save the text again to try once more.'}</p>}
    </div>
  )
}

function Edit({ c, done, cancel }: { c: Campaign; done: () => Promise<void>; cancel: () => void }) {
  const [angle, setAngle] = useState(c.angle)
  const [offer, setOffer] = useState<OfferLine[]>(c.offer)
  const [places, setPlaces] = useState(c.places)
  const [texts, setTexts] = useState(c.texts)
  const qty = (k: OfferItemKey) => offer.find((o) => o.item === k)?.qty ?? 0
  const cost = offerCost(offer)
  const text = (lang: 'english' | 'regional', key: keyof Messages, label: string, max: number) => (
    <label>{label}<textarea rows={key === 'first' ? 8 : 5} value={texts[lang][key]} onChange={(e) => setTexts({ ...texts, [lang]: { ...texts[lang], [key]: e.target.value } })} /><small className={texts[lang][key].length > max ? 'error-text' : 'muted'}>{texts[lang][key].length} of {max} characters</small></label>
  )
  return (
    <div className="edit">
      <label>Angle<input value={angle} maxLength={400} onChange={(e) => setAngle(e.target.value)} /></label>
      <fieldset><legend>Offer per engineer</legend>
        {ITEMS.map(([k, v]) => (
          <label key={k} className="offer-line"><span className="grow">{v.label} <small className="muted">{v.what}. {rs(v.unitCost)}{v.maxQty > 1 ? ' each' : ''}</small></span>
            <select value={qty(k)} onChange={(e) => { const n = Number(e.target.value); setOffer([...offer.filter((o) => o.item !== k), ...(n ? [{ item: k, qty: n }] : [])]) }}>{Array.from({ length: v.maxQty + 1 }, (_, i) => <option key={i} value={i}>{i || 'no'}</option>)}</select></label>
        ))}
        <label className="offer-line"><span className="grow">Places</span><input type="number" min={1} value={places} onChange={(e) => setPlaces(Number(e.target.value))} /></label>
        <p className={cost > POLICY.offer.maxPerEngineer ? 'error-text' : ''}>{rs(cost)} per engineer × {places} = at most <strong>{rs(cost * places)}</strong></p>
      </fieldset>
      <div className="two">
        {text('english', 'first', 'English message', POLICY.campaign.message.maxChars)}{text('english', 'followup', 'English follow-up', POLICY.campaign.message.followupMaxChars)}
        {text('regional', 'first', `${c.language} message`, POLICY.campaign.message.maxChars)}{text('regional', 'followup', `${c.language} follow-up`, POLICY.campaign.message.followupMaxChars)}
      </div>
      <p className="small muted">{'{name}'} and {'{link}'} are filled in for each person.</p>
      <div className="decide"><Button kind="main" run={async () => { await api(`/campaigns/${c.id}`, { method: 'PUT', body: { angle, offer, places, texts } }); await done() }}>Save changes</Button><Button run={cancel}>Cancel</Button></div>
    </div>
  )
}

function TesterRow({ t, c, reload }: { t: Tester; c: Campaign; reload: () => Promise<void> }) {
  const [lang, setLang] = useState<'english' | 'regional'>('english')
  const [copied, setCopied] = useState('')
  const step = t.joined_at ? 'joined' : t.declined_at ? 'no' : t.sent_at ? 'followup' : 'first'
  // The page opens in the language of the message
  const inEnglish = lang === 'english' ? 'lang=en' : ''
  // Testers know it is a test, and nobody they forward it to can take it for a real offer
  const text = `[${TEST_LINE}]\n\n${fill(c.texts[lang][step === 'followup' ? 'followup' : 'first'], t.label, [t.link, inEnglish].filter(Boolean).join('?'))}`
  const sent = async () => { await post(`/testers/${t.id}/sent`); await reload() }
  const copy = async () => {
    try { await navigator.clipboard.writeText(text) } catch { throw new Error('The browser did not allow copying. Please use "Open in WhatsApp".') }
    setCopied('Copied')
    setTimeout(() => setCopied(''), 2000)
    await sent()
  }
  return (
    <li className="tester">
      <div className="grow"><strong>{t.label}</strong>
        <small className="muted">{[t.sent_at && 'sent', t.opened_at && 'opened', t.joined_at && 'joined', t.declined_at && `said no: ${REASON[t.decline_reason ?? 'other'] ?? t.decline_reason}`].filter(Boolean).join(' → ') || 'not sent yet'}</small></div>
      {c.status === 'approved' && !t.joined_at && !t.declined_at && (
        <div className="tester-actions">
          <select aria-label={`Language for ${t.label}`} value={lang} onChange={(e) => setLang(e.target.value as 'english' | 'regional')}><option value="english">English</option><option value="regional">{c.language}</option></select>
          <Button small run={copy}>{copied || `Copy ${step === 'followup' ? 'follow-up' : 'message'}`}</Button>
          <a className="btn small" href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer" onClick={() => void sent()}>Open in WhatsApp</a>
          <a className="btn small" href={`${t.link}?${['preview', inEnglish].filter(Boolean).join('&')}`} target="_blank" rel="noreferrer">Preview page</a>
        </div>
      )}
    </li>
  )
}

function Suggestions({ i, reload, versions }: { i: Insight; reload: () => Promise<void>; versions: Campaign[] }) {
  const [picked, setPicked] = useState<number[]>([])
  const next = versions.findIndex((v) => v.id === i.used_in)
  return (
    <div className="insight">
      <p className="small muted">From {i.results.sent} sent, {i.results.opened} opened, {i.results.joined} joined, {i.results.saidNo} said no. {day(i.created_at)}</p>
      {i.suggestions.map((s, k) => (
        <label key={k} className="tick"><input type="checkbox" disabled={!!i.used_in} checked={picked.includes(k)} onChange={(e) => setPicked(e.target.checked ? [...picked, k] : picked.filter((x) => x !== k))} /><span><strong>{s.change}:</strong> {s.what}<small className="muted">{s.because}</small></span></label>
      ))}
      {i.used_in ? <p className="small">Used for version {next + 1}.</p>
        : <Button disabled={!picked.length} run={async () => { const { job } = await post<{ job: number }>(`/insights/${i.id}/use`, { picked }); await jobDone(job); await reload() }}>Write a new version with these</Button>}
    </div>
  )
}

function Results({ c, reload, versions }: { c: Campaign; reload: () => Promise<void>; versions: Campaign[] }) {
  const [name, setName] = useState('')
  const [agreed, setAgreed] = useState(false)
  const r = c.results
  return (
    <section className="sub">
      <h3>Testers</h3>
      <p className="small muted">The system cannot send anything by itself. You send the message from your own WhatsApp, only to people who agreed to test.</p>
      <ul className="plain">{c.testers.map((t) => <TesterRow key={t.id} t={t} c={c} reload={reload} />)}</ul>
      {c.status === 'approved' && c.testers.length < POLICY.testers.maxPerCampaign && (
        <div className="decide">
          <label className="grow">First name of the tester<input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} /></label>
          <label className="tick"><input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />This person said yes to testing</label>
          <Button disabled={name.trim().length < 2 || !agreed} run={async () => { await post(`/campaigns/${c.id}/testers`, { label: name, agreed }); setName(''); setAgreed(false); await reload() }}>Add tester</Button>
        </div>
      )}
      {!!c.members.length && <>
        <h3>Joined</h3>
        <ul className="plain">{c.members.map((m) => <li key={m.id} className="tester"><div className="grow"><strong>{m.name}</strong><small className="muted">{m.kind} · {m.phone} · {rs(m.reserved)} set aside · {m.points} points</small></div>
          <div className="tester-actions">{m.trained ? <span className="small muted">Training done</span> : <Button small run={async () => { await post(`/members/${m.id}/training`); await reload() }}>Training done, +{POLICY.points.trainingDone}</Button>}<a className="btn small" href={`/board/${m.code}`} target="_blank" rel="noreferrer">Leaderboard</a></div></li>)}</ul>
      </>}
      {r.sent > 0 && <>
        <h3>What happened</h3>
        <dl className="numbers">{([['Sent', r.sent], ['Opened', r.opened], ['Joined', r.joined], ['Said no', r.saidNo], ['No reaction', r.noReaction]] as const).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
        {!c.isProof && <p className="small muted">With {r.sent} {r.sent === 1 ? 'person' : 'people'} this is a hint, not proof. For a real test the plan is {POLICY.learning.minForProof} or more.</p>}
        {c.insights.map((i) => <Suggestions key={i.id} i={i} reload={reload} versions={versions} />)}
        <Button run={async () => { const { job } = await post<{ job: number }>(`/campaigns/${c.id}/learn`); await jobDone(job); await reload() }}>Ask the AI what to change next</Button>
      </>}
    </section>
  )
}

const LOG_WORDS = (d: unknown) => { const x = d as { reason?: string; changed?: string[]; label?: string; picked?: string[] } | null; return x?.changed?.length ? `: ${x.changed.join(', ')}` : x?.reason ? `: ${x.reason}` : x?.label ? `: ${x.label}` : x?.picked ? `: ${x.picked.join('; ')}` : '' }

function Card({ c, version, reload, versions }: { c: Campaign; version: number; reload: () => Promise<void>; versions: Campaign[] }) {
  const [editing, setEditing] = useState(false)
  const card = useRef<HTMLElement>(null)
  // The form is much longer than the card, so the page would stay at its end
  const edit = (on: boolean) => { setEditing(on); requestAnimationFrame(() => card.current?.scrollIntoView()) }
  const [reason, setReason] = useState('')
  const status = c.status === 'approved' ? <Pill tone="good">Approved by {c.decided_by}</Pill> : c.status === 'rejected' ? <Pill tone="grey">Closed</Pill> : <Pill tone="warn">Draft, needs your approval</Pill>
  return (
    <article ref={card} className={`campaign ${c.status}`}>
      <div className="head-line"><h3>{versions.length > 1 ? `Version ${version}: ` : ''}{c.angle}</h3>{status}</div>
      {c.status === 'rejected' && c.reject_reason && <p className="muted">{c.reject_reason}</p>}
      {editing ? <Edit c={c} cancel={() => edit(false)} done={async () => { await reload(); edit(false) }} /> : <>
        <div className="offer">
          <ul>{c.offer.map((o) => { const v = POLICY.offerItems[o.item]; return <li key={o.item}><strong>{v.label}{o.qty > 1 ? ` × ${o.qty}` : ''}</strong> <span className="muted">{v.what}. {rs(v.unitCost * o.qty)}</span></li> })}</ul>
          <p>{rs(c.cost_per_engineer)} per engineer × {c.places} places = at most <strong>{rs(c.max_spend)}</strong>. Joined: {c.joined}.</p>
        </div>
        <p><strong>Why this fits:</strong> {c.why_it_fits}</p>
        <Texts c={c} />
        {c.status === 'draft' && !!c.problems.length && <Notice tone="bad"><p>This cannot be approved yet:</p><ul>{c.problems.map((p) => <li key={p}>{p}</li>)}</ul></Notice>}
        {c.status !== 'rejected' && (
          <div className="decide">
            {c.status === 'draft' && <Button kind="main" disabled={!!c.problems.length} run={async () => { await post(`/campaigns/${c.id}/approve`); await reload() }}>Approve{c.parent_id ? ' and replace the old version' : ''}</Button>}
            {!c.joined && <Button run={() => edit(true)}>Edit</Button>}
            <label className="grow"><span className="hidden">Reason</span><input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder={c.status === 'draft' ? 'Reason for rejecting (optional)' : 'Reason for stopping (optional)'} /></label>
            <Button kind="danger" confirm={c.status === 'approved' ? 'Stop this campaign? The join links close at once.' : undefined} run={async () => { await post(`/campaigns/${c.id}/reject`, { reason }); await reload() }}>{c.status === 'draft' ? 'Reject' : 'Stop campaign'}</Button>
          </div>
        )}
      </>}
      {(c.status === 'approved' || !!c.testers.length) && <Results c={c} reload={reload} versions={versions} />}
      <details><summary>Who did what</summary><ul className="small">{c.log.map((l, i) => <li key={i}>{day(l.at)}: {l.who} {l.action}{LOG_WORDS(l.detail)}</li>)}</ul></details>
    </article>
  )
}

export default function Campaigns({ id, working, started, picked }: { id: number; working: boolean; started: () => Promise<void>; picked: number }) {
  const { data, error, reload } = useLoad<CampaignPage>(() => api(`/runs/${id}/campaigns`), [id])
  if (!data) return <Loading error={error} />
  // The label at the top of the page depends on the open drafts, so both are read again
  const refresh = async () => { await Promise.all([reload(), started()]) }
  const again = <Button confirm={data.campaigns.length ? 'Write the drafts again? Approved campaigns stay as they are, other drafts are replaced.' : undefined} disabled={working} run={async () => { await post(`/runs/${id}/campaigns`); await refresh() }}>Write the campaigns again</Button>
  if (!data.campaigns.length) return working ? <p className="muted">The AI has not reached this step yet.</p> : <><p>There is no campaign for this goal yet.</p><WhatHelps id={id} picked={picked} />{again}</>
  return (
    <>
      {data.money && <Money page={data} />}
      {data.segments.map((s) => {
        const versions = data.campaigns.filter((c) => c.segment_id === s.id)
        if (!versions.length) return null
        return (
          <section className="card" key={s.id}>
            <h2>{s.name}</h2>
            <p>{s.reason}</p>
            {!s.businesses.length ? <Notice tone="warn">No picked business fits this group any more. Its rule was: {s.rule}. You can have the campaigns written again for the new list.</Notice> : <details><summary>{s.businesses.length} {s.businesses.length === 1 ? 'business' : 'businesses'}, picked by the rule: {s.rule}</summary><ul className="columns">{s.businesses.map((b) => <li key={b.id}>{b.name} <span className="muted small">{b.installs} installations, {b.score} points</span></li>)}</ul></details>}
            {[...versions].reverse().map((c) => <Card key={`${c.id}${c.status}`} c={c} version={versions.indexOf(c) + 1} versions={versions} reload={refresh} />)}
          </section>
        )
      })}
      {again}
    </>
  )
}
