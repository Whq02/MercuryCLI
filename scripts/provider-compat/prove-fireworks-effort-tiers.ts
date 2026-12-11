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
const HINT = 'a Fireworks model offers the effort tiers Fireworks documents for it, and a level that is only another name for a tier is sent as that tier: read the efforts and effortAliases of src/models/facts/pins/fireworksPins.ts and buildFireworksExtras in src/models/roads/fireworks/fireworksCallModel.ts; this proof runs the built bundle, so rebuild with bun run build.ts after a change, and rerun with --keep to keep the world'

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
const SCRATCH = join(realpathSync(process.env.MERCURY_CONFIG_DIR ?? tmpdir()), `fireworks-effort-tiers-${process.pid}`)
mkdirSync(SCRATCH, { recursive: true })
process.on('exit', () => {
  if (!KEEP && failures === 0) rmSync(SCRATCH, { recursive: true, force: true })
})
console.log(`bundle: ${DIST}\nnode: ${NODE}`)

const DEEPSEEK = 'accounts/fireworks/models/deepseek-v4p1-flash'
const KIMI = 'accounts/fireworks/models/kimi-k3'
const QWEN = 'accounts/fireworks/models/qwen3p8-max'
const ASKS: Array<{ model: string; asked: string; tier: string; why: string }> = [
  { model: DEEPSEEK, asked: 'medium', tier: 'high', why: "DeepSeek V4.1: 'medium', 'high', and 'xhigh' select 'high'" },
  { model: DEEPSEEK, asked: 'xhigh', tier: 'high', why: "DeepSeek V4.1: 'medium', 'high', and 'xhigh' select 'high'" },
  { model: DEEPSEEK, asked: 'low', tier: 'low', why: 'DeepSeek V4.1: low stays low' },
  { model: DEEPSEEK, asked: 'max', tier: 'max', why: 'DeepSeek V4.1: max stays max' },
  { model: KIMI, asked: 'medium', tier: 'high', why: 'Kimi K3: medium is promoted to high' },
  { model: KIMI, asked: 'xhigh', tier: 'max', why: 'Kimi K3: xhigh is promoted to max' },
  { model: QWEN, asked: 'max', tier: 'high', why: 'Qwen3.8 Max: high, xhigh and max share one budget' },
  { model: QWEN, asked: 'medium', tier: 'medium', why: 'Qwen3.8 Max: medium has its own budget' },
]
const sse = (body: unknown): string => `data: ${JSON.stringify(body)}\n\n`
const sent = new Map<string, unknown>()
const server = createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', piece => chunks.push(piece as Buffer))
  req.on('end', () => {
    if (req.method !== 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [DEEPSEEK, KIMI, QWEN].map(id => ({ id, object: 'model', owned_by: 'fireworks', kind: 'HF_BASE_MODEL', supports_chat: true, supports_tools: true, context_length: 262_144 })) }))
      return
    }
    const raw = Buffer.concat(chunks).toString('utf8')
    let body: { model?: string; reasoning_effort?: unknown } = {}
    try {
      body = JSON.parse(raw) as { model?: string; reasoning_effort?: unknown }
    } catch {
      body = {}
    }
    const ask = ASKS.find(row => raw.includes(`EFFORT-ASK ${row.model} ${row.asked}.`))
    if (ask !== undefined) sent.set(`${ask.model} ${ask.asked}`, body.reasoning_effort)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(sse({ id: 'fixture', model: body.model, choices: [{ index: 0, delta: { role: 'assistant', content: 'done' }, finish_reason: null }] }))
    res.write(sse({ id: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 1 } }))
    res.end('data: [DONE]\n\n')
  })
})
await new Promise<void>(listening => server.listen(0, '127.0.0.1', listening))
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`

async function run(ask: { model: string; asked: string }, index: number): Promise<number | null> {
  const dir = join(SCRATCH, `ask-${index}`)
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
    FIREWORKS_API_KEY: 'proof-key-fireworks-not-real',
    MERCURY_FIREWORKS_API_BASE: `${base}/inference/v1`,
  }
  return new Promise(done => {
    const child = spawn(NODE, [DIST, 'run', '--model', `fireworks/${ask.model}`, '--effort', ask.asked, '--format', 'rows', `EFFORT-ASK ${ask.model} ${ask.asked}.`], { cwd, env, stdio: ['ignore', 'ignore', 'ignore'] })
    const ceiling = setTimeout(() => { child.kill('SIGKILL') }, 120_000)
    child.once('exit', exit => { clearTimeout(ceiling); done(exit) })
  })
}

const exits = await Promise.all(ASKS.map(run))
server.closeAllConnections()
await new Promise<void>(closed => server.close(() => closed()))
check('every run ends', exits.every(exit => exit === 0), `exits ${exits.join(' ')}`)
for (const ask of ASKS) {
  const wire = sent.get(`${ask.model} ${ask.asked}`)
  check(`${ask.model.split('/').at(-1)} asked for ${ask.asked} is sent ${ask.tier} (${ask.why})`, wire === ask.tier, `sent ${JSON.stringify(wire)}`)
}

console.log(`\n${checks} checks, ${failures} failures${failures > 0 || KEEP ? `; world kept at ${SCRATCH}` : ''}`)
process.exit(failures === 0 ? 0 : 1)
