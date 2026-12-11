#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { seedFirstRun } from '../lib/firstRunSeed.ts'

const REPO = resolve(join(import.meta.dir, '..', '..'))
const argAfter = (flag: string): string | undefined => {
  const at = process.argv.indexOf(flag)
  return at >= 0 ? process.argv[at + 1] : undefined
}
const DIST = resolve(argAfter('--dist') ?? join(REPO, 'dist', 'mercury.mjs'))
const KEEP = process.argv.includes('--keep')
const VENDORED_NODE = join(dirname(DIST), 'vendor', 'node', process.platform === 'win32' ? 'node.exe' : 'bin/node')
const NODE = existsSync(VENDORED_NODE) ? VENDORED_NODE : 'node'
const HINT = 'a Gemini id that Google routes to another model is priced as that model from the day the routing began, and the person is told once: read routedTo and geminiPriceTierFor in src/models/facts/pins/geminiPins.ts and the key road in src/models/roads/gemini/geminiCallModel.ts; this proof runs the built bundle, so rebuild with bun run build.ts after a change, and rerun with --keep to keep the world'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok ? ` — ${HINT}${detail ? ` | ${detail.slice(0, 900)}` : ''}` : ''}`)
}
if (!existsSync(DIST)) {
  console.log(`no bundle at ${DIST}`)
  process.exit(1)
}
const SCRATCH = join(realpathSync(process.env.MERCURY_CONFIG_DIR ?? tmpdir()), `gemini-routed-ids-${process.pid}`)
mkdirSync(SCRATCH, { recursive: true })
process.on('exit', () => {
  if (!KEEP && failures === 0) rmSync(SCRATCH, { recursive: true, force: true })
})
console.log(`bundle: ${DIST}\nnode: ${NODE}`)

const TOKENS = 100_000
const ROUTED = [
  { id: 'gemini-2.5-pro', to: 'gemini-3.8-flash', cost: (0.75 + 3.75) / 10, was: (1.25 + 10) / 10 },
  { id: 'gemini-2.5-flash', to: 'gemini-3.5-flash-lite', cost: (0.3 + 2.5) / 10, was: (0.3 + 2.5) / 10 },
]
const sse = (body: unknown): string => `data: ${JSON.stringify(body)}\n\n`
const server = createServer((req, res) => {
  req.on('data', () => {})
  req.on('end', () => {
    const url = (req.url ?? '').split('?')[0] ?? ''
    if (req.method !== 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ models: [...ROUTED.map(row => row.id), 'gemini-3.8-flash'].map(id => ({ name: `models/${id}`, displayName: id, inputTokenLimit: 1_048_576, outputTokenLimit: 65_536, supportedGenerationMethods: ['generateContent'] })) }))
      return
    }
    const asked = /\/models\/([^/:]+):streamGenerateContent$/.exec(url)?.[1] ?? ''
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(sse({ candidates: [{ index: 0, content: { role: 'model', parts: [{ text: `${asked} answers` }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: TOKENS, candidatesTokenCount: TOKENS } }))
  })
})
await new Promise<void>(listening => server.listen(0, '127.0.0.1', listening))
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`

async function run(model: string): Promise<{ exit: number | null; cost: unknown; said: string; stderr: string }> {
  const dir = join(SCRATCH, model.replace(/[^a-z0-9]/gi, '_'))
  const cwd = join(dir, 'work')
  const config = join(dir, 'config')
  for (const made of [cwd, config, join(dir, 'os-home'), join(dir, 'tmp')]) mkdirSync(made, { recursive: true })
  seedFirstRun(config, [cwd])
  writeFileSync(join(config, 'settings.json'), '{}')
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: join(dir, 'os-home'),
    TMPDIR: join(dir, 'tmp'),
    LANG: 'en_US.UTF-8',
    TERM: 'xterm-256color',
    MERCURY_CONFIG_DIR: config,
    MERCURY_DAEMON_DIR: join(dir, 'daemon'),
    MERCURY_HEALTH_STATE_DIR: join(dir, 'health'),
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_BOOT_PREFLIGHT: '0',
    MERCURY_TURN_RECEIPT: '0',
    MERCURY_VERIFY_EVIDENCE: '0',
    BROWSER: '/usr/bin/true',
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
    GEMINI_API_KEY: 'AIza-proof-key-gemini-not-real-0000',
    MERCURY_GEMINI_API_BASE: `${base}/v1beta`,
    MERCURY_GEMINI_OAUTH_AUTH_BASE: 'http://127.0.0.1:9',
    MERCURY_GEMINI_OAUTH_TOKEN_BASE: 'http://127.0.0.1:9',
  }
  const ran = await new Promise<{ exit: number | null; stdout: string; stderr: string }>(done => {
    const child = spawn(NODE, [DIST, 'run', '--model', model, '--format', 'rows', 'say which model answers'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', piece => { stdout += String(piece) })
    child.stderr.on('data', piece => { stderr += String(piece) })
    const ceiling = setTimeout(() => { child.kill('SIGKILL') }, 120_000)
    child.once('exit', exit => { clearTimeout(ceiling); done({ exit, stdout, stderr }) })
  })
  const rows = ran.stdout.split('\n').filter(line => line.startsWith('{')).flatMap(line => {
    try {
      return [JSON.parse(line) as Record<string, unknown>]
    } catch {
      return []
    }
  })
  return { exit: ran.exit, cost: rows.find(row => row.type === 'outcome')?.cost_usd, said: rows.filter(row => row.type === 'text' || row.type === 'notice').map(row => String(row.text ?? '')).join('\n'), stderr: ran.stderr }
}

for (const row of ROUTED) {
  const ran = await run(row.id)
  check(`${row.id}: 100,000 tokens in and 100,000 out cost $${row.cost.toFixed(3)}, the rate of ${row.to}${row.was === row.cost ? '' : ` (its own rate gave $${row.was.toFixed(3)})`}`, ran.exit === 0 && typeof ran.cost === 'number' && Math.abs(ran.cost - row.cost) < 0.0005, `exit ${ran.exit}, cost_usd ${JSON.stringify(ran.cost)}; ${ran.stderr.slice(-300)}`)
  check(`${row.id}: the person is told Google routes it to ${row.to}`, ran.said.includes(`Google routes ${row.id} to ${row.to} since 2026-12-01`), ran.said.slice(0, 500))
}
const direct = await run('gemini-3.8-flash')
check('gemini-3.8-flash named directly carries no such sentence', direct.exit === 0 && !direct.said.includes('Google routes'), direct.said.slice(0, 300))
server.closeAllConnections()
await new Promise<void>(closed => server.close(() => closed()))

console.log(`\n${checks} checks, ${failures} failures${failures > 0 || KEEP ? `; world kept at ${SCRATCH}` : ''}`)
process.exit(failures === 0 ? 0 : 1)
