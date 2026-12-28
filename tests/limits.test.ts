import { describe, expect, it } from 'vitest'
import { allowedAmounts, checkOffer, maxMembersFor, offerCost } from '../src/core/limits.ts'
import { POLICY } from '../src/shared/policy.ts'
import type { OfferLine } from '../src/shared/types.ts'

const kit: OfferLine = { item: 'joining_kit', qty: 1 } // 350
const train: OfferLine = { item: 'training', qty: 1 } // 200
const refer = (qty: number): OfferLine => ({ item: 'referral_bonus', qty }) // 200 each
const fast: OfferLine = { item: 'faster_payment', qty: 1 } // 100

describe('offer limits', () => {
  it('uses the limits from the assignment', () => {
    expect(POLICY.offer.totalBudget).toBe(50_000)
    expect(POLICY.offer.maxPerEngineer).toBe(1_000)
  })

  it('adds up the cost per engineer, counting every referral bonus they could earn', () => {
    expect(offerCost([kit, train, refer(2)])).toBe(950)
  })

  it('accepts exactly ₹1,000 per engineer and rejects one step more', () => {
    expect(checkOffer([refer(4), { item: 'training', qty: 1 }], 10).ok).toBe(true) // 800 + 200
    const over = checkOffer([refer(4), train, fast], 10) // 1,100
    expect(over.ok).toBe(false)
    expect(over.errors.join()).toContain('₹1,000')
  })

  it('accepts exactly ₹50,000 in total and rejects one place more', () => {
    const offer = [refer(4), train] // 1,000 each
    expect(checkOffer(offer, 50)).toMatchObject({ ok: true, maxSpend: 50_000 })
    expect(checkOffer(offer, 51).ok).toBe(false)
  })

  it('counts money other campaigns have already taken', () => {
    const offer = [kit] // 350
    expect(checkOffer(offer, 40, 36_000).ok).toBe(true) // 14,000 fits exactly
    const over = checkOffer(offer, 41, 36_000)
    expect(over.ok).toBe(false)
    expect(over.errors.join()).toContain('enough for 40')
  })

  it.each([
    ['an empty offer', [], 5],
    ['an item that is not in the list', [{ item: 'cash_gift', qty: 1 } as unknown as OfferLine], 5],
    ['more of an item than allowed', [refer(5)], 5],
    ['a part quantity', [{ item: 'training', qty: 1.5 }] as OfferLine[], 5],
    ['a negative quantity', [{ item: 'training', qty: -1 }] as OfferLine[], 5],
    ['the same item twice', [kit, kit], 5],
    ['zero places', [kit], 0],
    ['places that are not a number', [kit], Number.NaN],
  ])('rejects %s', (_name, lines, members) => {
    expect(checkOffer(lines, members).ok).toBe(false)
  })

  it('a negative quantity cannot be used to hide a cost over the limit', () => {
    const r = checkOffer([refer(4), kit, { item: 'training', qty: -1 }], 5)
    expect(r.ok).toBe(false)
  })

  it('works out how many places the rest of the money can pay for', () => {
    expect(maxMembersFor(950, 50_000)).toBe(52)
    expect(maxMembersFor(350, 349)).toBe(0)
    expect(maxMembersFor(0, 50_000)).toBe(0)
  })

  it('knows which amounts a message may mention', () => {
    expect(allowedAmounts([refer(2), kit]).sort((a, b) => a - b)).toEqual([200, 350, 400])
  })
})
