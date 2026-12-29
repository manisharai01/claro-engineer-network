import { describe, expect, it } from 'vitest'
import { districtInstalls, scoreBusiness, type ScoreInput } from '../src/core/score.ts'
import type { AnalystFindings, Evidence, FoundBusiness } from '../src/shared/types.ts'

let id = 0
const ev = (over: Partial<Omit<Evidence, 'data'>> & { data?: Partial<FoundBusiness> }): Evidence => {
  const { data, ...rest } = over
  return {
    id: ++id, sourceKey: 'pmsg', kind: 'portal', sourceName: 'PM Surya Ghar', url: 'https://example.org', method: 'hand',
    seenAt: '2026-12-28', matchedBy: 'first',
    ...rest,
    data: { name: 'Test Solar', phones: [], emails: [], address: null, pin: null, district: 'WARANGAL', website: null, quote: 'q', ...data },
  }
}
const portal = (installs: number, rating = 4.9, count = 200, district = 'WARANGAL') =>
  ev({ data: { installs, rating, ratingCount: count, district, phones: ['9000000001'] } })
const stateList = (d: Partial<FoundBusiness> = {}) =>
  ev({ sourceKey: 'tgredco', kind: 'state_list', sourceName: 'TGREDCO', matchedBy: 'phone', data: { phones: ['9000000001'], ...d } })
const udyam = (d: Partial<FoundBusiness> = {}) =>
  ev({ sourceKey: 'udyam', kind: 'business_register', sourceName: 'Udyam', matchedBy: 'name', data: d })
const site = (d: Partial<FoundBusiness> = {}) =>
  ev({ sourceKey: 'web:test', kind: 'website', sourceName: 'Own website', matchedBy: 'ai', data: { district: null, ...d } })

const findings = (over: Partial<AnalystFindings> = {}): AnalystFindings => ({
  addressAgreement: 'only_one', addressReason: '', website: null, lookalikes: [], summary: '', openQuestions: [], ...over,
})
const input = (evidence: Evidence[], over: Partial<ScoreInput> = {}): ScoreInput => ({
  evidence, findings: null, askedDistricts: ['WARANGAL', 'HANUMAKONDA'], deactivated: null, contactSharedWith: [], looksLike: [], ...over,
})
const flag = (r: ReturnType<typeof scoreBusiness>, code: string) => r.flags.find((f) => f.code === code)

describe('trust score', () => {
  it('gives full marks only when everything is there', () => {
    const r = scoreBusiness(input(
      [portal(120, 5, 900), stateList(), ev({ sourceKey: 'npdcl', kind: 'older_list', sourceName: 'TGNPDCL', matchedBy: 'phone', data: { phones: ['9000000001'] } }), udyam(), site()],
      { findings: findings({ addressAgreement: 'same', website: { url: 'u', status: 'belongs', reason: '' } }) },
    ))
    expect(r.score).toBe(100)
    expect(r.verdict).toBe('verified')
  })

  it('is the same every time for the same evidence', () => {
    const i = input([portal(60), stateList()])
    expect(scoreBusiness(i)).toEqual(scoreBusiness(i))
  })

  it('the points add up to the score', () => {
    const r = scoreBusiness(input([portal(60), stateList(), udyam()], { findings: findings({ addressAgreement: 'different' }) }))
    expect(r.parts.reduce((a, p) => a + p.points, 0)).toBe(r.score)
  })

  it('says "not enough evidence" for one source, however good it looks', () => {
    const r = scoreBusiness(input([portal(150, 5, 2000)]))
    expect(r.score).toBeGreaterThanOrEqual(60)
    expect(r.verdict).toBe('not_enough_evidence')
    expect(flag(r, 'one_source')).toBeTruthy()
  })

  it('two districts of the same portal are still one source, but the work adds up', () => {
    const e = [portal(43, 5, 500, 'WARANGAL'), portal(56, 5, 500, 'HANUMAKONDA')]
    expect(districtInstalls(e, ['WARANGAL', 'HANUMAKONDA'])).toBe(99)
    expect(scoreBusiness(input(e)).verdict).toBe('not_enough_evidence')
  })

  it('does not count work done in a district nobody asked for', () => {
    expect(districtInstalls([portal(500, 5, 500, 'KARIMNAGAR')], ['WARANGAL'])).toBe(0)
  })

  it('two businesses with nearly the same name and no shared phone go to a person', () => {
    const e = [portal(150, 5, 2000), udyam()]
    const checked = findings({ addressAgreement: 'same' })
    expect(scoreBusiness(input(e, { findings: checked })).verdict).toBe('verified')
    const r = scoreBusiness(input(e, { findings: checked, looksLike: ['Test Solars'] }))
    expect(r.verdict).toBe('needs_review')
    expect(flag(r, 'possible_duplicate')?.text).toContain('one business or two')
  })

  it('two sources that share only the name go to a person', () => {
    const r = scoreBusiness(input([portal(150, 5, 2000), udyam()]))
    expect(r.score).toBeGreaterThanOrEqual(60)
    expect(r.verdict).toBe('needs_review')
    expect(flag(r, 'same_name_only')?.text).toContain('share only the name')
    // A shared phone is enough to know that both mean this business
    expect(scoreBusiness(input([portal(150, 5, 2000), stateList()])).verdict).toBe('verified')
  })

  it('a website counts only when it really belongs to the business', () => {
    const e = [portal(150, 5, 2000), site({ phones: ['9000000001'] })]
    const other = findings({ website: { url: 'u', status: 'other_business', reason: '' } })
    const own = findings({ website: { url: 'u', status: 'belongs', reason: '' } })
    expect(scoreBusiness(input(e, { findings: other })).verdict).toBe('not_enough_evidence')
    expect(scoreBusiness(input(e, { findings: own })).verdict).toBe('verified')
  })

  it('a different address costs points and shows a flag', () => {
    const e = [portal(150, 5, 2000), stateList(), udyam()]
    const same = scoreBusiness(input(e, { findings: findings({ addressAgreement: 'same' }) }))
    const diff = scoreBusiness(input(e, { findings: findings({ addressAgreement: 'different', addressReason: 'Two streets' }) }))
    expect(same.score - diff.score).toBe(14) // 6 not gained, 8 taken away
    expect(flag(diff, 'address_differs')).toMatchObject({ text: 'Two streets', serious: false })
  })

  it('a different address with no shared phone goes to a person', () => {
    const r = scoreBusiness(input([portal(150, 5, 2000), udyam()], { findings: findings({ addressAgreement: 'different' }) }))
    expect(flag(r, 'address_differs')?.serious).toBe(true)
    expect(r.verdict).toBe('needs_review')
  })

  it('a deactivated vendor is capped and goes to a person', () => {
    const r = scoreBusiness(input([portal(150, 5, 2000), stateList(), udyam()], { deactivated: { reason: 'Standard Deactivation', date: '31-03-2026' } }))
    expect(r.score).toBe(20)
    expect(r.verdict).toBe('needs_review')
  })

  it('a contact shared with another business goes to a person', () => {
    const r = scoreBusiness(input([portal(150, 5, 2000), stateList(), udyam()], { contactSharedWith: ['Other Traders'] }))
    expect(r.verdict).toBe('needs_review')
    expect(flag(r, 'contact_used_by_other')?.text).toContain('Other Traders')
  })

  it('a few ratings are not treated as a good rating', () => {
    const few = scoreBusiness(input([portal(20, 5, 7)])).parts.find((p) => p.key === 'rating')!
    expect(few.points).toBe(3)
    expect(few.why).toContain('too few')
  })

  it('never uses the word fraud', () => {
    const r = scoreBusiness(input([portal(1), udyam()], {
      deactivated: { reason: 'Standard Deactivation', date: '31-03-2026' }, contactSharedWith: ['X'], looksLike: ['Y'],
      findings: findings({ addressAgreement: 'different' }),
    }))
    expect(JSON.stringify(r)).not.toMatch(/fraud|fake|scam/i)
  })
})
