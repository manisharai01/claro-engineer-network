import { z } from 'zod'
import { ANALYST } from '../../../prompts/analyst.ts'
import { lintFair } from '../../core/lint.ts'
import { similarity, websiteFromEmail } from '../../core/match.ts'
import { withNeighbours } from '../../shared/districts.ts'
import { POLICY } from '../../shared/policy.ts'
import { listOf, placeName, type AnalystFindings, type Evidence } from '../../shared/types.ts'
import { json } from '../db.ts'
import { inParallel, runAgent, tool, type Ctx } from '../llm.ts'
import { logStep } from '../log.ts'
import { businessesInArea, chooseLeads, deactivatedInfo, evidenceOf, mergeBusinesses, ofThisGoal, rescore, saveEvidence } from '../store.ts'
import { hostOf, NotAllowed, SourceDown, type NetOptions } from '../tools/fetch.ts'
import { searchesLeft, searchIsOff, searchWeb } from '../tools/search.ts'
import type { Plan } from './planner.ts'
import { readWebsite, type SiteReport } from './reader.ts'

const last4 = (p: string) => '…' + p.slice(-4)

/** What the AI gets to see about a business. Phones are shortened: it has to compare them, not know them. */
function entryLine(e: Evidence): string {
  const d = e.data
  const facts = [
    `name "${d.name}"`,
    d.address && `address "${d.address}"`,
    d.district && (e.kind === 'portal' ? `works in ${d.district}` : `district ${d.district}`),
    d.installs != null && `${d.installs} installations there`,
    d.rating != null && `rating ${d.rating} from ${d.ratingCount ?? 0} ratings`,
    d.phones.length && `phone ${d.phones.map(last4).join(', ')}`,
    d.emails.length && `email ${d.emails.map((m) => m.replace(/^(.{2}).*@/, '$1…@')).join(', ')}`,
  ].filter(Boolean)
  return `#${e.id} ${e.sourceName}${e.method === 'hand' ? ' (looked up by hand)' : ''}: ${facts.join('; ')}`
}

/** Says which entries can be compared at all. Code knows that, so the AI does not have to find out. */
function addressLine(evidence: Evidence[]): string {
  const list = evidence.filter((e) => e.data.address)
  const numbers = listOf(list.map((e) => `#${e.id}`))
  return new Set(list.map((e) => e.sourceKey)).size > 1
    ? `Addresses to compare: ${numbers}. "Works in" is not an address.`
    : `${numbers || 'No entry'} gives an address${numbers ? ', no other source does' : ''}, so addressAgreement is "only_one" unless a website shows one. "Works in" is not an address.`
}

const Finish = z.object({
  addressAgreement: z.enum(['same', 'different', 'only_one', 'unclear']),
  addressReason: z.string().describe('One short sentence that names the two addresses'),
  website: z.object({ url: z.string(), status: z.enum(['belongs', 'other_business', 'unclear', 'down']), reason: z.string() }).nullable(),
  lookalikes: z.array(z.object({ id: z.number().int(), same: z.enum(['yes', 'no', 'unclear']), reason: z.string() })),
  summary: z.string(),
  openQuestions: z.array(z.string()).describe('0 to 2 things a person can settle with one call or one look'),
})

/** The host of an address the AI wrote. "n/a" or an email address gives null. */
/** "The website shows no phone", "does not list an address": nobody may say that about a site our program cannot read. */
const SAYS_MISSING = /\b(?:(?:shows?|lists?|has|gives?|with) (?:no|neither)|(?:does|do)(?: not|n't) (?:show|list|give|have|mention)|without|lacks|missing)\b.*\b(?:phone|email|address|contact)|\bno (?:phone|email|address|contact)/i

function siteOf(address: string): string | null {
  const text = address.trim()
  if (/[\s@]/.test(text)) return null
  const host = hostOf(/^https?:\/\//i.test(text) ? text : `https://${text}`)
  return /^([a-z0-9-]+\.)+[a-z]{2,}$/i.test(host) ? host.toLowerCase() : null
}

const numbersIn = (s: string) => (s.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((n) => n.replaceAll(',', '').replace(/\.0+$/, ''))

export async function analyseOne(ctx: Ctx, plan: Plan, businessId: number, net: NetOptions = {}): Promise<void> {
  const runId = ctx.runId!
  const b = await ctx.db.one<{ id: number; name: string; phones: string[]; emails: string[]; website: string | null; looks_like: number[] }>(
    'SELECT id, name, phones, emails, website, looks_like FROM businesses WHERE id = $1', [businessId])
  if (!b) return // was joined into another record in the meantime
  // A website from an earlier goal is opened and judged again
  const evidence = ofThisGoal(await evidenceOf(ctx.db, b.id), null)
  const off = await deactivatedInfo(ctx.db, plan.state, b)
  const installs = evidence.filter((e) => e.kind === 'portal' && plan.districts.includes(e.data.district ?? '')).map((e) => e.data.installs ?? 0)
  const others: { id: number; name: string; lines: string[] }[] = []
  for (const id of b.looks_like.slice(0, 4)) {
    const o = await ctx.db.one<{ name: string }>('SELECT name FROM businesses WHERE id = $1', [id])
    if (o) others.push({ id, name: o.name, lines: ofThisGoal(await evidenceOf(ctx.db, id), null).map(entryLine) })
  }
  // The AI may open what the entries or a search named, never an address it made up: one wrong letter would make a good business look closed
  const fromEntries = [...new Set([b.website && siteOf(b.website), ...b.emails.map(websiteFromEmail)].filter((x): x is string => !!x))]
  const canOpen = new Set(fromEntries.map((h) => h.toLowerCase()))
  const mixed = withNeighbours(plan.districts).filter((d) => evidence.some((e) => e.data.district === d))

  const file = [
    `Business: ${b.name}`,
    `Goal area: ${listOf(plan.districts)}, ${plan.state}`,
    'Entries:',
    ...evidence.map(entryLine),
    addressLine(evidence),
    installs.length > 1 ? `Installations in the area together: ${installs.reduce((x, y) => x + y, 0)}` : '',
    off.hit ? `It is on the portal's list of deactivated vendors: ${off.hit.reason}, ${off.hit.date}.` : off.checked ? `It is not on the portal's list of deactivated vendors.${off.namesake ? ' Another vendor with the same name but a different phone and email is.' : ''}` : '',
    mixed.length > 1 ? `${listOf(mixed.map(placeName))} belong together and addresses mix them. That alone is not a mismatch.` : '',
    fromEntries.length ? `Possible website, from its email address: ${fromEntries.join(', ')}` : `No website is known${searchIsOff(ctx) ? ' and there is no web search, so answer null for the website' : ''}.`,
    ...others.map((o) => `Nearly the same name: record ${o.id} "${o.name}"\n  ${o.lines.map((l) => l.replace(/^#\d+ /, '')).join('\n  ')}`),
    others.length ? '' : 'No other record has nearly the same name, so lookalikes is empty.',
  ].filter(Boolean).join('\n')

  const sites = new Map<string, SiteReport>()
  const failed = new Set<string>()
  const allowedNumbers = new Set(numbersIn(file))
  /** What the AI gets to see of a website: never the page itself, only how it compares with the entries. */
  const compared = (s: SiteReport) => {
    const r = s.record
    const same = (theirs: string[], ours: string[]) => (s.titleOnly ? 'not visible to the program' : !theirs.length ? 'the site shows none' : theirs.some((x) => ours.includes(x)) ? 'yes' : 'no')
    const out = {
      company_name_on_site: r.name, name_similarity: Number(similarity(r.name, b.name).toFixed(2)),
      same_phone: same(r.phones, b.phones), same_email: same(r.emails, b.emails),
      an_email_in_the_file_uses_this_site: b.emails.some((e) => websiteFromEmail(e) === hostOf(s.url)),
      address_on_site: s.titleOnly ? 'not visible to the program' : r.address, district: r.district, does_solar_work: s.doesSolar, services: s.services,
    }
    numbersIn(JSON.stringify(out)).forEach((n) => allowedNumbers.add(n))
    return out
  }

  const tools = [
    ...(!canOpen.size && searchIsOff(ctx) ? [] : [tool({
      name: 'open_website',
      description: 'Opens a company website and returns who it says it is, compared with what we know about this business.',
      input: z.object({ url: z.string().describe('An address from the file or from a search result') }),
      run: async ({ url }) => {
        const host = siteOf(url)
        if (!host || !canOpen.has(host)) throw new Error(`"${url}" is not in the file or in a search result. ${canOpen.size ? `You can open: ${[...canOpen].join(', ')}.` : 'No website is known yet.'}`)
        if (sites.has(host)) return compared(sites.get(host)!)
        const given = /^https?:\/\//i.test(url) ? url : `https://${url}`
        const twin = given.includes('//www.') ? given.replace('//www.', '//') : given.replace('//', '//www.')
        try {
          const s = await readWebsite(ctx, given, plan.state, net).catch((e) => {
            // Some small sites exist only with www in front, others only without
            if (e instanceof SourceDown && /does not exist|answered 404/.test(e.message)) return readWebsite(ctx, twin, plan.state, net)
            throw e
          })
          sites.set(host, s)
          return compared(s)
        } catch (e) {
          if (e instanceof SourceDown || e instanceof NotAllowed) {
            failed.add(host)
            return { could_not_open: e.message }
          }
          throw e
        }
      },
    })]),
    ...(searchIsOff(ctx) ? [] : [tool({
      name: 'search_web',
      description: 'Searches the web, for example for the company website. Returns page titles and addresses. Use it when no website is known.',
      input: z.object({ query: z.string() }),
      run: async ({ query }) => {
        if (!(await searchesLeft(ctx))) return { results: [], note: 'This search was NOT done, because no web searches are left for this goal. Finish with what you have, and do not write that a search found nothing.' }
        const results = await searchWeb(ctx, query)
        results.forEach((r) => canOpen.add(hostOf(r.url).toLowerCase()))
        return { results }
      },
    })]),
    tool({
      name: 'finish',
      description: 'Saves your findings and ends the check.',
      input: Finish,
      run: async (f) => {
        const wrong: string[] = []
        const withAddress = new Set(evidence.filter((e) => e.data.address).map((e) => e.sourceKey))
        // What is not an address says nothing about a website, and an entry is not a lookalike. Dropping it here saves a round.
        const host = f.website && siteOf(f.website.url)
        const lookalikes = f.lookalikes.flatMap((l) => { const o = others.find((x) => x.id === l.id); return o ? [{ ...l, name: o.name }] : [] })
        const site = host ? sites.get(host) : undefined
        const website: AnalystFindings['website'] = host && f.website ? { ...f.website, url: site?.url ?? `https://${host}` } : null
        // What our program cannot see is not missing. So code writes the reason here, not the AI.
        if (website && site?.titleOnly && website.status !== 'other_business') Object.assign(website, { unreadable: true, reason: `Our program sees only the title of this site, "${site.titleOnly}". The rest is built in the browser. Please open it and compare the phone and the address.` })
        const contactOn = (s: SiteReport) => s.record.phones.some((p) => b.phones.includes(p)) || s.record.emails.some((e) => b.emails.includes(e))
        const byMail = (h: string) => b.emails.some((e) => websiteFromEmail(e) === h)
        const alikeTo = (s: SiteReport) => similarity(s.record.name, b.name) >= 0.6
        if (site?.record.address) withAddress.add('website')
        if (withAddress.size < 2 && f.addressAgreement !== 'only_one') wrong.push(`Only ${withAddress.size} source gives an address, so addressAgreement must be "only_one".`)
        if (withAddress.size >= 2 && f.addressAgreement === 'only_one') {
          const seen = [...evidence.map((e) => ({ from: e.sourceName, address: e.data.address })), { from: 'website', address: site?.record.address }].filter((x) => x.address)
          wrong.push(`${withAddress.size} sources give an address, so "only_one" does not fit. Compare ${seen.map((x) => `${x.from}: "${x.address}"`).join(' with ')} and answer "same", "different" or "unclear".`)
        }
        if (host && !site && !failed.has(host)) wrong.push(`You judged ${host} without opening it.`)
        const unseen = fromEntries.map((h) => h.toLowerCase()).filter((h) => !sites.has(h) && !failed.has(h))
        if (unseen.length && website?.status !== 'belongs') wrong.push(`Open ${unseen.join(' and ')} first.`)
        const left = website ? undefined : [...sites].find(([h, s]) => contactOn(s) || byMail(h) || (s.titleOnly && alikeTo(s)))?.[0]
        if (left) wrong.push(`You opened ${left}, and it has to do with this business. So null does not fit, say in "website" whose site it is.`)
        if (website && site) {
          const contact = contactOn(site)
          const mail = byMail(host!)
          const linked = contact || mail
          const alike = alikeTo(site)
          if (website.status === 'belongs' && !linked && !alike) wrong.push('The website shows another name and no shared phone or email, so "belongs" is not supported.')
          if (website.status === 'belongs' && site.titleOnly && !linked) wrong.push('Our program sees only the title of this site, so "belongs" is not supported. Answer "unclear", a person has to open it.')
          if (website.status === 'unclear' && ((linked && alike) || (contact && mail))) wrong.push(`${alike ? 'The name fits, and a phone, an email or the address of their email leads to this site.' : 'The address of their email leads to this site, and it shows the same phone or email.'} So it is theirs: "belongs". Firms move, get new numbers or use a brand name, put such a difference in openQuestions.`)
          if (website.status === 'other_business' && contact) wrong.push('The website shows the same phone or email as the entries, so "other_business" does not fit. A firm can move or use a brand name. Answer "belongs", or "unclear" when you doubt it, and put the difference in openQuestions.')
        }
        if (website && failed.has(host!) && !site && website.status !== 'down') wrong.push(`${host} could not be opened, so its status is "down".`)
        for (const o of others) if (!lookalikes.some((l) => l.id === o.id)) wrong.push(`Say something about record ${o.id} "${o.name}" in lookalikes.`)
        const invented = numbersIn(f.summary).filter((n) => !allowedNumbers.has(n))
        if (invented.length) {
          // "Over 230" for 232 is the usual reason, so the right number is named
          const near = invented.flatMap((n) => [...allowedNumbers].filter((x) => Math.abs(Number(x) - Number(n)) <= Number(n) * 0.1).slice(0, 1))
          wrong.push(`The summary has numbers that are not in the file: ${invented.join(', ')}. ${near.length ? `Do not round, the file says ${near.join(', ')}.` : 'Leave them out.'}`)
        }
        if (site?.titleOnly && [f.summary, ...f.openQuestions].flatMap((t) => t.split(/(?<=[.!?])\s+/)).some((s) => /\b(?:web)?site\b/i.test(s) && SAYS_MISSING.test(s))) wrong.push('Our program cannot see into this site, so do not write that it shows no phone, email or address. Write that a person has to open it.')
        wrong.push(...lintFair(`${f.summary}\n${f.addressReason}`))
        if (wrong.length) throw new Error(wrong.join(' '))

        const findings: AnalystFindings = { ...f, website, lookalikes }
        if (site && website) {
          await saveEvidence(ctx.db, b.id, { sourceKey: `web:${hostOf(site.url)}`, sourceName: 'Own website', kind: 'website', url: site.url, method: site.method, snapshotId: site.snapshotId }, site.record, 'ai')
          if (website.status === 'belongs') await ctx.db.rows('UPDATE businesses SET website = $2 WHERE id = $1', [b.id, site.record.website])
        }
        for (const l of findings.lookalikes.filter((x) => x.same === 'yes')) {
          if (await mergeBusinesses(ctx, b.id, l.id)) {
            await logStep(ctx.db, runId, { agent: 'analyst', action: 'joins two records', summary: `"${l.name}" and "${b.name}" are one business: ${l.reason}` })
          }
        }
        await ctx.db.rows(
          `INSERT INTO leads (run_id, business_id, in_depth, findings) VALUES ($1, $2, true, $3::jsonb)
           ON CONFLICT (run_id, business_id) DO UPDATE SET in_depth = true, findings = EXCLUDED.findings`, [runId, b.id, json(findings)])
        return 'saved'
      },
    }),
  ]

  const ok = await runAgent(ctx, {
    agent: 'analyst', action: 'decides', tier: 'fast', effort: 'medium', maxTokens: 6000, maxTurns: POLICY.analyst.maxTurnsPerBusiness, doneTool: 'finish',
    system: ANALYST, user: file, tools,
  })
  const r = await rescore(ctx.db, runId, plan, b.id)
  await logStep(ctx.db, runId, {
    agent: 'analyst', action: 'scores', status: ok ? 'ok' : 'warn',
    summary: `${b.name}: ${r!.score}/100, ${r!.verdict.replaceAll('_', ' ')}, ${r!.sources} source${r!.sources === 1 ? '' : 's'}${ok ? '' : '. The AI did not finish its check, only the saved facts count'}`,
    detail: { businessId: b.id, parts: r!.parts.map((p) => `${p.label} ${p.points}/${p.max}: ${p.why}`), flags: r!.flags.map((f) => f.text) },
  })
}

/** Scores everyone from saved facts first, then checks the most promising ones in depth. */
export async function analyse(ctx: Ctx, plan: Plan, net: NetOptions = {}) {
  const runId = ctx.runId!
  const all = await businessesInArea(ctx.db, plan.state, plan.districts)
  for (const b of all) await rescore(ctx.db, runId, plan, b.id)

  const A = POLICY.analyst
  const want = Math.min(A.maxInDepth, Math.max(A.minInDepth, plan.count + A.extraChecks))
  const todo = await ctx.db.rows<{ business_id: number }>(
    `SELECT business_id FROM leads WHERE run_id = $1 AND NOT in_depth ORDER BY (verdict = 'verified') DESC, score DESC, business_id LIMIT $2`,
    [runId, Math.max(0, want - (await ctx.db.one<{ n: number }>('SELECT count(*)::int AS n FROM leads WHERE run_id = $1 AND in_depth', [runId]))!.n)])
  await logStep(ctx.db, runId, { agent: 'analyst', action: 'starts', summary: `${all.length} businesses scored from saved facts. Checking the best ${todo.length} in depth.` })

  await inParallel(todo.map((t) => t.business_id), ctx.ai.parallel, async (id) => {
    try {
      await analyseOne(ctx, plan, id, net)
    } catch (e) {
      if ((e as Error).name === 'BudgetError') throw e
      await logStep(ctx.db, runId, { agent: 'analyst', action: 'scores', status: 'error', summary: `Business ${id} could not be checked in depth: ${(e as Error).message.slice(0, 300)}` })
    }
  })
  // A record that was joined into another one changes both, so everyone is scored once more
  await ctx.db.rows('DELETE FROM leads WHERE run_id = $1 AND NOT EXISTS (SELECT 1 FROM businesses b WHERE b.id = business_id)', [runId])
  for (const b of await businessesInArea(ctx.db, plan.state, plan.districts)) await rescore(ctx.db, runId, plan, b.id)

  const chosen = await chooseLeads(ctx.db, runId, plan.count)
  const counts = await ctx.db.rows<{ verdict: string; n: number }>('SELECT verdict, count(*)::int AS n FROM leads WHERE run_id = $1 GROUP BY verdict', [runId])
  const n = (v: string) => counts.find((c) => c.verdict === v)?.n ?? 0
  await logStep(ctx.db, runId, {
    agent: 'analyst', action: 'finishes', status: chosen < plan.count ? 'warn' : 'ok',
    summary: `${chosen} of ${plan.count} wanted businesses are verified and picked. In total: ${n('verified')} verified, ${n('needs_review')} need a person, ${n('not_enough_evidence')} without enough evidence.`,
  })
  return chosen
}

