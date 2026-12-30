import type { AnalystFindings, CampaignText, Messages, OfferLine, ScoreResult, Verdict } from '../shared/types.ts'

export interface Person { id: number; login: string; name: string; role: 'admin' | 'reviewer'; added_by: string; created_at: string; last_login: string | null }
export interface Me { id: number; login: string; name: string; role: 'admin' | 'reviewer'; ai: 'ready' | 'local' | 'missing'; models: { smart: string; fast: string } }
export type Status = 'queued' | 'running' | 'ready' | 'failed' | 'refused'
export type Stage = 'plan' | 'scout' | 'analyse' | 'campaign' | 'done'

export interface RunLine { id: number; goal: string; status: Status; stage: Stage; created_by: string; created_at: string; districts: string[] | null; cost: number; picked: number; drafts: number; approved: number; checked: number }
export interface SourceInfo { key: string; name: string; access: 'auto' | 'hand' }

export interface PlanInfo { state: string; districts: string[]; count: number; searchWords: string[]; sources: { key: string; name: string; access: 'auto' | 'hand'; why: string }[]; reliableMeans: string; assumptions: string[]; language: string }
export interface StepInfo { id: number; agent: string; action: string; status: 'ok' | 'warn' | 'error'; summary: string; detail: unknown; url: string | null; model: string | null; tokens_in: number; tokens_out: number; cost: number; ms: number; created_at: string }
export interface RunInfo {
  run: { id: number; goal: string; status: Status; stage: Stage; plan: PlanInfo | null; options: { pretendDown?: string[] }; error: string | null; created_by: string; created_at: string; finished_at: string | null; stuck: boolean }
  steps: StepInfo[]
  byAgent: { agent: string; calls: number; tokens_in: number; tokens_out: number; cost: number }[]
  counts: { found: number; in_depth: number; verified: number; picked: number; needs_review: number; not_enough: number; drafts: number }
}

export interface EvidenceInfo { id: number; source: string; kind: string; url: string; method: 'auto' | 'hand' | 'archive'; matchedBy: string; seenAt: string; name: string; quote: string; snapshotId: number | null }
export interface Lead {
  id: number; name: string; address: string | null; pin: string | null; district: string | null; phones: string[]; emails: string[]; website: string | null
  in_depth: boolean; chosen: boolean; findings: AnalystFindings | null; score: number; verdict: Verdict; result: ScoreResult
  review: 'accepted' | 'rejected' | null; review_note: string | null; reviewed_by: string | null; evidence: EvidenceInfo[]; mistakes: Mistake[]
}
/** What the hand check found wrong, or could not decide, in the words of the AI about a firm */
export interface Mistake { id: number; kind: string; subject: string; url: string | null; verdict: 'wrong' | 'unclear'; note: string | null }

export interface Tester { id: number; label: string; link: string; sent_at: string | null; opened_at: string | null; joined_at: string | null; declined_at: string | null; decline_reason: string | null }
export interface MemberInfo { id: number; name: string; phone: string; district: string; kind: string; years: number | null; reserved: number; code: string; points: number; trained: boolean }
export interface Results { sent: number; opened: number; joined: number; saidNo: number; noReaction: number; reasons: Record<string, number> }
export interface Insight { id: number; results: Results; suggestions: { change: string; what: string; because: string }[]; used_in: number | null; created_at: string }
export interface Campaign {
  id: number; segment_id: number; parent_id: number | null; status: 'draft' | 'approved' | 'rejected'; angle: string; why_it_fits: string; offer: OfferLine[]; places: number; joined: number
  cost_per_engineer: number; max_spend: number; language: string; texts: CampaignText; back_translation: Messages | null; decided_by: string | null; decided_at: string | null; reject_reason: string | null
  log: { who: string; action: string; detail: unknown; at: string }[]; testers: Tester[]; members: MemberInfo[]; insights: Insight[]; results: Results; isProof: boolean; problems: string[]
}
export interface CampaignPage {
  segments: { id: number; name: string; reason: string; rule: string; businesses: { id: number; name: string; installs: number; score: number }[] }[]
  campaigns: Campaign[]
  money: { total: number; perEngineer: number; planned: number; committed: number; reserved: number } | null
  language?: string
  lang?: 'te' | 'hi' | 'mr'
}

export interface Check { id: number; kind: string; subject: string; claim: string; quote: string | null; url: string | null; verdict: 'right' | 'wrong' | 'unclear' | null; note: string | null; checked_by: string | null }
export interface LookupPage {
  sources: { key: string; name: string; url: string; steps: string[]; perDistrict: boolean; kind: 'pdf' | 'page' | 'text'; states: string[] | 'all' }[]
  states: string[]; districts: Record<string, string[]>
  saved: { id: number; source_key: string; label: string; added_by: string; fetched_at: string; size: number }[]
}
export interface DataPage { reviewDate: string | null; deleteOn: string | null; lastDeleted: string | null; counts: Record<string, number> }
