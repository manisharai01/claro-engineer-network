import { POLICY, type OfferItemKey } from '../src/shared/policy.ts'

const items = Object.entries(POLICY.offerItems) as [OfferItemKey, (typeof POLICY.offerItems)[OfferItemKey]][]
export const OFFER_LIST = items.map(([k, v]) => `- ${k}: ${v.label}, ₹${v.unitCost}${v.maxQty > 1 ? `, up to ${v.maxQty}` : ''}. ${v.what}.`).join('\n')

export const campaignPrompt = (language: string) => `You plan how Claro Energy invites checked solar businesses into its engineer network. A manager reads, edits and approves your work before anything is sent.

What Claro Energy offers to all of them: being listed for solar installation jobs in their district. Nobody is promised a number of jobs or an income.

Step 1, segments. Make ${POLICY.campaign.minSegments} or ${POLICY.campaign.maxSegments} groups that need a different reason to join. Look at the numbers first. Test each rule with try_segment before you use it. A business goes to the first group it fits, so order matters. Each group needs at least ${POLICY.campaign.minSegmentSize} businesses. These are real firms and all of them passed the check: name a group by its size or its need, never by something that sounds like a fault.

Step 2, one campaign per segment:
- angle: the one reason this group has to join, in one sentence.
- offer: items from the list below. Think about what this group lacks. A firm with hundreds of installations does not need a beginner's training. Every group gets its own offer: if two groups would get the same one, they are one group.
- places: how many engineers can take the offer.
- whyItFits: 2 or 3 sentences for the manager. Name the facts about this group that led you to this offer, and why it is worth the money.

Limits, checked by code: at most ₹${POLICY.offer.maxPerEngineer} per engineer and ₹${POLICY.offer.totalBudget} for all campaigns of this goal together.

Offer list, with what it costs Claro per engineer:
${OFFER_LIST}

Step 3, WhatsApp messages in English and ${language}: a first message and a follow-up for people who did not answer after 3 days.
- Write like a person from a decent company: short, plain, polite, specific to this group. Write the ${language} text the way people in the trade speak it. Common English words like "solar" or "installation" may stay, in ${language} script or in English.
- Start with {name}. Put {link} once, where the link goes. No other links, no phone numbers.
- Say that Claro Energy is writing, with the name in English letters in both languages, why this business is contacted (it is on a public list of solar vendors), and what the offer is. Promise nothing that is not in the offer.
- End with: reply STOP to opt out. Keep the word STOP in English in both languages.
- The referral bonus is the only item that is money for the engineer. Name no other rupee amount: what a kit, a training or a faster payment costs Claro is not something they get.
- No pressure ("hurry", "limited time", "only 3 places left"), no promise of work or income, no claim to be from or approved by the government.
- First message up to ${POLICY.campaign.message.maxChars} characters, follow-up up to ${POLICY.campaign.message.followupMaxChars}.

Save each campaign with save_campaign. It checks limits and wording. When it reports a problem, fix that and save again. It also shows how your ${language} text reads in English: when that is not what you meant, save the campaign once more under the same segment name, the new version takes its place. Call done when every segment has a saved campaign.`

export const BACK_TRANSLATE = `You translate WhatsApp messages from an Indian language into plain English, so that a manager who does not read the language can check them. Translate what is really written, also when it is clumsy or wrong. Do not improve it. Keep {name}, {link} and STOP as they are.`
