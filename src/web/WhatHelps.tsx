import { POLICY } from '../shared/policy.ts'
import { Link, Notice } from './ui.tsx'

const NEEDED = POLICY.campaign.minSegmentSize

/** Shown when a goal found too few businesses it can trust. Says what a person can do about it. The leads page also gives the number that waits for a decision. */
export function WhatHelps({ id, picked, undecided }: { id: number; picked: number; undecided?: number }) {
  if (picked >= NEEDED) return null
  return (
    <Notice tone="warn">
      <p>{picked ? `Only ${picked} business${picked === 1 ? ' is' : 'es are'} picked` : 'No business is picked'}. A campaign needs at least {NEEDED}. What helps:</p>
      <ul>
        {undecided === undefined ? <li>Open <Link to={`/goals/${id}/leads`}>the leads</Link> that need review and accept the ones you trust.</li>
          : undecided > 0 && <li>Choose “Needs review” below and accept the ones you trust.</li>}
        <li>Save the vendor list of the national solar portal for this district on <Link to="/lookups">the Lookups page</Link> and start the goal again. It shows who has finished installations there.</li>
      </ul>
    </Notice>
  )
}
