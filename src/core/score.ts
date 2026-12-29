import { POLICY } from '../shared/policy.ts'
import { websiteFromEmail } from './match.ts'
import { listOf, placeName, type AnalystFindings, type Evidence, type Flag, type ScorePart, type ScoreResult, type Verdict } from '../shared/types.ts'

/**
 * The trust score. Plain arithmetic over saved evidence, so the same evidence always gives the
 * same score and every point can be traced to a source. The AI collects facts, it gives no points.
 */

export interface ScoreInput {
  evidence: Evidence[]
  findings: AnalystFindings | null
  /** The district(s) the goal asked for, upper case. */
  askedDistricts: string[]
  /** Reason from the portal's deactivated list, if the business is on it. */
  deactivated: { reason: string; date: string } | null
  /** The day another vendor with the same name was deactivated, one with a different phone and email. */
  namesakeOff?: string | null
  /** Names of other businesses that use the same phone or email. */
  contactSharedWith: string[]
  /** Names of other businesses with nearly the same name. */
  looksLike: string[]
}

const S = POLICY.score

const uniq = <T,>(xs: T[]) => [...new Set(xs)]
const sameDistrict = (d: string | null, asked: string[]) => !!d && asked.includes(d.toUpperCase())

export function districtInstalls(evidence: Evidence[], asked: string[]): number {
  const byDistrict = new Map<string, number>()
  for (const e of evidence) {
    if (e.kind !== 'portal' || !sameDistrict(e.data.district, asked)) continue
    const d = e.data.district!.toUpperCase()
    byDistrict.set(d, Math.max(byDistrict.get(d) ?? 0, e.data.installs ?? 0))
  }
  return [...byDistrict.values()].reduce((a, b) => a + b, 0)
}

export function scoreBusiness(input: ScoreInput): ScoreResult {
  const { findings, askedDistricts } = input
  const flags: Flag[] = []
  const parts: ScorePart[] = []

  // A website counts as a source only when it was found to belong to this business, and when our program could read it.
  const websiteOk = findings?.website?.status === 'belongs'
  const websiteRead = websiteOk && !findings?.website?.unreadable
  const usable = input.evidence.filter((e) => e.kind !== 'deactivated' && (e.kind !== 'website' || websiteRead))
  const sources = uniq(usable.map((e) => e.sourceKey)).length
  const ids = (list: Evidence[]) => list.map((e) => e.id)

  // 1. Official registration
  {
    const portal = usable.filter((e) => e.kind === 'portal')
    const state = usable.filter((e) => e.kind === 'state_list')
    const older = usable.filter((e) => e.kind === 'older_list')
    const register = usable.filter((e) => e.kind === 'business_register')
    const r = S.registration
    const raw =
      (portal.length ? r.currentPortal : 0) +
      (state.length ? r.stateList : 0) +
      (older.length ? r.olderList : 0) +
      (register.length ? r.businessRegister : 0)
    const names = uniq([...portal, ...state, ...older, ...register].map((e) => e.sourceName))
    parts.push({
      key: 'registration',
      label: 'Official registration',
      points: Math.min(r.max, raw),
      max: r.max,
      why: names.length ? `Listed by: ${names.join(', ')}` : 'Not found in any official list',
      evidenceIds: ids([...portal, ...state, ...older, ...register]),
    })
  }

  // 2. Finished work in the district(s) asked for
  const installs = districtInstalls(usable, askedDistricts)
  {
    const band = S.workNearby.bands.find(([from]) => installs >= from)
    parts.push({
      key: 'workNearby',
      label: 'Finished work nearby',
      points: band ? band[1] : 0,
      max: S.workNearby.max,
      why: installs ? `${installs} installations in ${listOf(askedDistricts.map(placeName))}` : 'No installation count found here',
      evidenceIds: ids(usable.filter((e) => e.kind === 'portal')),
    })
  }

  // 3. Customer rating
  {
    const best = usable
      .filter((e) => e.kind === 'portal' && e.data.rating != null && (e.data.ratingCount ?? 0) > 0)
      .sort((a, b) => (b.data.ratingCount ?? 0) - (a.data.ratingCount ?? 0))[0]
    const R = S.rating
    let points = 0
    let why = 'No customer rating found'
    if (best) {
      const n = best.data.ratingCount ?? 0
      const avg = best.data.rating ?? 0
      if (n < R.minRatings) {
        points = 3
        why = `${avg} from only ${n} ratings, too few to say much`
      } else {
        points = avg >= R.good ? 10 : avg >= R.fair ? 6 : 2
        if (n >= R.manyRatings && avg >= R.fair) points += avg >= R.good ? 5 : 3
        why = `${avg} from ${n.toLocaleString('en-IN')} ratings`
      }
    } else {
      flags.push({ code: 'no_rating', text: 'No customer rating to look at.', serious: false })
    }
    parts.push({ key: 'rating', label: 'Customer rating', points, max: R.max, why, evidenceIds: best ? [best.id] : [] })
  }

  // 4. Do the sources agree on who this is?
  const contactSources = sourcesSharingContact(usable)
  {
    const I = S.identity
    let points = contactSources.length >= 3 ? I.contactInThree : contactSources.length === 2 ? I.contactInTwo : 0
    const why = [contactSources.length >= 2 ? `Same phone or email in ${contactSources.length} sources` : 'Phone or email seen in one source only']
    if (findings?.addressAgreement === 'same') {
      points += I.addressAgrees
      why.push('address agrees')
    }
    if (findings?.addressAgreement === 'different') why.push('address differs')
    parts.push({
      key: 'identity',
      label: 'Sources agree',
      points: Math.min(I.max, points),
      max: I.max,
      why: why.join(', '),
      evidenceIds: ids(usable.filter((e) => contactSources.includes(e.sourceKey))),
    })
  }

  // 5. Can be reached and is based here
  {
    const P = S.presence
    const local = usable.filter((e) => e.kind !== 'portal' && sameDistrict(e.data.district, askedDistricts))
    const elsewhere = usable.filter((e) => e.kind !== 'portal' && e.data.district && !sameDistrict(e.data.district, askedDistricts))
    const points = (websiteOk ? P.websiteLive : 0) + (local.length ? P.localPin : 0)
    const why = [
      websiteRead ? 'own website works' : websiteOk ? 'own website opens, but our program cannot read it' : findings?.website?.unreadable ? 'a website was found, but our program cannot read it' : findings?.website?.status === 'unclear' ? 'a website was found, but it may not be theirs' : 'no working website found',
      local.length ? 'registered address is local' : elsewhere.length ? `based in ${uniq(elsewhere.map((e) => placeName(e.data.district!))).join(', ')}` : 'no local address found',
    ]
    parts.push({ key: 'presence', label: 'Reachable and local', points, max: P.max, why: why.join(', '), evidenceIds: ids([...local.filter((e) => e.kind !== 'website'), ...input.evidence.filter((e) => e.kind === 'website' && websiteOk)]) })
    if (!local.length && elsewhere.length) {
      flags.push({ code: 'pin_outside', text: `Registered in ${uniq(elsewhere.map((e) => placeName(e.data.district!))).join(', ')}, works here.`, serious: false })
    }
  }

  // Things that take points away or need a person
  let penalty = 0
  const penaltyWhy: string[] = []
  if (findings?.addressAgreement === 'different') {
    penalty += S.penalty.addressDiffers
    penaltyWhy.push('address differs between sources')
    // Same phone in two official sources but another address usually means they moved.
    // Without a shared phone we cannot be sure it is the same business at all.
    flags.push({
      code: 'address_differs',
      text: findings.addressReason || 'The address is not the same in every source.',
      serious: contactSources.length < 2,
    })
  }
  if (input.contactSharedWith.length) {
    penalty += S.penalty.contactUsedByOther
    penaltyWhy.push('contact also used by another business')
    flags.push({ code: 'contact_used_by_other', text: `The same phone or email is listed for ${input.contactSharedWith.join(', ')}.`, serious: true })
  }
  if (penalty) parts.push({ key: 'penalty', label: 'Mismatches', points: -penalty, max: 0, why: penaltyWhy.join(', '), evidenceIds: [] })

  if (input.looksLike.length) {
    flags.push({
      code: 'possible_duplicate',
      text: `Name is almost the same as ${uniq(input.looksLike).join(', ')}. Could be one business or two.`,
      serious: contactSources.length < 2,
    })
  }

  let score = Math.max(0, Math.min(100, parts.reduce((a, p) => a + p.points, 0)))
  if (input.deactivated) {
    score = Math.min(score, S.deactivatedCap)
    flags.unshift({
      code: 'deactivated',
      text: `On the portal's list of deactivated vendors since ${input.deactivated.date} (${input.deactivated.reason}).`,
      serious: true,
    })
  } else if (input.namesakeOff) {
    flags.push({ code: 'deactivated_namesake', text: `A vendor with the same name was switched off on the portal on ${input.namesakeOff}. Phone and email are not the same, so it can be another business.`, serious: false })
  }

  let verdict: Verdict
  if (input.deactivated) verdict = 'needs_review'
  else if (sources < S.minSources) {
    verdict = 'not_enough_evidence'
    flags.push({ code: 'one_source', text: sources === 1 ? 'Only one source knows this business.' : 'No source could be tied to this business.', serious: true })
  } else {
    // Two firms can have the same name. Something else has to say that both sources mean this one.
    const tied = contactSources.length > 1 || findings?.addressAgreement === 'same' || websiteRead
    if (!tied) flags.push({ code: 'same_name_only', text: 'The sources share only the name. No phone, email or address shows that they mean the same business.', serious: true })
    else if (!portalIsTied(usable)) flags.push({ code: 'work_by_name', text: 'The national portal lists the installations and the rating under this name, but with no phone or email that another source has too. Please check that it is the same firm.', serious: true })
    verdict = flags.some((f) => f.serious) || score < S.verifiedFrom ? 'needs_review' : 'verified'
  }

  return { score, verdict, parts, flags, sources }
}

/** What ties an entry to one firm: its phones, its emails and the company's own address on the web. */
const tiesOf = (e: Evidence) => [
  ...e.data.phones, ...e.data.emails, ...e.data.emails.map(websiteFromEmail),
  e.kind === 'website' && URL.canParse(e.url) ? new URL(e.url).hostname.replace(/^www\./, '') : null,
].filter((x) => x !== null)

/** Installations and ratings, almost half of the points, come only from the portal. So its entry needs more than the right name. */
function portalIsTied(evidence: Evidence[]): boolean {
  const portal = evidence.filter((e) => e.kind === 'portal')
  const others = new Set(evidence.filter((e) => e.kind !== 'portal').flatMap(tiesOf))
  return !portal.length || portal.flatMap(tiesOf).some((t) => others.has(t))
}

/** The sources that share a phone or an email with at least one other source. */
export function sourcesSharingContact(evidence: Evidence[]): string[] {
  const seen = new Map<string, Set<string>>()
  for (const e of evidence) {
    for (const c of [...e.data.phones, ...e.data.emails]) {
      if (!seen.has(c)) seen.set(c, new Set())
      seen.get(c)!.add(e.sourceKey)
    }
  }
  const out = new Set<string>()
  for (const keys of seen.values()) if (keys.size > 1) for (const k of keys) out.add(k)
  return [...out]
}
