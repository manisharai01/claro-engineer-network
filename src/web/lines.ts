/** The log keeps names and details as data. People read them as words and lines. */

/** "Next: try_segment" becomes "Next: try segment". Links, emails and file names stay as they are. */
export const inWords = (s: string) =>
  s.replace(/(^|[^\w./@-])([a-z]+(?:_[a-z]+)+)(?![\w/@-]|\.\w)/g, (_, before: string, name: string) => before + name.replaceAll('_', ' '))

const label = (key: string) => key.replaceAll('_', ' ').replace(/([a-z])([A-Z])/g, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`)
const isSimple = (v: unknown) => v === null || typeof v !== 'object'
const word = (v: unknown) => (v === null ? '–' : v === true ? 'yes' : v === false ? 'no' : inWords(String(v)))

export interface Line { depth: number; text: string }

/** One line for each value, one step further in for each level. */
export function asLines(v: unknown, depth = 0): Line[] {
  if (isSimple(v)) return [{ depth, text: word(v) }]
  if (Array.isArray(v)) {
    // A small record in a list is one line: "qty: 3, item: referral bonus"
    return v.flatMap((x) => (!isSimple(x) && !Array.isArray(x) && Object.values(x as object).every(isSimple)
      ? [{ depth, text: Object.entries(x as object).map(([k, y]) => `${label(k)}: ${word(y)}`).join(', ') }] : asLines(x, depth)))
  }
  const o = v as Record<string, unknown>
  if (typeof o.tool === 'string' && 'input' in o) return [{ depth, text: inWords(o.tool) }, ...asLines(o.input, depth + 1)]
  return Object.entries(o).flatMap(([k, x]) => {
    if (isSimple(x)) return [{ depth, text: `${label(k)}: ${word(x)}` }]
    const inside = asLines(x, depth + 1)
    return inside.length ? [{ depth, text: `${label(k)}:` }, ...inside] : [{ depth, text: `${label(k)}: none` }]
  })
}
