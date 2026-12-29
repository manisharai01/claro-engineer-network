import { spawn, spawnSync } from 'node:child_process'

/**
 * Runs the whole app with a small model on this laptop: no key and no cost.
 *   npm run local-ai        → http://localhost:3400
 * It is good for trying every step and screen. A small model makes more mistakes, so its results say little about the system.
 * Needs Ollama and the model once: ollama pull qwen3.5:4b
 *
 * It starts its own model server, because the long lists need more room than Ollama gives by default,
 * and it has its own database folder, so test results never mix with real ones.
 */
const MODEL = process.env.LOCAL_MODEL ?? 'qwen3.5:4b'
const HOST = '127.0.0.1:11435'

const models = spawn('ollama', ['serve'], {
  stdio: 'ignore',
  env: {
    ...process.env, OLLAMA_HOST: HOST, OLLAMA_CONTEXT_LENGTH: '20480', OLLAMA_NUM_PARALLEL: '1', OLLAMA_MAX_LOADED_MODELS: '1', OLLAMA_KEEP_ALIVE: '20m',
    OLLAMA_FLASH_ATTENTION: '1', OLLAMA_KV_CACHE_TYPE: 'q8_0', LLAMA_ARG_CACHE_RAM: '256', LLAMA_ARG_CTX_CHECKPOINTS: '3', // keeps it small in memory
  },
})
models.on('error', () => { console.error('Ollama is not installed. You find it at https://ollama.com'); process.exit(1) })
const stop = () => {
  if (!models.pid || models.exitCode !== null) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(models.pid), '/T', '/F'], { stdio: 'ignore' })
  else models.kill()
}
process.on('exit', stop)
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => process.exit())

const known = async (): Promise<string[] | null> => {
  try {
    const r = await fetch(`http://${HOST}/api/tags`, { signal: AbortSignal.timeout(2_000) })
    return ((await r.json()) as { models: { name: string }[] }).models.map((m) => m.name)
  } catch { return null }
}
let names: string[] | null = null
for (let i = 0; i < 30 && !names; i++) { names = await known(); if (!names) await new Promise((r) => setTimeout(r, 1_000)) }
if (!names) { console.error('The model server does not start.'); process.exit(1) }
if (!names.includes(MODEL)) { console.error(`The model is missing. Please run: ollama pull ${MODEL}`); process.exit(1) }

Object.assign(process.env, { AI_LOCAL_URL: `http://${HOST}`, MODEL_SMART: MODEL, MODEL_FAST: MODEL, DATA_DIR: process.env.DATA_DIR ?? '.data/db-test-model' })
await import('../src/server/local.ts')
