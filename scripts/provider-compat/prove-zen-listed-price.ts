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
const HINT = 'an OpenCode Zen model is priced at what its own list states when the row is a plain price, and at the pin of src/models/facts/pins/zenPins.ts otherwise: read plainPriceOf and zenListedPrice in src/models/roads/zen/zenCatalogue.ts and the zen row of src/models/usage/modelCost.ts; this proof runs the built bundle, so rebuild with bun run build.ts after a change, and rerun with --keep to keep the world'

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
const SCRATCH = join(realpathSync(process.env.MERCURY_CONFIG_DIR ?? tmpdir()), `zen-listed-price-${process.pid}`)
mkdirSync(SCRATCH, { recursive: true })
process.on('exit', () => {
  if (!KEEP && failures === 0) rmSync(SCRATCH, { recursive: true, force: true })
})
console.log(`bundle: ${DIST}\nnode: ${NODE}`)

const MILLION = 1_000_000
const LISTED = { input: 0.28, read: 0.052, output: 0.88 }
const PINNED = { input: 0.12, read: 0.0024, output: 0.48 }
const row = (id: string, cost: unknown): unknown => ({ id, object: 'model', created: 1_796_986_318, owned_by: 'opencode', type: 'chat', limit: { context: 1_000_000, output: 131_072 }, cost })
const sse = (body: unknown): string => `data: ${JSON.stringify(body)}\n\n`
const server = createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', piece => chunks.push(piece as Buffer))
  req.on('end', () => {
    if (req.method !== 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [
        row('glm-5.3', { text: { input: { price: LISTED.input, cache: { read: LISTED.read } }, output: { price: LISTED.output } } }),
        row('deepseek-v4.1-flash', { text: { input: { price: 9, cache: { read: 9 } }, output: { price: 9 } }, multipliers: [{ when: { service_tier: 'priority' }, factor: 2 }] }),
      ] }))
      return
    }
    let model = ''
    try {
      model = String((JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model?: unknown }).model ?? '')
    } catch {
      model = ''
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(sse({ id: 'fixture', model, choices: [{ index: 0, delta: { role: 'assistant', content: 'done' }, finish_reason: null }] }))
    res.write(sse({ id: 'fixture', model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 2 * MILLION, completion_tokens: MILLION, total_tokens: 3 * MILLION, prompt_tokens_details: { cached_tokens: MILLION } } }))
    res.end('data: [DONE]\n\n')
  })
})
await new Promise<void>(listening => server.listen(0, '127.0.0.1', listening))
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`

async function costOf(model: string): Promise<{ exit: number | null; cost: unknown; stderr: string }> {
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
    OPENCODE_API_KEY: 'proof-key-zen-not-real',
    MERCURY_ZEN_API_BASE: `${base}/inference/v1`,
    MERCURY_ZEN_GO_API_BASE: 'http://127.0.0.1:9',
  }
  const ran = await new Promise<{ exit: number | null; stdout: string; stderr: string }>(done => {
    const child = spawn(NODE, [DIST, 'run', '--model', `zen/${model}`, '--format', 'rows', 'say done'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', piece => { stdout += String(piece) })
    child.stderr.on('data', piece => { stderr += String(piece) })
    const ceiling = setTimeout(() => { child.kill('SIGKILL') }, 120_000)
    child.once('exit', exit => { clearTimeout(ceiling); done({ exit, stdout, stderr }) })
  })
  const outcome = ran.stdout.split('\n').filter(line => line.startsWith('{')).flatMap(line => {
    try {
      return [JSON.parse(line) as Record<string, unknown>]
    } catch {
      return []
    }
  }).find(found => found.type === 'outcome')
  return { exit: ran.exit, cost: outcome?.cost_usd, stderr: ran.stderr }
}

const listed = await costOf('glm-5.3')
const listedCost = LISTED.input + LISTED.read + LISTED.output
check(`glm-5.3: a million fresh, cached and output tokens cost $${listedCost.toFixed(3)}, the prices its own list states`, listed.exit === 0 && typeof listed.cost === 'number' && Math.abs(listed.cost - listedCost) < 0.0005, `exit ${listed.exit}, cost_usd ${JSON.stringify(listed.cost)}; ${listed.stderr.slice(-300)}`)
const pinned = await costOf('deepseek-v4.1-flash')
const pinnedCost = PINNED.input + PINNED.read + PINNED.output
check(`deepseek-v4.1-flash, whose list row carries multipliers, costs $${pinnedCost.toFixed(4)}, the pin`, pinned.exit === 0 && typeof pinned.cost === 'number' && Math.abs(pinned.cost - pinnedCost) < 0.0005, `exit ${pinned.exit}, cost_usd ${JSON.stringify(pinned.cost)}; ${pinned.stderr.slice(-300)}`)
server.closeAllConnections()
await new Promise<void>(closed => server.close(() => closed()))

console.log(`\n${checks} checks, ${failures} failures${failures > 0 || KEEP ? `; world kept at ${SCRATCH}` : ''}`)
process.exit(failures === 0 ? 0 : 1)
