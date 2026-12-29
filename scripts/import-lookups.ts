import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { textOfFile } from '../src/core/portal.ts'

/**
 * Sends the saved hand lookups to a running app, the same way the Lookups page does.
 *   npm run lookups                      → http://localhost:3400
 *   npm run lookups -- https://my-site   → the hosted app
 * Files: lookups/<source>__<STATE>__<DISTRICT>__<day>.txt, or without the district for state lists.
 * A page saved in the browser works too, with the ending .html.
 * A list the server cannot open itself is a PDF: lookups/<source>__<STATE>__<day>.pdf
 */
const base = (process.argv[2] ?? 'http://localhost:3400').replace(/\/$/, '')
const password = process.env.ADMIN_PASSWORD
if (!password) throw new Error('Please set ADMIN_PASSWORD in .env. It has to be the password of the account "admin".')

const send = async (path: string, body: unknown, cookie = '') => {
  const r = await fetch(`${base}/api${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base, cookie }, body: JSON.stringify(body) })
  const answer = await r.json().catch(() => ({})) as { error?: string; read?: number; unit?: string }
  if (!r.ok) throw new Error(`${path}: ${answer.error ?? r.status}`)
  return { answer, cookie: r.headers.get('set-cookie')?.split(';')[0] ?? '' }
}

const files = existsSync('lookups') ? readdirSync('lookups').filter((f) => /\.(txt|html?|mhtml|pdf)$/.test(f)) : []
if (!files.length) throw new Error('There are no files in the lookups folder.')
// "name" is only for a hosted version from before the accounts
const { cookie } = await send('/login', { login: 'admin', name: 'Import', password })
for (const f of files) {
  const part = f.replace(/\.(txt|html?|mhtml|pdf)$/, '').split('__')
  const [source, state] = part
  const { answer } = await send('/lookups', { source, state, district: part.length > 3 ? part[2] : '', day: part.at(-1), ...(f.endsWith('.pdf') ? { file: readFileSync(`lookups/${f}`, 'base64') } : { text: textOfFile(readFileSync(`lookups/${f}`, 'utf8')) }) }, cookie)
  console.log(`${f}: ${answer.read} ${answer.read === 1 ? answer.unit?.slice(0, -1) : answer.unit}`)
}
