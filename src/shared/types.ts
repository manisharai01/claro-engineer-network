import type { OfferItemKey } from './policy.ts'

/** Sources write places in capitals. People read "Hanumakonda". */
export const placeName = (s: string) => s.toLowerCase().replace(/(^|[\s(])\w/g, (c) => c.toUpperCase())
export const listOf = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`)

export type SourceKind = 'portal' | 'state_list' | 'older_list' | 'business_register' | 'website' | 'deactivated'

/** One business as read from one source, before matching. */
export interface FoundBusiness {
  name: string
  phones: string[]
  emails: string[]
  address: string | null
  pin: string | null
  district: string | null
  website: string | null
  /** Portal only: finished installations in that district, customer rating, number of ratings. */
  installs?: number | null
  rating?: number | null
  ratingCount?: number | null
  capacityKw?: number | null
  /** The words in the source that support this record. */
  quote: string
}

/** A part of a saved copy as the screen shows it: a table, or lines of text. */
export interface SavedBlock { title?: string; head?: string[]; rows?: string[][]; text?: string }
export interface SavedCopy { id: number; source: string; place: string; url: string; method: 'auto' | 'hand' | 'archive'; by: string | null; at: string; blocks: SavedBlock[] }

/** One piece of evidence: which source said what about a business. */
export interface Evidence {
  id: number
  sourceKey: string
  kind: SourceKind
  sourceName: string
  url: string
  /** 'hand' when a person looked it up, because the site does not allow programs. */
  method: 'auto' | 'hand' | 'archive'
  seenAt: string
  data: FoundBusiness
  /** How this record was tied to the business. */
  matchedBy: 'first' | 'phone' | 'email' | 'name' | 'ai'
}

/** What the analyst AI is allowed to conclude. Facts only, no points. */
export interface AnalystFindings {
  addressAgreement: 'same' | 'different' | 'only_one' | 'unclear'
  addressReason: string
  /** unreadable: the site is built in the browser, our program sees only its title. */
  website: { url: string; status: 'belongs' | 'other_business' | 'unclear' | 'down'; reason: string; unreadable?: true } | null
  lookalikes: { id: number; name: string; same: 'yes' | 'no' | 'unclear'; reason: string }[]
  summary: string
  openQuestions: string[]
}

export interface Flag {
  code:
    | 'address_differs'
    | 'work_by_name'
    | 'contact_used_by_other'
    | 'deactivated'
    | 'deactivated_namesake'
    | 'pin_outside'
    | 'one_source'
    | 'same_name_only'
    | 'no_rating'
    | 'possible_duplicate'
  text: string
  serious: boolean
}

export type Verdict = 'verified' | 'needs_review' | 'not_enough_evidence'

export interface ScorePart {
  key: 'registration' | 'workNearby' | 'rating' | 'identity' | 'presence' | 'penalty'
  label: string
  points: number
  max: number
  why: string
  evidenceIds: number[]
}

export interface ScoreResult {
  score: number
  verdict: Verdict
  parts: ScorePart[]
  flags: Flag[]
  sources: number
}

/** The facts a segment rule may use. Nothing personal is in here on purpose. */
export interface LeadFacts {
  id: number
  name: string
  score: number
  verdict: Verdict
  installs: number
  rating: number
  ratingCount: number
  sources: number
  hasWebsite: boolean
  stateListed: boolean
  localAddress: boolean
  company: boolean
}

export type RuleField = Exclude<keyof LeadFacts, 'id' | 'name'>
export interface RuleTerm {
  field: RuleField
  op: '>=' | '<=' | '>' | '<' | '=='
  value: number | boolean | string
}
export interface SegmentRule {
  all: RuleTerm[]
}

export interface OfferLine {
  item: OfferItemKey
  qty: number
}

export interface Messages {
  first: string
  followup: string
}

export interface CampaignText {
  english: Messages
  regional: Messages
}
