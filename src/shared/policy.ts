/**
 * Every number and rule a manager may want to change lives in this one file.
 * The AI can read these rules. It can never change them: the checks in src/core
 * and the constraints in the database use the same values.
 */

export const POLICY = {
  /** Money. Taken from the assignment. */
  offer: {
    totalBudget: 50_000,
    maxPerEngineer: 1_000,
    /** 'goal': each goal gets its own ₹50,000. 'all': one pot for every goal together. */
    budgetScope: 'goal' as 'goal' | 'all',
  },

  /**
   * What an offer may be made of. Unit costs are my assumptions, Claro must confirm them.
   * The AI picks items and quantities from here, it cannot add an item or change a cost.
   */
  offerItems: {
    joining_kit: {
      label: 'Joining kit',
      what: 'Insulated gloves, a line tester and an ID card',
      unitCost: 350,
      maxQty: 1,
    },
    training: {
      label: 'Training session',
      what: 'Half-day session on current subsidy paperwork and net metering, with a certificate',
      unitCost: 200,
      maxQty: 2,
    },
    referral_bonus: {
      label: 'Referral bonus',
      what: 'Paid once for each engineer they bring who joins and passes the check',
      unitCost: 200,
      maxQty: 4,
      /** Money the engineer gets. The other costs are what Claro pays, so a message must not name them. */
      cash: true,
    },
    faster_payment: {
      label: 'Faster payment',
      what: 'Paid within 3 working days after a job is signed off',
      unitCost: 100,
      maxQty: 1,
    },
  },

  /** What one goal should bring in. */
  scout: {
    targetBusinesses: 50,
    maxAgentTurns: 14,
    /** Kinds of work in the business register that may be opened. "Food service contractors" are contractors too. */
    registerWork: /solar|photovolt/i,
    registerWord: 'solar',
  },

  /** Trust score, 100 points. Computed by code from saved evidence, never by the AI. */
  score: {
    registration: { max: 25, currentPortal: 15, stateList: 10, olderList: 5, businessRegister: 5 },
    /** Finished installations in the district(s) asked for. */
    workNearby: { max: 30, bands: [[100, 30], [50, 23], [10, 16], [1, 8]] as [number, number][] },
    rating: { max: 15, minRatings: 20, manyRatings: 100, good: 4.5, fair: 4.0 },
    identity: { max: 20, contactInTwo: 10, contactInThree: 14, addressAgrees: 6 },
    presence: { max: 10, websiteLive: 5, localPin: 5 },
    penalty: { addressDiffers: 8, contactUsedByOther: 10 },
    /** A vendor on the portal's deactivated list can never score above this. */
    deactivatedCap: 20,
    verifiedFrom: 60,
    minSources: 2,
  },

  analyst: {
    /** Businesses checked in depth, on top of the number asked for. */
    extraChecks: 5,
    minInDepth: 15,
    maxInDepth: 30,
    maxTurnsPerBusiness: 6,
    /** A web search costs a cent, about as much as checking ten businesses. */
    maxWebSearches: 10,
  },

  campaign: {
    minSegments: 2,
    maxSegments: 3,
    minSegmentSize: 3,
    maxAgentTurns: 18,
    message: { maxChars: 700, followupMaxChars: 450 },
  },

  /**
   * Hard stops on AI spending, in US dollars. On Netlify's free plan the AI and the hosting share
   * 300 credits a month, $1 is 180 of them, and at zero every site of the team goes offline.
   * So a lower stop for 30 days applies there, and AI_MONTH_LIMIT can raise it only a little.
   * With your own Anthropic key AI_MONTH_LIMIT is the only stop for 30 days.
   */
  aiBudget: { perRun: 0.75, perDay: 3.0, perMonthOnFreeCredits: 1.0, mostOnFreeCredits: 1.2 },

  /** Sending is locked to people who agreed to test. */
  testers: { maxPerCampaign: 5 },

  points: { joined: 50, profileComplete: 20, trainingDone: 30, referralJoined: 100 },
  levels: [
    { from: 250, name: 'Gold', benefit: 'First call on new jobs in the district' },
    { from: 100, name: 'Silver', benefit: 'Faster payment on every job' },
    { from: 0, name: 'Starter', benefit: 'Joining offer from the campaign' },
  ],

  /** Below this many people, results are a hint and not proof. */
  learning: { minForProof: 30 },

  /** Collected data is deleted this many days after the review. */
  retention: { daysAfterReview: 30, daysIfNoReview: 60 },

  /** Politeness towards the sites we read. */
  /** A site gets 25 seconds to answer, and then a minute to send the file. */
  fetch: { pauseMs: 1500, timeoutMs: 25_000, downloadMs: 60_000, retries: 2, maxBytes: 12_000_000 },
} as const

export type OfferItemKey = keyof typeof POLICY.offerItems

/** Languages the campaign is written in, by state. */
export const LANGUAGE_BY_STATE: Record<string, { code: 'te' | 'hi' | 'mr'; name: string; native: string }> = {
  TELANGANA: { code: 'te', name: 'Telugu', native: 'తెలుగు' },
  'ANDHRA PRADESH': { code: 'te', name: 'Telugu', native: 'తెలుగు' },
  'MADHYA PRADESH': { code: 'hi', name: 'Hindi', native: 'हिन्दी' },
  MAHARASHTRA: { code: 'mr', name: 'Marathi', native: 'मराठी' },
}

/** US dollars per million tokens, first-party prices, checked December 2026. */
export const MODEL_PRICES: Record<string, { in: number; out: number; cacheRead: number; cacheWrite: number }> = {
  'claude-opus-5-6': { in: 4, out: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-sonnet-5-6': { in: 2, out: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-haiku-5-5': { in: 0.1, out: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
}
