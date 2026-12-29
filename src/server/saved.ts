import { parseDeactivated, parsePortalList } from '../core/portal.ts'
import type { SavedBlock } from '../shared/types.ts'
import { pageWords } from './agents/reader.ts'
import { maskEmail, maskPhone, maskText } from './mask.ts'
import { sourceByKey } from './sources.ts'
import { decoded } from './tools/udyam.ts'

/** Shows a saved copy the way a person reads it: lists as tables, a website as its words. Contact details are shortened, as on every screen. */
export function readable(s: { source_key: string; content: string }): SavedBlock[] {
  const type = sourceByKey(s.source_key)?.type
  if (type === 'portal') {
    return [{
      head: ['Vendor', 'Installations', 'Rating', 'Capacity', 'Phone', 'Email'],
      rows: parsePortalList(s.content, '').map((v) => [
        v.name, String(v.installs ?? ''), v.rating ? `${v.rating} (${v.ratingCount ?? 0})` : '', v.capacityKw ? `${v.capacityKw} kW` : '', v.phones.map(maskPhone).join('\n'), v.emails.map(maskEmail).join('\n'),
      ]),
    }]
  }
  if (type === 'deactivated') {
    return [{
      head: ['Vendor', 'Switched off on', 'Reason', 'By', 'Phone', 'Email'],
      rows: parseDeactivated(s.content).map((v) => [maskText(v.name), v.date, maskText(v.reason), maskText(v.by), v.phone ? maskPhone(v.phone) : '', v.email ? maskEmail(v.email) : '']),
    }]
  }
  if (/<(html|body)\b/i.test(s.content.slice(0, 3000))) {
    const { title, text } = pageWords(s.content)
    const words = text.slice(title.length).trim()
    return [{ title: maskText(title), text: words.length < 40 ? 'Our program saw only the title of this website. The rest is built in the browser, so please open the original.' : maskText(words) }]
  }
  return listBlocks(s.content)
}

/** A list as our reader keeps it: one line for each table row, "|" between the cells, "~" where a cell has a second line. */
function listBlocks(content: string): SavedBlock[] {
  const out: SavedBlock[] = []
  // An email can break at the "@". It is put together first, or it would not be shortened.
  const joined = (l: string) => l.trim().replace(/\s*~\s*@\s*|@\s*~\s*/g, '@')
  for (const line of content.split(/\r?\n/).map(joined).filter(Boolean)) {
    const page = /^\[page (\d+)\]$/.exec(line)
    const last = out.at(-1)
    const lines = (cell: string) => maskText(decoded(cell.trim().replace(/\s*~\s*/g, '\n')))
    if (page) out.push({ title: `Page ${page[1]}` })
    else if (line.includes('|')) {
      const row = line.split('|').map(lines)
      if (last?.rows) last.rows.push(row)
      else out.push({ rows: [row] })
    } else if (last?.text) last.text += `\n${lines(line)}`
    else out.push({ text: lines(line) })
  }
  return out
}
