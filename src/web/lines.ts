import { ruleInWords } from '../core/segment.ts'
import type { RuleTerm, SegmentRule } from '../shared/types.ts'

/** The log keeps names and details as data. People read them as words and lines. */

/** Our short names of the sources, for example "tgredco_2023", and what they are called. */
export type Names = Record<string, string>

/**
 * "Next: try_segment" becomes "Next: try segment", a short name of a source becomes its real name,
 * and "2026-12-28" becomes "28 Dec 2026". Links, emails and file names stay as they are.
 */
export const inWords = (s: string, names: Names = {}) =>
  s.replace(/(?<![\w./@-])[a-z]+(?:_[a-z0-9]+)*(?![\w/@-]|\.\w)/g, (word) => (Object.hasOwn(names, word) ? names[word]! : /_\d/.test(word) ? word : word.replaceAll('_', ' ')))
    .replace(/(?<![\w/.-])\d{4}-\d\d-\d\d(?![\w/-])/g, (d) => (Number.isNaN(Date.parse(d)) ? d : new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })))

const label = (key: string) => key.replaceAll('_', ' ').replace(/([a-z])([A-Z])/g, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`)
const isSimple = (v: unknown) => v === null || typeof v !== 'object'
const isTerm = (v: unknown): v is RuleTerm => !isSimple(v) && Object.keys(v as object).sort().join() === 'field,op,value'
const isRule = (v: unknown): v is SegmentRule => !isSimple(v) && Object.keys(v as object).join() === 'all' && Array.isArray((v as SegmentRule).all) && (v as SegmentRule).all.length > 0 && (v as SegmentRule).all.every(isTerm)

export interface Line { depth: number; text: string }

/** One line for each value, one step further in for each level. */
export function asLines(v: unknown, names: Names = {}, depth = 0): Line[] {
  const word = (x: unknown) => (x === null ? '–' : x === true ? 'yes' : x === false ? 'no' : inWords(String(x), names))
  if (isSimple(v)) return [{ depth, text: word(v) }]
  if (Array.isArray(v)) {
    // A small record in a list is one line: "qty: 3, item: referral bonus"
    return v.flatMap((x) => (!isSimple(x) && !Array.isArray(x) && Object.values(x as object).every(isSimple)
      ? [{ depth, text: Object.entries(x as object).map(([k, y]) => `${label(k)}: ${word(y)}`).join(', ') }] : asLines(x, names, depth)))
  }
  const o = v as Record<string, unknown>
  if (typeof o.tool === 'string' && 'input' in o) return [{ depth, text: inWords(o.tool) }, ...asLines(o.input, names, depth + 1)]
  return Object.entries(o).flatMap(([k, x]) => {
    if (isSimple(x)) return [{ depth, text: `${label(k)}: ${word(x)}` }]
    if (isRule(x)) return [{ depth, text: `${label(k)}: ${ruleInWords(x)}` }]
    const inside = asLines(x, names, depth + 1)
    return inside.length ? [{ depth, text: `${label(k)}:` }, ...inside] : [{ depth, text: `${label(k)}: none` }]
  })
}
