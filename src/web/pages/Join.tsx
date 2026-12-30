import { useEffect, useState, type FormEvent } from 'react'
import { LANG_NAME, offerLine, TEXT, type JoinError, type Lang } from '../../shared/join-text.ts'
import type { OfferItemKey } from '../../shared/policy.ts'
import { post, type Refused } from '../api.ts'
import { load } from '../memory.ts'
import { go, OpeningLink, place, useLang, useLoad } from '../ui.tsx'

interface View { name: string; open: boolean; offer: { item: OfferItemKey; qty: number }[]; districts: string[]; district: string; lang: Exclude<Lang, 'en'>; memberCode: string | null; declined: boolean }

/** The page behind the link in a message. Made for a small phone. */
export default function Join({ token }: { token: string }) {
  const preview = new URLSearchParams(location.search).has('preview')
  const { data: v, error } = useLoad<View>(`/join/${token}`)
  const [lang, setLang] = useLang(v?.lang)
  const [step, setStep] = useState<'form' | 'why' | 'bye'>('form')
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const [skills, setSkills] = useState<string[]>([])
  useEffect(() => { if (!preview) post(`/join/${token}/open`).catch(() => {}) }, [token, preview])
  if (!v) return <OpeningLink error={error} />
  const t = TEXT[lang]

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    const text = (k: string) => String(f.get(k) ?? '').trim()
    const phone = text('phone').replace(/\D/g, '').replace(/^(?:0|91)(?=\d{10}$)/, '')
    if (text('name').length < 2 || /\d/.test(text('name'))) return setProblem(t.errName)
    if (!/^[6-9]\d{9}$/.test(phone)) return setProblem(t.errPhone)
    // The field knows its own limits, also for "2.5"
    if (!(e.currentTarget.elements.namedItem('years') as HTMLInputElement).validity.valid) return setProblem(t.errYears)
    if (!f.get('consent')) return setProblem(t.errConsent)
    if (preview) return setProblem('This is only a preview. Nothing is saved.')
    setBusy(true); setProblem('')
    try {
      const { code } = await post<{ code: string }>(`/join/${token}`, {
        name: text('name'), phone, kind: text('kind'), district: text('district'), years: text('years') === '' ? null : Number(text('years')), skills,
        referral: text('referral') || undefined, consent: true, consentText: t.consent, showOnBoard: !!f.get('showMe'),
      })
      setLang(lang) // kept, so that the leaderboard opens in the same language
      await load(`/board/${code}`)
      go(`/board/${code}`)
      void load(`/join/${token}`) // for the way back
    } catch (x) { setProblem(t[(x as Refused).key as JoinError] ?? (x as Error).message); setBusy(false) }
  }
  const sayNo = async (reason: string) => { if (!preview) await post(`/join/${token}/no`, { reason }).catch(() => {}); setStep('bye') }

  return (
    <main className="mobile">
      <p className="demo">{t.demo}</p>
      <div className="langs" role="group" aria-label="Language">{(['en', v.lang] as Lang[]).map((l) => <button key={l} type="button" lang={l} aria-pressed={lang === l} onClick={() => setLang(l)}>{LANG_NAME[l]}</button>)}</div>
      <p className="hello">{t.hello.replace('{name}', v.name)}</p>
      <h1>{t.title}</h1>
      {v.memberCode ? <section className="card"><p>{t.joined}</p><button type="button" className="btn main wide" onClick={() => go(`/board/${v.memberCode}`)}>{t.openBoard}</button></section>
        : step === 'bye' ? <section className="card"><p>{t.goodbye}</p></section>
          : !v.open ? <section className="card"><p>{t.closed}</p></section>
            : step === 'why' ? (
              <section className="card"><h2>{t.why}</h2>{Object.entries(t.reason).map(([k, label]) => <button key={k} type="button" className="btn wide" onClick={() => void sayNo(k)}>{label}</button>)}</section>
            ) : (
              <>
                <p>{t.intro}</p>
                <section className="card gift"><h2>{t.get}</h2>
                  <ul>{v.offer.map((o) => <li key={o.item}>{offerLine(t, o.item, o.qty)}</li>)}</ul>
                  <p className="small">{t.noPromise}</p></section>
                <form className="card" onSubmit={(e) => void submit(e)} noValidate>
                  <label>{t.name}<input name="name" autoComplete="name" defaultValue={v.name} maxLength={60} /></label>
                  <label>{t.phone}<input name="phone" type="tel" inputMode="numeric" autoComplete="tel-national" maxLength={16} /></label>
                  <label>{t.kind}<select name="kind" defaultValue="freelancer">{Object.entries(t.kinds).map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select></label>
                  <label>{t.district}<select name="district" defaultValue={v.district}>{v.districts.map((d) => <option key={d} value={d}>{place(d)}</option>)}</select></label>
                  <label>{t.years}<input name="years" type="number" inputMode="numeric" min={0} max={60} /></label>
                  <fieldset><legend>{t.skills}</legend><div className="chips">{Object.entries(t.skill).map(([k, label]) => <button key={k} type="button" className="chip" aria-pressed={skills.includes(k)} onClick={() => setSkills(skills.includes(k) ? skills.filter((s) => s !== k) : [...skills, k])}>{label}</button>)}</div></fieldset>
                  <label>{t.friendCode}<input name="referral" maxLength={12} autoCapitalize="characters" autoComplete="off" /></label>
                  <label className="tick"><input type="checkbox" name="consent" /><span>{t.consent}</span></label>
                  <label className="tick"><input type="checkbox" name="showMe" /><span>{t.showMe}</span></label>
                  <p className="small muted">{t.noDocs}</p>
                  {problem && <p className="notice bad" role="alert">{problem}</p>}
                  <button className="btn main wide" disabled={busy}>{busy ? t.wait : t.submit}</button>
                  <button type="button" className="btn wide" onClick={() => setStep('why')}>{t.no}</button>
                </form>
              </>
            )}
    </main>
  )
}
