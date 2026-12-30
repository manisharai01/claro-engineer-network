import { useState } from 'react'
import { LANG_NAME, offerLine, TEXT, type Lang } from '../../shared/join-text.ts'
import { POLICY, type OfferItemKey } from '../../shared/policy.ts'
import { post } from '../api.ts'
import { forget as forgetAll } from '../memory.ts'
import { OpeningLink, place, useLang, useLoad } from '../ui.tsx'

type Level = 'Starter' | 'Silver' | 'Gold'
interface View {
  district: string; others: number; lang: Exclude<Lang, 'en'>
  me: { rank: number; name: string; points: number; level: Level; next: { name: Level; missing: number } | null; shown: boolean; code: string; offer: { item: OfferItemKey; qty: number }[] }
  list: { rank: number; name: string; points: number; level: Level; me: boolean }[]
}

/** The leaderboard of one district. First names and points only. */
export default function Board({ code }: { code: string }) {
  const { data: v, error } = useLoad<View>(`/board/${code}`)
  const [lang, setLang] = useLang(v?.lang)
  const [gone, setGone] = useState(false)
  const [problem, setProblem] = useState('')
  const t = TEXT[lang]
  if (gone) return <main className="mobile"><section className="card"><p>{t.forgotten}</p></section></main>
  if (!v) return <OpeningLink error={error} />
  const forget = async () => {
    if (!window.confirm(t.forgetSure)) return
    try { await post(`/board/${code}/forget`); setGone(true); forgetAll({ me: false }) } catch (e) { setProblem((e as Error).message) }
  }
  const P = POLICY.points
  return (
    <main className="mobile">
      <p className="demo">{t.demo}</p>
      <div className="langs" role="group" aria-label="Language">{(['en', v.lang] as Lang[]).map((l) => <button key={l} type="button" lang={l} aria-pressed={lang === l} onClick={() => setLang(l)}>{LANG_NAME[l]}</button>)}</div>
      <h1>{t.board.replace('{district}', place(v.district))}</h1>
      <section className="card me">
        <div><span className="big">{v.me.rank}</span><small>{t.rank}</small></div>
        <div><span className="big">{v.me.points}</span><small>{t.points}</small></div>
        <div><span className="big">{t.levels[v.me.level]}</span><small>{t.level}</small></div>
        <p>{t.benefits[v.me.level]}{v.me.next && <small>{t.toNext.replace('{n}', String(v.me.next.missing)).replace('{level}', t.levels[v.me.next.name])}</small>}</p>
      </section>
      <section className="card gift"><h2>{t.benefitsOf}</h2>
        <ul>{v.me.offer.map((o) => <li key={o.item}>{offerLine(t, o.item, o.qty)}</li>)}{v.me.level !== 'Starter' && <li>{t.benefits[v.me.level]}</li>}</ul></section>
      <ol className="board">{v.list.map((m, i) => (
        <li key={i} className={m.me ? 'mine' : ''}><span className="place">{m.rank}</span><span className="grow"><strong>{m.name}</strong>{m.me && <small> ({t.you})</small>}<small className="muted">{t.levels[m.level]} · {t.benefits[m.level]}</small></span><span>{m.points}</span></li>
      ))}</ol>
      {v.others > 0 && <p className="small muted">{t.hidden.replace('{n}', String(v.others))}</p>}
      <section className="card"><h2>{t.code}</h2><p className="code">{v.me.code}</p><p className="small muted">{t.codeHelp}</p></section>
      <section className="card"><h2>{t.earn}</h2><ul className="plain earn">{([['joined', P.joined], ['profile', P.profileComplete], ['training', P.trainingDone], ['friend', P.referralJoined]] as const).map(([k, n]) => <li key={k}><span className="grow">{t.earnBy[k]}</span><strong>+{n}</strong></li>)}</ul></section>
      {problem && <p className="notice bad" role="alert">{problem}</p>}
      <button type="button" className="btn wide" onClick={() => void forget()}>{t.forget}</button>
    </main>
  )
}
