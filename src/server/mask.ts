/** Contact details are only needed for matching, so screens show them shortened. */
export const maskPhone = (p: string) => p.slice(0, 2) + '••••••' + p.slice(-2)
export const maskEmail = (e: string) => e.replace(/^(.{2})[^@]*@/, '$1••@')
/** Ten digits in one piece or written 5-5, 4-6, 4-3-3 and 3-3-4 */
const once = (s: string) =>
  s.replace(/(?<!\d)(?:\+?91[\s-]?|0)?([6-9]\d)(?:\d{2}[\s-]?\d{4}|\d{3}[\s-]?\d{3}|\d{2}[\s-]\d{3}[\s-]\d|\d[\s-]\d{3}[\s-]\d{2})(\d{2})(?!\d)/g, '$1••••••$2').replace(/([\w.+-]{2})[\w.+-]*(\s?(?:@|\[at\])\s?[\w.\-[\]]+)/gi, '$1••$2')
/** Two emails can stick together without a space, then one pass finds only the first. */
export const maskText = (s: string): string => { const t = once(s); return t === s ? t : maskText(t) }
