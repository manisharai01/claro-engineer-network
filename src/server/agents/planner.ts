import { z } from 'zod'
import { PLANNER } from '../../../prompts/planner.ts'
import { LANGUAGE_BY_STATE, POLICY } from '../../shared/policy.ts'
import { DISTRICTS, withNeighbours } from '../../shared/districts.ts'
import { listOf, placeName } from '../../shared/types.ts'
import { askJson, type Ctx } from '../llm.ts'
import { logStep } from '../log.ts'
import { cleanDistrict, districtsInText, sourcesFor } from '../sources.ts'

const PlanAnswer = z.object({
  ok: z.boolean(),
  reason: z.string().nullable(),
  state: z.string().nullable(),
  districts: z.array(z.string()),
  count: z.number().int(),
  searchWords: z.array(z.string()),
  sources: z.array(z.object({ key: z.string(), why: z.string() })),
  reliableMeans: z.string(),
  assumptions: z.array(z.string()),
})

export interface Plan {
  state: string
  districts: string[]
  count: number
  searchWords: string[]
  sources: { key: string; name: string; access: 'auto' | 'hand'; why: string }[]
  reliableMeans: string
  assumptions: string[]
  language: string
}
export class GoalRefused extends Error {}

/** Names solar work and a place we cover. */
const soundsLikeOurs = (goal: string) => /solar/i.test(goal) && Object.keys(DISTRICTS).some((state) => districtsInText(goal, state).length)

/** Goal in, plan out. The AI proposes, this checks every name against the official lists. */
export async function makePlan(ctx: Ctx, goal: string): Promise<Plan> {
  let hint = ''
  for (let attempt = 1; attempt <= 2; attempt++) {
    const a = await askJson(ctx, {
      agent: 'planner', action: 'makes a plan', tier: 'smart', effort: 'medium', maxTokens: 6000, schema: PlanAnswer,
      system: PLANNER, user: `The goal, as typed by the operations team:\n"""${goal}"""${hint}`,
      summary: (x) => {
        const p = x as z.infer<typeof PlanAnswer>
        return p.ok ? `${p.count} businesses in ${listOf(p.districts.map(placeName))}, ${placeName(p.state ?? '')}. ${p.reliableMeans}` : `Not a goal for this system: ${p.reason}`
      },
    })
    if (!a.ok) {
      // A "no" ends the goal, so one that looks wrong gets a second look
      if (attempt === 2 || !soundsLikeOurs(goal)) throw new GoalRefused(a.reason || 'This goal is not something the system can do.')
      await logStep(ctx.db, ctx.runId, { agent: 'planner', action: 'checks the plan', status: 'warn', summary: 'The goal names solar work and a district we cover, but the AI said no. Asking it to look again.' })
      hint = `\n\nYou set ok to false because: "${a.reason}" The goal names solar work and a place in our states. Check the three cases again. If none of them clearly applies, make the plan.`
      continue
    }

    const state = (a.state ?? '').toUpperCase().trim()
    const official = DISTRICTS[state]
    const proposed = [...new Set(a.districts.map((d) => cleanDistrict(d) ?? ''))]
    // A district the goal names is a fact, a neighbour the AI adds is only its idea of the map
    const named = official ? districtsInText(goal, state) : []
    const districts = named.length ? proposed.filter((d) => withNeighbours(named).includes(d)) : proposed
    const problems = [
      !official && `"${a.state}" is not one of the states.`,
      official && !districts.length && (named.length ? `The goal names ${named.join(', ')}, the plan does not cover it.` : 'No district was named.'),
      ...(official ? districts.filter((d) => !official.includes(d)).map((d) => `"${d}" is not a district of ${state}.`) : []),
    ].filter((p): p is string => !!p)

    if (!problems.length) {
      const leftOut = proposed.filter((d) => !districts.includes(d))
      if (leftOut.length) await logStep(ctx.db, ctx.runId, { agent: 'planner', action: 'checks the plan', summary: `Left out ${leftOut.map(placeName).join(', ')}: the goal does not name ${leftOut.length > 1 ? 'them' : 'it'}. A new goal can cover ${leftOut.length > 1 ? 'them' : 'it'}.` })
      // The AI may forget a source or name one that does not cover the state. The list decides.
      const covering = sourcesFor(state)
      const named = a.sources.filter((s, i) => covering.some((c) => c.key === s.key) && a.sources.findIndex((x) => x.key === s.key) === i)
      const forgotten = covering.filter((c) => !named.some((n) => n.key === c.key)).map((c) => ({ key: c.key, why: `Added by the program: ${c.covers}` }))
      return {
        state,
        districts: districts.slice(0, 3),
        count: Math.min(50, Math.max(1, a.count || 20)),
        // The register compares with the official name of a kind of work, so "solar installer" finds nothing and "solar" does
        searchWords: [...new Set([POLICY.scout.registerWord, ...a.searchWords.flatMap((w) => w.toLowerCase().match(/[a-z]{4,}/g) ?? [])])].slice(0, 3),
        sources: [...named, ...forgotten].map((s) => { const c = covering.find((x) => x.key === s.key)!; return { key: c.key, name: c.name, access: c.access, why: s.why } }),
        reliableMeans: a.reliableMeans,
        assumptions: a.assumptions.slice(0, 5),
        language: LANGUAGE_BY_STATE[state]?.name ?? 'Hindi',
      }
    }
    await logStep(ctx.db, ctx.runId, { agent: 'planner', action: 'checks the plan', status: 'warn', summary: `The plan does not fit: ${problems.join(' ')}${attempt === 1 ? ' Asking again.' : ''}` })
    hint = `\n\nYour last plan could not be used: ${problems.join(' ')} Use the official names from the list.`
  }
  throw new GoalRefused('I could not work out the place. Please name a district in Telangana, Andhra Pradesh, Madhya Pradesh or Maharashtra.')
}
