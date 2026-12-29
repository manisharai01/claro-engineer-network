import type { AnalystFindings, Evidence, FoundBusiness, LeadFacts, ScoreResult, SourceKind } from '../shared/types.ts'
import { findMatch, isWeakName, nameKey, type Known, type MatchResult } from '../core/match.ts'
import { districtInstalls, scoreBusiness } from '../core/score.ts'
import { json, type Query } from './db.ts'
import type { Ctx } from './llm.ts'
import { parseDeactivated } from '../core/portal.ts'
import { hostOf, sha } from './tools/fetch.ts'

/** Saves what the readers found and ties records from different sources to one business. */

export interface SaveInput {
  sourceKey: string
  sourceName: string
  kind: SourceKind
  url: string
  method: 'auto' | 'hand' | 'archive'
  snapshotId: number | null
  state: string
  records: FoundBusiness[]
}
export interface SaveReport { read: number; added: number; merged: number; lookalikes: number; sharedContacts: number }

interface BusinessRow extends Known { shares_contact_with: number[]; looks_like: number[] }

export async function saveRecords(ctx: Ctx, input: SaveInput): Promise<SaveReport> {
  const report: SaveReport = { read: input.records.length, added: 0, merged: 0, lookalikes: 0, sharedContacts: 0 }
  await ctx.db.tx(async (q) => {
    const known = await q.rows<BusinessRow>(
      'SELECT id, name, phones, emails, district AS home, pin, shares_contact_with, looks_like FROM businesses WHERE state = $1 ORDER BY id', [input.state])
    // An entry we have seen before belongs to the business it was tied to then
    const seen = new Map((await q.rows<{ fingerprint: string; business_id: number; matched_by: 'phone' | 'email' | 'name' }>(
      'SELECT e.fingerprint, e.business_id, e.matched_by FROM evidence e JOIN businesses b ON b.id = e.business_id WHERE e.source_key = $1 AND b.state = $2', [input.sourceKey, input.state]))
      .map((r) => [r.fingerprint, r]))
    for (const rec of input.records) {
      // The portal says where a vendor works, every other source says where it is registered
      const home = input.kind === 'portal' ? null : rec.district
      const before = seen.get(fingerprintOf(rec))
      const m: MatchResult = before
        ? { id: before.business_id, by: before.matched_by }
        : findMatch(known, { name: rec.name, phones: rec.phones, emails: rec.emails, home, pin: rec.pin })
      let id = m.id
      if (id !== null) {
        report.merged++
        const b = known.find((k) => k.id === id)!
        b.phones = [...new Set([...b.phones, ...rec.phones])]
        b.emails = [...new Set([...b.emails, ...rec.emails])]
        b.home ??= home
        b.pin ??= rec.pin
        await q.rows(
          `UPDATE businesses SET phones = $2::jsonb, emails = $3::jsonb, district = COALESCE(district, $4), pin = COALESCE(pin, $5),
             address = COALESCE(address, $6), website = COALESCE(website, $7) WHERE id = $1`,
          [id, json(b.phones), json(b.emails), home, rec.pin, rec.address, rec.website])
      } else {
        const row = await q.one<{ id: number }>(
          `INSERT INTO businesses (name, name_key, state, district, address, pin, phones, emails, website, shares_contact_with, looks_like)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10::jsonb, $11::jsonb) RETURNING id`,
          [rec.name, nameKey(rec.name), input.state, home, rec.address, rec.pin, json(rec.phones), json(rec.emails), rec.website,
            json(m.id === null ? m.sharesContactWith : []), json(m.id === null ? m.looksLike : [])])
        id = row!.id
        report.added++
        if (m.id === null) {
          for (const [other, column] of [...m.sharesContactWith.map((o) => [o, 'shares_contact_with'] as const), ...m.looksLike.map((o) => [o, 'looks_like'] as const)]) {
            await q.rows(`UPDATE businesses SET ${column} = ${column} || $2::jsonb WHERE id = $1`, [other, json([id])])
          }
          report.sharedContacts += m.sharesContactWith.length
          report.lookalikes += m.looksLike.length
        }
        known.push({ id, name: rec.name, phones: rec.phones, emails: rec.emails, home, pin: rec.pin, shares_contact_with: [], looks_like: [] })
      }
      await saveEvidence(q, id, input, rec, m.id === null ? 'first' : m.by)
    }
  })
  return report
}

/** The same entry read again has the same fingerprint, so a second run does not double the evidence. */
const fingerprintOf = (rec: FoundBusiness) => sha([nameKey(rec.name), rec.district ?? '', rec.pin ?? '', ...[...rec.phones].sort()].join('|'))

export async function saveEvidence(q: Query, businessId: number, input: Omit<SaveInput, 'records' | 'state'>, rec: FoundBusiness, matchedBy: string): Promise<number> {
  const row = await q.one<{ id: number }>(
    // The date is the day the source was read, also when a hand lookup is used weeks later
    `INSERT INTO evidence (business_id, snapshot_id, source_key, source_name, kind, url, method, matched_by, data, fingerprint, seen_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, COALESCE((SELECT fetched_at FROM snapshots WHERE id = $2), now()))
     ON CONFLICT (business_id, source_key, fingerprint) DO UPDATE
       SET data = EXCLUDED.data, snapshot_id = EXCLUDED.snapshot_id, url = EXCLUDED.url, method = EXCLUDED.method, seen_at = EXCLUDED.seen_at
     RETURNING id`,
    [businessId, input.snapshotId, input.sourceKey, input.sourceName, input.kind, input.url, input.method, matchedBy, json(rec), fingerprintOf(rec)])
  return row!.id
}

export async function evidenceOf(q: Query, businessId: number): Promise<Evidence[]> {
  const rows = await q.rows<{ id: number; source_key: string; kind: SourceKind; source_name: string; url: string; method: Evidence['method']; seen_at: Date; data: FoundBusiness; matched_by: Evidence['matchedBy'] }>(
    'SELECT id, source_key, kind, source_name, url, method, seen_at, data, matched_by FROM evidence WHERE business_id = $1 ORDER BY id', [businessId])
  return rows.map((r) => ({
    id: r.id, sourceKey: r.source_key, kind: r.kind, sourceName: r.source_name, url: r.url, method: r.method,
    seenAt: new Date(r.seen_at).toISOString(), data: r.data, matchedBy: r.matched_by,
  }))
}

/** Of all websites ever tried for a business, only the one that was checked in this goal. An earlier goal may have tried another one. */
export const ofThisGoal = <E extends { kind: string; url: string }>(evidence: E[], findings: AnalystFindings | null) =>
  evidence.filter((e) => e.kind !== 'website' || (!!findings?.website && hostOf(e.url) === hostOf(findings.website.url)))

/** Businesses that have at least one entry in the district(s) of the goal. */
export async function businessesInArea(q: Query, state: string, districts: string[]): Promise<{ id: number; name: string }[]> {
  return q.rows(
    `SELECT b.id, b.name FROM businesses b WHERE b.state = $1
       AND EXISTS (SELECT 1 FROM evidence e WHERE e.business_id = b.id AND $2::jsonb ? (e.data->>'district')) ORDER BY b.id`,
    [state, json(districts)])
}

export interface Area { state: string; districts: string[] }

/** Is this business on the portal's list of deactivated vendors? Only the same phone or email says so. The same name alone can be another firm, so it is a note, not a verdict. */
export async function deactivatedInfo(q: Query, state: string, b: { name: string; phones: string[]; emails: string[] }) {
  const snaps = await q.rows<{ content: string }>(
    `SELECT content FROM snapshots WHERE source_key = 'pmsg_deactivated' AND split_part(label, '|', 1) = $1 ORDER BY fetched_at DESC LIMIT 1`, [state])
  if (!snaps[0]) return { checked: false as const, hit: null, namesake: null }
  const list = parseDeactivated(snaps[0].content)
  const hit = list.find((d) => (d.phone && b.phones.includes(d.phone)) || (d.email && b.emails.includes(d.email)))
  const namesake = hit ? undefined : list.find((d) => !isWeakName(d.name) && nameKey(d.name) === nameKey(b.name))
  return { checked: true as const, hit: hit ? { reason: hit.reason, date: hit.date } : null, namesake: namesake?.date ?? null }
}

/** Works out the score of one business for one goal and saves it. */
export async function rescore(q: Query, runId: number, area: Area, businessId: number): Promise<ScoreResult | null> {
  const b = await q.one<BusinessRow>('SELECT id, name, phones, emails, shares_contact_with, looks_like FROM businesses WHERE id = $1', [businessId])
  if (!b) return null
  const lead = await q.one<{ findings: AnalystFindings | null }>('SELECT findings FROM leads WHERE run_id = $1 AND business_id = $2', [runId, businessId])
  const names = async (ids: number[]) => ids.length
    ? (await q.rows<{ name: string }>('SELECT name FROM businesses WHERE $1::jsonb @> to_jsonb(id)', [json(ids)])).map((r) => r.name) : []
  const findings = lead?.findings ?? null
  const cleared = new Set(findings?.lookalikes.filter((l) => l.same !== 'unclear').map((l) => l.id))
  const evidence = ofThisGoal(await evidenceOf(q, businessId), findings)
  const off = await deactivatedInfo(q, area.state, b)
  const result = scoreBusiness({
    evidence, findings, askedDistricts: area.districts,
    deactivated: off.hit, namesakeOff: off.namesake,
    contactSharedWith: await names(b.shares_contact_with),
    looksLike: await names(b.looks_like.filter((id) => !cleared.has(id))),
  })
  await q.rows(
    `INSERT INTO leads (run_id, business_id, score, verdict, result) VALUES ($1, $2, $3, $4, $5::jsonb)
     ON CONFLICT (run_id, business_id) DO UPDATE SET score = EXCLUDED.score, verdict = EXCLUDED.verdict, result = EXCLUDED.result`,
    [runId, businessId, result.score, result.verdict, json(result)])
  return result
}

/** Joins a second record into the first one, after the analyst found they are the same business. */
export async function mergeBusinesses(ctx: Ctx, keepId: number, otherId: number): Promise<boolean> {
  return ctx.db.tx(async (q) => {
    const both = await q.rows<BusinessRow & { address: string | null; website: string | null }>(
      'SELECT id, name, phones, emails, district AS home, pin, address, website, shares_contact_with, looks_like FROM businesses WHERE id IN ($1, $2) FOR UPDATE', [keepId, otherId])
    const a = both.find((x) => x.id === keepId)
    const b = both.find((x) => x.id === otherId)
    if (!a || !b) return false
    await q.rows(
      `UPDATE evidence SET business_id = $1, matched_by = 'ai' WHERE business_id = $2
         AND NOT EXISTS (SELECT 1 FROM evidence x WHERE x.business_id = $1 AND x.source_key = evidence.source_key AND x.fingerprint = evidence.fingerprint)`, [keepId, otherId])
    const without = (ids: number[]) => ids.filter((i) => i !== keepId && i !== otherId)
    await q.rows(
      `UPDATE businesses SET phones = $2::jsonb, emails = $3::jsonb, district = COALESCE(district, $4), pin = COALESCE(pin, $5), address = COALESCE(address, $6),
         website = COALESCE(website, $7), shares_contact_with = $8::jsonb, looks_like = $9::jsonb WHERE id = $1`,
      [keepId, json([...new Set([...a.phones, ...b.phones])]), json([...new Set([...a.emails, ...b.emails])]), b.home, b.pin, b.address, b.website,
        json([...new Set(without([...a.shares_contact_with, ...b.shares_contact_with]))]), json([...new Set(without([...a.looks_like, ...b.looks_like]))])])
    await q.rows('DELETE FROM businesses WHERE id = $1', [otherId])
    return true
  })
}

/** Picks the best businesses for the goal. Only checked ones, or ones a person accepted, can be picked. */
export async function chooseLeads(q: Query, runId: number, count: number): Promise<number> {
  await q.rows('UPDATE leads SET chosen = false WHERE run_id = $1', [runId])
  const rows = await q.rows(
    `UPDATE leads SET chosen = true WHERE run_id = $1 AND business_id IN (
       SELECT business_id FROM leads WHERE run_id = $1 AND review IS DISTINCT FROM 'rejected'
         AND (review = 'accepted' OR (verdict = 'verified' AND in_depth)) ORDER BY score DESC, business_id LIMIT $2) RETURNING business_id`, [runId, count])
  return rows.length
}

const COMPANY = /\b(pvt|private|ltd|limited|llp)\b/i

export async function leadFacts(q: Query, runId: number, area: Area, onlyChosen = true): Promise<LeadFacts[]> {
  const leads = await q.rows<{ business_id: number; name: string; score: number; verdict: LeadFacts['verdict']; result: ScoreResult; findings: AnalystFindings | null }>(
    `SELECT l.business_id, b.name, l.score, l.verdict, l.result, l.findings FROM leads l JOIN businesses b ON b.id = l.business_id
     WHERE l.run_id = $1 AND ($2 = false OR l.chosen) ORDER BY l.score DESC, l.business_id`, [runId, onlyChosen])
  const out: LeadFacts[] = []
  for (const l of leads) {
    const ownSite = l.findings?.website?.status === 'belongs'
    const ev = ofThisGoal(await evidenceOf(q, l.business_id), l.findings).filter((e) => e.kind !== 'website' || ownSite)
    const best = ev.filter((e) => e.kind === 'portal').sort((a, b) => (b.data.ratingCount ?? 0) - (a.data.ratingCount ?? 0))[0]
    out.push({
      id: l.business_id, name: l.name, score: l.score, verdict: l.verdict,
      installs: districtInstalls(ev, area.districts),
      rating: best?.data.rating ?? 0, ratingCount: best?.data.ratingCount ?? 0,
      sources: l.result?.sources ?? 0,
      hasWebsite: ownSite,
      stateListed: ev.some((e) => e.kind === 'state_list' || e.kind === 'older_list'),
      localAddress: ev.some((e) => e.kind !== 'portal' && !!e.data.district && area.districts.includes(e.data.district)),
      company: COMPANY.test(l.name),
    })
  }
  return out
}
