import type { Ctx } from '../llm.ts'
import { logStep } from '../log.ts'
import { cleanDistrict, districtInText } from '../sources.ts'
import { politeFetch, reasonOf, type NetOptions } from './fetch.ts'

/**
 * Works out the district of an address. A district named in the address wins. If there is none,
 * India Post's public pin code service answers. Its districts can be older than today's map:
 * it still files Hanumakonda under Warangal.
 */

export const pinOf = (address: string | null): string | null => {
  const hits = address?.match(/(?<!\d)[1-9]\d{2}\s?\d{3}(?!\d)/g)
  return hits ? hits.at(-1)!.replace(/\s/, '') : null
}

/** A list has a hundred addresses. When the service is down, the run does not wait for it a hundred times. */
const rest = { until: 0, failed: 0 }
export const forgetPinTrouble = () => { rest.until = rest.failed = 0 }

export async function districtOfPin(ctx: Ctx, pin: string, net: NetOptions = {}): Promise<{ district: string; state: string } | null> {
  const known = await ctx.db.one<{ district: string; state: string }>('SELECT district, state FROM pins WHERE pin = $1', [pin])
  if (known) return known
  if (Date.now() < rest.until) return null
  try {
    const res = await politeFetch(`https://api.postalpincode.in/pincode/${pin}`, {}, { ...net, pauseMs: Math.min(net.pauseMs ?? 250, 250) })
    if (!res.ok) throw new Error(`it answered ${res.status}`)
    const body = (await res.json()) as { Status: string; PostOffice: { District: string; State: string }[] | null }[]
    rest.failed = 0
    const office = body[0]?.PostOffice?.[0]
    if (!office) return null
    const place = { district: cleanDistrict(office.District) ?? office.District.toUpperCase(), state: office.State.toUpperCase() }
    await ctx.db.rows('INSERT INTO pins (pin, district, state) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [pin, place.district, place.state])
    return place
  } catch (e) {
    if (++rest.failed === 3) {
      rest.until = Date.now() + 10 * 60_000
      rest.failed = 0
      await logStep(ctx.db, ctx.runId, { agent: 'scout', action: 'looks up a pin code', status: 'warn', url: 'https://api.postalpincode.in', summary: `The pin code service does not work now (${reasonOf(e)}). Addresses that do not name their district stay without one.` })
    }
    return null
  }
}

export async function districtFor(ctx: Ctx, address: string | null, pin: string | null, state: string, net: NetOptions = {}): Promise<string | null> {
  return districtInText(address, state) ?? (pin ? ((await districtOfPin(ctx, pin, net))?.district ?? null) : null)
}
