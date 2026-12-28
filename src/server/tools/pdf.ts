import { getDocumentProxy } from 'unpdf'
import { OPS } from 'unpdf/pdfjs'

interface Item { x: number; y: number; w: number; h: number; s: string }
/** Marks a line break inside a table cell. */
export const CELL_BREAK = ' ~ '

interface Rule { a: number; b: number; at: number }

/**
 * PDF to text, page by page. When the page has a table with drawn lines, every table row becomes
 * one line of text and its cells are split by " | ". Vendor lists wrap names, phones and emails
 * over several lines, and without the drawn lines those pieces get mixed up between columns.
 * A page without a table falls back to plain reading order.
 */
export async function pdfToPages(bytes: Uint8Array): Promise<string[]> {
  const pdf = await getDocumentProxy(bytes, { verbosity: 0 } as never)
  try {
    const pages: string[] = []
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n)
      const content = await page.getTextContent()
      const items: Item[] = []
      for (const i of content.items as { str?: string; transform: number[]; width: number; height: number }[]) {
        if (!i.str?.trim()) continue
        items.push({ x: i.transform[4]!, y: i.transform[5]!, w: i.width, h: i.height || Math.abs(i.transform[3]!) || 8, s: i.str })
      }
      const { across, down } = drawnLines(await page.getOperatorList())
      pages.push(across.length >= 3 && down.length >= 2 ? tableText(items, across, down) : lineText(items))
    }
    return pages
  } finally {
    await pdf.loadingTask.destroy()
  }
}

/** Collects the horizontal and vertical lines on a page, in page coordinates. */
function drawnLines(ops: { fnArray: number[]; argsArray: unknown[] }) {
  const across: Rule[] = []
  const down: Rule[] = []
  let m = [1, 0, 0, 1, 0, 0]
  const stack: number[][] = []
  const mul = (p: number[], q: number[]) => [
    p[0]! * q[0]! + p[2]! * q[1]!, p[1]! * q[0]! + p[3]! * q[1]!, p[0]! * q[2]! + p[2]! * q[3]!,
    p[1]! * q[2]! + p[3]! * q[3]!, p[0]! * q[4]! + p[2]! * q[5]! + p[4]!, p[1]! * q[4]! + p[3]! * q[5]! + p[5]!,
  ]
  ops.fnArray.forEach((fn, i) => {
    const args = ops.argsArray[i] as unknown[]
    if (fn === OPS.save) stack.push(m)
    else if (fn === OPS.restore) m = stack.pop() ?? m
    else if (fn === OPS.transform) m = mul(m, args as number[])
    else if (fn === OPS.constructPath) {
      const box = args[2] as ArrayLike<number> | undefined
      if (!box || box.length < 4) return
      const xs = [m[0]! * box[0]! + m[2]! * box[1]! + m[4]!, m[0]! * box[2]! + m[2]! * box[3]! + m[4]!].sort((a, b) => a - b)
      const ys = [m[1]! * box[0]! + m[3]! * box[1]! + m[5]!, m[1]! * box[2]! + m[3]! * box[3]! + m[5]!].sort((a, b) => a - b)
      const [w, h] = [xs[1]! - xs[0]!, ys[1]! - ys[0]!]
      if (h < 3 && w > 12) across.push({ a: xs[0]!, b: xs[1]!, at: (ys[0]! + ys[1]!) / 2 })
      else if (w < 3 && h > 6) down.push({ a: ys[0]!, b: ys[1]!, at: (xs[0]! + xs[1]!) / 2 })
      else if (w > 12 && h > 6) {
        // a cell drawn as a full box
        across.push({ a: xs[0]!, b: xs[1]!, at: ys[0]! }, { a: xs[0]!, b: xs[1]!, at: ys[1]! })
        down.push({ a: ys[0]!, b: ys[1]!, at: xs[0]! }, { a: ys[0]!, b: ys[1]!, at: xs[1]! })
      }
    }
  })
  return { across, down }
}

/** Joins values closer than `tol` into one. */
function merge(values: number[], tol: number): number[] {
  const out: number[] = []
  for (const v of [...values].sort((a, b) => a - b)) if (!out.length || v - out.at(-1)! > tol) out.push(v)
  return out
}

function tableText(items: Item[], across: Rule[], down: Rule[]): string {
  const left = Math.min(...across.map((r) => r.a))
  const right = Math.max(...across.map((r) => r.b))
  // Only lines that run across at least half the table end a row. Short ones belong to a cell inside it.
  const covered = (y: number) => across.filter((r) => Math.abs(r.at - y) < 2).reduce((sum, r) => sum + (r.b - r.a), 0)
  const ys = merge(across.map((r) => r.at), 2).filter((y) => covered(y) >= (right - left) * 0.5)
  if (ys.length < 3) return lineText(items)

  const out: { y: number; text: string }[] = []
  const used = new Set<Item>()
  for (let i = ys.length - 1; i > 0; i--) {
    const top = ys[i]!
    const bottom = ys[i - 1]!
    const inside = items.filter((it) => !used.has(it) && it.y + it.h * 0.3 < top && it.y + it.h * 0.3 > bottom && it.x < right)
    if (!inside.length) continue
    inside.forEach((it) => used.add(it))
    const mid = (top + bottom) / 2
    const xs = merge(down.filter((r) => r.a <= mid && r.b >= mid).map((r) => r.at), 3)
    const cells = new Map<number, Item[]>()
    for (const it of inside) {
      const col = xs.filter((x) => x <= it.x + Math.min(it.w, 6) / 2).length
      cells.set(col, [...(cells.get(col) ?? []), it])
    }
    const text = [...cells.keys()].sort((a, b) => a - b).map((c) => lineText(cells.get(c)!, true).replaceAll('\n', CELL_BREAK)).join(' | ')
    out.push({ y: top, text })
  }
  const rest = items.filter((it) => !used.has(it))
  if (rest.length) for (const line of groupLines(rest)) out.push({ y: line[0]!.y, text: joinLine(line, false) })
  return out.sort((a, b) => b.y - a.y).map((r) => r.text).join('\n')
}

function groupLines(items: Item[]): Item[][] {
  const lines: Item[][] = []
  for (const it of [...items].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const line = lines.at(-1)
    if (line && Math.abs(line[0]!.y - it.y) <= Math.max(2, it.h * 0.45)) line.push(it)
    else lines.push([it])
  }
  return lines
}

function joinLine(line: Item[], inCell: boolean): string {
  line.sort((a, b) => a.x - b.x)
  let out = ''
  let end = 0
  for (const it of line) {
    const gap = it.x - end
    if (out) out += !inCell && gap > it.h * 1.2 ? ' | ' : gap > it.h * 0.12 ? ' ' : ''
    out += it.s.trim()
    end = it.x + it.w
  }
  return out
}

const lineText = (items: Item[], inCell = false) => groupLines(items).map((l) => joinLine(l, inCell)).join('\n')
