import { POLICY, type OfferItemKey } from '../shared/policy.ts'
import type { OfferLine } from '../shared/types.ts'

/**
 * Offer limits. The AI proposes, this file decides.
 * It runs when the AI saves a draft, when a person edits one, when someone approves,
 * and again inside the join transaction. The database has the same limits as a last guard.
 */

export interface OfferCheck {
  ok: boolean
  costPerEngineer: number
  maxSpend: number
  errors: string[]
}

export const rupees = (n: number) => '₹' + n.toLocaleString('en-IN')

export function offerCost(lines: OfferLine[]): number {
  return lines.reduce((sum, l) => sum + (POLICY.offerItems[l.item]?.unitCost ?? 0) * l.qty, 0)
}

/** How many engineers the money that is left can pay for. */
export function maxMembersFor(costPerEngineer: number, budgetLeft: number): number {
  if (costPerEngineer <= 0) return 0
  return Math.max(0, Math.floor(budgetLeft / costPerEngineer))
}

export function checkOffer(lines: OfferLine[], members: number, committed = 0): OfferCheck {
  const errors: string[] = []
  const seen = new Set<string>()

  if (lines.length === 0) errors.push('The offer is empty. Pick at least one item.')

  for (const l of lines) {
    const item = POLICY.offerItems[l.item as OfferItemKey]
    if (!item) {
      errors.push(`"${l.item}" is not in the offer list.`)
      continue
    }
    if (seen.has(l.item)) errors.push(`${item.label} is listed twice.`)
    seen.add(l.item)
    if (!Number.isInteger(l.qty) || l.qty < 1 || l.qty > item.maxQty) {
      errors.push(`${item.label}: quantity must be a whole number from 1 to ${item.maxQty}.`)
    }
  }

  const costPerEngineer = offerCost(lines)
  const { maxPerEngineer, totalBudget } = POLICY.offer
  if (costPerEngineer > maxPerEngineer) {
    errors.push(`The offer costs ${rupees(costPerEngineer)} per engineer. The limit is ${rupees(maxPerEngineer)}.`)
  }

  if (!Number.isInteger(members) || members < 1) {
    errors.push('The number of places must be a whole number, 1 or more.')
  }
  const maxSpend = costPerEngineer * (Number.isFinite(members) ? Math.max(0, members) : 0)
  const left = totalBudget - committed
  if (maxSpend > left) {
    errors.push(
      `${members} places at ${rupees(costPerEngineer)} is ${rupees(maxSpend)}. Only ${rupees(Math.max(0, left))} of ${rupees(totalBudget)} is left, enough for ${maxMembersFor(costPerEngineer, left)}.`,
    )
  }

  return { ok: errors.length === 0, costPerEngineer, maxSpend, errors }
}

/** Every rupee amount a message may mention for this offer: only money the engineer really gets. */
export function allowedAmounts(lines: OfferLine[]): number[] {
  const amounts = new Set<number>()
  for (const l of lines) {
    const item = POLICY.offerItems[l.item]
    if (!item || !('cash' in item)) continue
    amounts.add(item.unitCost)
    amounts.add(item.unitCost * l.qty)
  }
  return [...amounts]
}

/** Every amount an offer from the list can have. Nobody can ask for a bonus of ₹500 when one bonus is ₹200. */
export const possibleAmounts = (): number[] => [
  POLICY.offer.maxPerEngineer,
  ...Object.values(POLICY.offerItems).flatMap((i) => Array.from({ length: i.maxQty }, (_, n) => i.unitCost * (n + 1))),
]

export function describeOffer(lines: OfferLine[]): string {
  return lines
    .map((l) => {
      const item = POLICY.offerItems[l.item]
      if (!item) return l.item
      if (l.item === 'referral_bonus') return `${item.label}: ${rupees(item.unitCost)} each, up to ${l.qty}`
      return l.qty > 1 ? `${item.label} × ${l.qty}` : item.label
    })
    .join(' + ')
}
