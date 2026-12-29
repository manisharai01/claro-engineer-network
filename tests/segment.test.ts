import { describe, expect, it } from 'vitest'
import { applyRule, assignSegments, ruleErrors, ruleInWords } from '../src/core/segment.ts'
import type { LeadFacts, SegmentRule } from '../src/shared/types.ts'

const lead = (id: number, over: Partial<LeadFacts> = {}): LeadFacts => ({
  id, name: `Test ${id}`, score: 70, verdict: 'verified', installs: 0, rating: 0, ratingCount: 0, sources: 2,
  hasWebsite: false, stateListed: false, localAddress: true, company: false, ...over,
})
const leads = [lead(1, { installs: 120 }), lead(2, { installs: 60, localAddress: false }), lead(3, { installs: 12 })]
const rule = (...all: SegmentRule['all']): SegmentRule => ({ all })

describe('segments', () => {
  it('applies the rule the AI wrote', () => {
    expect(applyRule(rule({ field: 'installs', op: '>=', value: 50 }, { field: 'localAddress', op: '==', value: true }), leads).map((l) => l.id)).toEqual([1])
  })
  it('puts nobody in two segments', () => {
    const r = assignSegments([{ rule: rule({ field: 'installs', op: '>=', value: 50 }) }, { rule: rule({ field: 'installs', op: '>=', value: 0 }) }], leads)
    expect(r.map((s) => s.members.map((m) => m.id))).toEqual([[1, 2], [3]])
  })
  it('tells the rule in words a manager uses', () => {
    expect(ruleInWords(rule({ field: 'installs', op: '>=', value: 100 }, { field: 'localAddress', op: '==', value: true }))).toBe('at least 100 installations here, and with a local address')
    expect(ruleInWords(rule({ field: 'installs', op: '<', value: 100 }, { field: 'company', op: '==', value: false }))).toBe('fewer than 100 installations here, and no Pvt Ltd or LLP in the name')
    expect(ruleInWords(rule({ field: 'rating', op: '<', value: 4.5 }))).toBe('rating of less than 4.5')
  })
  it('rejects fields it does not know, wrong values and empty rules', () => {
    expect(ruleErrors(rule({ field: 'caste' as never, op: '==', value: 'x' })).join()).toContain('cannot be used')
    expect(ruleErrors(rule({ field: 'installs', op: '>=', value: 'many' })).join()).toContain('needs a number')
    expect(ruleErrors(rule({ field: 'company', op: '>=', value: true })).join()).toContain('==')
    expect(ruleErrors(rule())).toHaveLength(1)
  })
})
