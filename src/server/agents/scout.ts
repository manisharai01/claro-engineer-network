import { z } from 'zod'
import { SCOUT } from '../../../prompts/scout.ts'
import { POLICY } from '../../shared/policy.ts'
import { listOf, placeName } from '../../shared/types.ts'
import { runAgent, tool, type Ctx } from '../llm.ts'
import { logStep } from '../log.ts'
import { sourceByKey, type Source } from '../sources.ts'
import { businessesInArea, saveRecords, type SaveReport } from '../store.ts'
import { assertRobots, keep, NO_ANSWER, politeFetch, readPage, type NetOptions } from '../tools/fetch.ts'
import { parsePortalList } from '../../core/portal.ts'
import { parseRegisterPage, searchRegister, type RegisterCode } from '../tools/udyam.ts'
import type { Plan } from './planner.ts'
import { readList } from './reader.ts'

export const lookupLabel = (state: string, district: string) => `${state}|${district}`

/** Finds businesses. The model decides the order and what is worth opening, code reads and saves. */
export async function scout(ctx: Ctx, plan: Plan, net: NetOptions = {}): Promise<{ inArea: number; note: string }> {
  const codes = new Map<string, RegisterCode & { district: string }>()
  // Lists cover the whole state. The portal and the register are looked up district by district.
  const jobName = (s: Source, d: string) => (s.type === 'pdf' || s.type === 'deactivated' ? s.key : `${s.key} for ${d}`)
  const jobs = plan.sources.flatMap((p) => plan.districts.map((d) => ({ source: sourceByKey(p.key)!, district: d })))
    .map((j) => ({ ...j, name: jobName(j.source, j.district) })).filter((j, i, all) => all.findIndex((x) => x.name === j.name) === i)
  const used = new Set<string>()
  // A silent site costs about 20 seconds for every try. A list gets one, the register is slow at times and gets two.
  const silent = new Map<string, number>()
  const givenUp = (s: Source) => (silent.get(s.key) ?? 0) >= (s.type === 'register' ? 2 : 1)
  const ask = async <T>(s: Source, job: () => Promise<T>): Promise<T> => {
    if (givenUp(s)) throw new Error(`${s.name} does not answer. Do not try it again in this goal, go on without it.`)
    try {
      return await job()
    } catch (e) {
      if ((e as Error).message.endsWith(NO_ANSWER)) {
        silent.set(s.key, (silent.get(s.key) ?? 0) + 1)
        if (givenUp(s)) await logStep(ctx.db, ctx.runId, { agent: 'scout', action: 'needs a person', status: 'warn', url: s.url, summary: `${s.name} does not answer our server. The goal goes on without it.${s.type === 'pdf' ? ' A person can add the PDF on the Lookups page and start the goal again.' : ''}` })
      }
      throw e
    }
  }
  const skipped = () => jobs.filter((j) => !used.has(j.name) && !givenUp(j.source))
  let note = ''
  let saidDone = false

  const progress = async (r: SaveReport, extra: Record<string, unknown> = {}) => {
    const total = (await businessesInArea(ctx.db, plan.state, plan.districts)).length
    return { records_read: r.read, new_businesses: r.added, already_known: r.merged, ...extra, businesses_in_area_now: total, target: POLICY.scout.targetBusinesses }
  }
  const planned = (key: string, access: Source['access']) => {
    const s = sourceByKey(key)
    if (!s || !plan.sources.some((p) => p.key === key)) throw new Error(`"${key}" is not in the plan.`)
    if (s.access !== access) throw new Error(access === 'auto' ? `${s.name} can only be looked up by a person. Use use_hand_lookup.` : `${s.name} is read by program, not by hand.`)
    return s
  }
  const district = (d: string) => {
    const hit = plan.districts.find((x) => x === d.toUpperCase().trim())
    if (!hit) throw new Error(`The plan covers only ${plan.districts.join(', ')}.`)
    return hit
  }

  const tools = [
    tool({
      name: 'read_list',
      description: 'Reads a published vendor list (PDF) from the plan and saves every business in it. Use the source key.',
      input: z.object({ source: z.string() }),
      run: async ({ source }) => {
        const s = planned(source, 'auto')
        if (s.type !== 'pdf') throw new Error('This source is a search page. Use search_register.')
        const page = await ask(s, () => readPage(ctx, s.key, s.url, net))
        const records = await readList(ctx, s, page, plan.state, net)
        used.add(jobName(s, ''))
        const r = await saveRecords(ctx, { sourceKey: s.key, sourceName: s.name, kind: s.kind, url: page.url, method: page.method, snapshotId: page.snapshotId, state: plan.state, records })
        const here = records.filter((x) => x.district && plan.districts.includes(x.district)).length
        await logStep(ctx.db, ctx.runId, { agent: 'scout', action: 'saves', url: page.url, summary: `${s.name}: ${r.added} new, ${r.merged} already known, ${here} based in the area` })
        return progress(r, { based_in_area: here })
      },
    }),
    tool({
      name: 'use_hand_lookup',
      description: 'Uses what a person copied from a site that does not let programs in. Give the source key and one district.',
      input: z.object({ source: z.string(), district: z.string() }),
      run: async (i) => {
        const s = planned(i.source, 'hand')
        const d = district(i.district)
        used.add(jobName(s, d))
        const label = s.type === 'deactivated' ? `${plan.state}|%` : lookupLabel(plan.state, d)
        const snap = await ctx.db.one<{ id: number; content: string; fetched_at: Date; added_by: string }>(
          'SELECT id, content, fetched_at, added_by FROM snapshots WHERE source_key = $1 AND label LIKE $2 ORDER BY fetched_at DESC, id DESC LIMIT 1', [s.key, label])
        if (!snap) {
          await logStep(ctx.db, ctx.runId, { agent: 'scout', action: 'needs a person', status: 'warn', url: s.url, summary: `${s.name}: not looked up for ${placeName(d)} yet. The site does not let programs in. ${s.type === 'portal' ? 'Only this list shows finished installations, so without it no firm can reach "verified". ' : ''}A person can add it on the Lookups page and start the goal again.` })
          return { missing: true, note: 'Nobody has looked this up yet. A person was asked to do it. Go on without it.' }
        }
        const day = new Date(snap.fetched_at).toISOString().slice(0, 10)
        if (s.type === 'deactivated') {
          await logStep(ctx.db, ctx.runId, { agent: 'scout', action: 'uses a hand lookup', url: s.url, summary: `${s.name}: list for ${placeName(plan.state)} from ${day} will be used to check every business` })
          return { available: true, looked_up_on: day, note: 'The analyst checks every business against it.' }
        }
        const records = parsePortalList(snap.content, d)
        const r = await saveRecords(ctx, { sourceKey: s.key, sourceName: s.name, kind: s.kind, url: s.url, method: 'hand', snapshotId: snap.id, state: plan.state, records })
        await logStep(ctx.db, ctx.runId, { agent: 'scout', action: 'uses a hand lookup', url: s.url, summary: `${s.name}, ${placeName(d)}: ${records.length} vendors looked up by hand on ${day}. ${r.added} new, ${r.merged} already known` })
        return progress(r, { looked_up_on: day })
      },
    }),
    tool({
      name: 'search_register',
      description: 'Searches the Udyam business register in one district for kinds of work that contain a word. Returns the kinds of work about solar, with the number of businesses.',
      input: z.object({ district: z.string(), word: z.string() }),
      run: async (i) => {
        const s = planned('udyam', 'auto')
        const d = district(i.district)
        const t0 = Date.now()
        const all = await ask(s, () => searchRegister(plan.state, d, i.word, net))
        const found = all.filter((c) => POLICY.scout.registerWork.test(c.what))
        for (const c of found) codes.set(`${d}:${c.code}`, { ...c, district: d })
        if (!found.length && i.word.trim().toLowerCase() === POLICY.scout.registerWord) used.add(jobName(s, d)) // there is nothing to open here
        const other = all.length - found.length
        await logStep(ctx.db, ctx.runId, { agent: 'scout', action: 'searches the register', url: sourceByKey('udyam')!.url, ms: Date.now() - t0, summary: `Udyam, "${i.word}" in ${placeName(d)}: ${found.map((c) => `${c.code} ${c.what.slice(0, 50)} (${c.count})`).join('; ') || 'nothing about solar found'}${other ? `. ${other} other kind${other > 1 ? 's' : ''} of work left out` : ''}` })
        return { kinds_of_work: found.map((c) => ({ code: c.code, what: c.what, businesses: c.count })), ...(found.length ? {} : { note: `The register compares with the official name of a kind of work. Search for the one word "${POLICY.scout.registerWord}".` }) }
      },
    }),
    tool({
      name: 'open_register',
      description: 'Opens one kind of work from the last register search and saves its businesses. Rows that are only a person\'s name are left out, because private people join by sign-up.',
      input: z.object({ district: z.string(), code: z.string() }),
      run: async (i) => {
        const d = district(i.district)
        const c = codes.get(`${d}:${i.code}`)
        if (!c) throw new Error('Search the register for this district first, then use a code from the result.')
        const udyam = sourceByKey('udyam')!
        await assertRobots(c.url, net)
        const res = await ask(udyam, () => politeFetch(c.url, {}, net))
        if (!res.ok) throw new Error(`The register answered ${res.status}`)
        const { records, personNames, total } = parseRegisterPage(await res.text())
        records.forEach((r) => { r.district = d })
        // Only the kept columns are stored. The raw page also has social category and gender.
        const page = await keep(ctx, 'udyam', c.url, records.map((r) => r.quote).join('\n') || '(no rows)', 'auto')
        used.add(jobName(udyam, d))
        const r = await saveRecords(ctx, { sourceKey: 'udyam', sourceName: udyam.name, kind: udyam.kind, url: c.url, method: 'auto', snapshotId: page.snapshotId, state: plan.state, records })
        await logStep(ctx.db, ctx.runId, { agent: 'scout', action: 'saves', url: c.url, summary: `Udyam ${i.code} in ${placeName(d)}: ${total} rows, ${personNames} left out because they are only a person's name. ${r.added} new, ${r.merged} already known` })
        return progress(r, { left_out_person_names: personNames })
      },
    }),
    tool({
      name: 'done',
      description: 'Ends the search. Say in 2 or 3 short sentences what was found and what is missing.',
      input: z.object({ note: z.string() }),
      run: async (i) => {
        const total = (await businessesInArea(ctx.db, plan.state, plan.districts)).length
        if (skipped().length && !saidDone) {
          saidDone = true
          throw new Error(`Not yet: ${listOf(skipped().map((j) => j.name))} ${skipped().length > 1 ? 'were' : 'was'} not used. A second source is what makes a business checkable. Try, or call done again if that makes no sense.`)
        }
        note = i.note
        await logStep(ctx.db, ctx.runId, { agent: 'scout', action: 'finishes', summary: `${total} businesses found in the area. ${i.note}` })
        return 'ok'
      },
    }),
  ]

  const finished = await runAgent(ctx, {
    agent: 'scout', action: 'decides', tier: 'fast', effort: 'medium', maxTokens: 6000, maxTurns: POLICY.scout.maxAgentTurns, doneTool: 'done',
    system: SCOUT, tools,
    user: `Goal area: ${listOf(plan.districts)}, ${plan.state}
Target: at least ${POLICY.scout.targetBusinesses} businesses in the area
Words for the register: ${plan.searchWords.join(', ')}
Sources in the plan:
${plan.sources.map((s) => `- ${s.key} (${s.access === 'auto' ? (sourceByKey(s.key)!.type === 'pdf' ? 'use read_list' : 'use search_register, then open_register') : 'use use_hand_lookup, once per district'}): ${s.why}`).join('\n')}`,
  })

  // The model is allowed to be sloppy, the program is not: planned sources that were skipped are read now
  const use = (name: string, input: Record<string, string>) => tools.find((t) => t.name === name)!.run(input as never)
  for (const { source: s, district, name } of skipped()) {
    try {
      if (s.type === 'pdf') await use('read_list', { source: s.key })
      else if (s.access === 'hand') await use('use_hand_lookup', { source: s.key, district })
      else {
        await use('search_register', { district, word: POLICY.scout.registerWord })
        for (const c of [...codes.values()].filter((x) => x.district === district)) await use('open_register', { district, code: c.code })
      }
    } catch (e) {
      await logStep(ctx.db, ctx.runId, { agent: 'scout', action: 'reads what was left', status: 'warn', summary: `${name}: ${(e as Error).message}` })
    }
  }
  const inArea = (await businessesInArea(ctx.db, plan.state, plan.districts)).length
  if (!finished) await logStep(ctx.db, ctx.runId, { agent: 'scout', action: 'finishes', status: 'warn', summary: `Stopped after ${POLICY.scout.maxAgentTurns} turns with ${inArea} businesses in the area.` })
  return { inArea, note }
}
