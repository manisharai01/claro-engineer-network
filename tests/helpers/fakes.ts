import type Anthropic from '@anthropic-ai/sdk'
import { openLocalDb } from '../../src/server/db-local.ts'
import type { Db } from '../../src/server/db.ts'
import type { AiConfig } from '../../src/server/llm.ts'
import { forgetRobots, type Fetcher, type NetOptions } from '../../src/server/tools/fetch.ts'
import { forgetPinTrouble } from '../../src/server/tools/place.ts'

/** A stand-in for the AI. Each test says what it answers. All names in the tests are invented. */
export type Reply = { json: unknown } | { text: string } | { calls: { name: string; input: unknown }[] } | { stop: string }
export type Script = (p: Anthropic.MessageCreateParamsNonStreaming, nth: number) => Reply

export function fakeAi(script: Script, tokens = { in: 1000, out: 200 }): AiConfig & { asked: Anthropic.MessageCreateParamsNonStreaming[] } {
  const asked: Anthropic.MessageCreateParamsNonStreaming[] = []
  return {
    asked, local: false, parallel: 2, monthLimit: null, models: { smart: 'claude-opus-5-6', fast: 'claude-haiku-5-5' },
    client: {
      async create(p) {
        asked.push(structuredClone(p))
        const r = script(p, asked.length)
        const content = 'json' in r ? [{ type: 'text', text: JSON.stringify(r.json) }]
          : 'text' in r ? [{ type: 'text', text: r.text }]
            : 'calls' in r ? r.calls.map((c, i) => ({ type: 'tool_use', id: `t${asked.length}_${i}`, name: c.name, input: c.input })) : []
        return {
          id: 'm', type: 'message', role: 'assistant', model: p.model, content,
          stop_reason: 'stop' in r ? r.stop : 'calls' in r ? 'tool_use' : 'end_turn', stop_sequence: null,
          usage: { input_tokens: tokens.in, output_tokens: tokens.out, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        } as unknown as Anthropic.Message
      },
    },
  }
}

export const systemOf = (p: Anthropic.MessageCreateParamsNonStreaming) => String(p.system)
export const userOf = (p: Anthropic.MessageCreateParamsNonStreaming) => String(p.messages[0]!.content)
/** Results of the tools the agent called in its last turn. */
export const lastResults = (p: Anthropic.MessageCreateParamsNonStreaming): string[] => {
  const c = p.messages.at(-1)!.content
  return Array.isArray(c) ? c.map((b) => (b.type === 'tool_result' ? String(b.content) : '')).filter(Boolean) : []
}

/** A stand-in for the web: address starts with key, value is the page or a status code. */
export function fakeWeb(pages: Record<string, string | number | (() => string | number)>): NetOptions & { opened: string[] } {
  forgetRobots()
  forgetPinTrouble()
  const opened: string[] = []
  const fetcher: Fetcher = async (url) => {
    opened.push(url)
    const key = Object.keys(pages).filter((k) => url.startsWith(k)).sort((a, b) => b.length - a.length)[0]
    let hit = key ? pages[key]! : 404
    if (typeof hit === 'function') hit = hit()
    if (typeof hit === 'number') return new Response('', { status: hit })
    return new Response(hit, { status: 200 })
  }
  return { fetcher, pauseMs: 0, opened }
}

/** A site that never answers. */
export const silent = () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }) }

const inPdf = (line: string) => `(${line.replace(/[()\\]/g, '\\$&')}) Tj`

/** A real, very small PDF with these lines of text. */
export const tinyPdf = (lines: string[]) => pdfOf(`BT /F1 10 Tf 40 760 Td 14 TL ${lines.map((l) => `${inPdf(l)} T*`).join(' ')} ET`)

/** A PDF with a drawn table. Like in many vendor lists, the text of a cell stands at the bottom of its row. */
export function tablePdf(widths: number[], rows: string[][][]): Uint8Array {
  let words = ''
  let y = 800
  for (const cells of rows) {
    const height = 12 * Math.max(...cells.map((lines) => lines.length)) + 4
    let x = 20
    y -= height
    cells.forEach((lines, i) => {
      words += `${x} ${y} ${widths[i]} ${height} re S\n`
      lines.forEach((line, n) => { words += `BT /F1 8 Tf ${x + 3} ${y + 4 + 12 * (lines.length - 1 - n)} Td ${inPdf(line)} ET\n` })
      x += widths[i]!
    })
  }
  return pdfOf(words)
}

function pdfOf(words: string): Uint8Array {
  const parts = [
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${words.length} >>\nstream\n${words}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let out = '%PDF-1.4\n'
  const at = parts.map((p, i) => { const from = out.length; out += `${i + 1} 0 obj\n${p}\nendobj\n`; return from })
  const table = out.length
  out += `xref\n0 6\n0000000000 65535 f \n${at.map((a) => `${String(a).padStart(10, '0')} 00000 n \n`).join('')}trailer << /Size 6 /Root 1 0 R >>\nstartxref\n${table}\n%%EOF`
  return new TextEncoder().encode(out)
}

/** One database per test file, emptied before each test. Starting a new one takes over a second. */
let shared: Promise<Db> | null = null
export async function newDb(): Promise<Db> {
  const db = await (shared ??= openLocalDb())
  const tables = await db.rows<{ t: string }>("SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_local_migrations'")
  await db.rows(`TRUNCATE ${tables.map((x) => x.t).join(', ')} RESTART IDENTITY CASCADE`)
  return db
}
