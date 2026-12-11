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
const HINT = 'a Kimi request carries prompt_cache_key, one value for a session that a resumed session keeps: read buildMoonshotExtras in src/models/roads/openaicompat/compatWire.ts and mintConversationCacheKey in src/platform/cache-clock/cacheDomain.ts; this proof runs the built bundle, so rebuild with bun run build.ts after a change, and rerun with --keep to keep the world'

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
const SCRATCH = join(realpathSync(process.env.MERCURY_CONFIG_DIR ?? tmpdir()), `kimi-prompt-cache-key-${process.pid}`)
const cwd = join(SCRATCH, 'work')
const config = join(SCRATCH, 'config')
for (const made of [cwd, config, join(SCRATCH, 'os-home'), join(SCRATCH, 'tmp')]) mkdirSync(made, { recursive: true })
process.on('exit', () => {
  if (!KEEP && failures === 0) rmSync(SCRATCH, { recursive: true, force: true })
})
console.log(`bundle: ${DIST}\nnode: ${NODE}`)

const TOKEN = 'fixture-access-kimi-code-plan'
const MODEL = 'kimi-for-coding'
const FIRST = 'KIMI-KEY-FIRST-ASK'
const SECOND = 'KIMI-KEY-SECOND-ASK'
const OTHER = 'KIMI-KEY-OTHER-ASK'
const sse = (body: unknown): string => `data: ${JSON.stringify(body)}\n\n`
seedFirstRun(config, [cwd])
writeFileSync(join(config, 'settings.json'), '{}')
writeFileSync(join(config, '.sign-ins.json'), JSON.stringify({ version: 1, signIns: { moonshot: { kind: 'oauth', at: Date.now() } } }))
writeFileSync(join(config, '.moonshot-auth.json'), JSON.stringify({ version: 1, region: 'global', tokens: { accessToken: TOKEN, refreshToken: 'fixture-refresh-plan', accessTokenExpiresAtMs: Date.now() + 86_400_000 } }), { mode: 0o600 })

const sent: Array<{ said: string; key: unknown }> = []
const server = createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', piece => chunks.push(piece as Buffer))
  req.on('end', () => {
    const path = (req.url ?? '').split('?')[0] ?? ''
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'the stand-in refuses the credential' } }))
      return
    }
    if (req.method === 'GET' && path === '/coding/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [{ id: MODEL, object: 'model', created: 1_790_000_000, owned_by: 'moonshot', context_length: 1_048_576, supports_reasoning: true }] }))
      return
    }
    if (req.method !== 'POST' || path !== '/coding/v1/chat/completions') {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end('{}')
      return
    }
    const raw = Buffer.concat(chunks).toString('utf8')
    let key: unknown
    try {
      key = (JSON.parse(raw) as { prompt_cache_key?: unknown }).prompt_cache_key
    } catch {
      key = undefined
    }
    sent.push({ said: [OTHER, SECOND, FIRST].find(words => raw.includes(words)) ?? '', key })
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(sse({ id: 'fixture', model: MODEL, choices: [{ index: 0, delta: { role: 'assistant', content: 'done' }, finish_reason: null }] }))
    res.write(sse({ id: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 1 } }))
    res.end('data: [DONE]\n\n')
  })
})
await new Promise<void>(listening => server.listen(0, '127.0.0.1', listening))
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
const env: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  HOME: join(SCRATCH, 'os-home'),
  TMPDIR: join(SCRATCH, 'tmp'),
  LANG: 'en_US.UTF-8',
  TERM: 'xterm-256color',
  MERCURY_CONFIG_DIR: config,
  MERCURY_DAEMON_DIR: join(SCRATCH, 'daemon'),
  MERCURY_HEALTH_STATE_DIR: join(SCRATCH, 'health'),
  MERCURY_CREDENTIAL_STORE: 'file',
  MERCURY_LOCAL_PROBE_TARGETS: 'none',
  MERCURY_BOOT_PREFLIGHT: '0',
  MERCURY_TURN_RECEIPT: '0',
  MERCURY_VERIFY_EVIDENCE: '0',
  MERCURY_AUTO_COMPACT: '0',
  BROWSER: '/usr/bin/true',
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
  MERCURY_MOONSHOT_API_BASE: 'http://127.0.0.1:9',
  MERCURY_MOONSHOT_OAUTH_BASE: 'http://127.0.0.1:9',
  MERCURY_MOONSHOT_CODING_BASE: `${base}/coding/v1`,
}
const run = (args: string[]): Promise<{ exit: number | null; stderr: string }> =>
  new Promise(done => {
    const child = spawn(NODE, [DIST, 'run', '--model', MODEL, '--format', 'rows', ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    child.stdout.resume()
    child.stderr.on('data', piece => { stderr += String(piece) })
    const ceiling = setTimeout(() => { child.kill('SIGKILL') }, 120_000)
    child.once('exit', exit => { clearTimeout(ceiling); done({ exit, stderr }) })
  })

const first = await run([FIRST])
const resumed = await run(['--continue', SECOND])
const other = await run([OTHER])
server.closeAllConnections()
await new Promise<void>(closed => server.close(() => closed()))

const keyOf = (said: string): unknown => sent.find(row => row.said === said)?.key
const firstKey = keyOf(FIRST)
check('the three runs on the Kimi Code sign-in end', first.exit === 0 && resumed.exit === 0 && other.exit === 0 && sent.length >= 3, `exits ${first.exit} ${resumed.exit} ${other.exit}; ${sent.length} requests; ${resumed.stderr.slice(-300)}`)
check('the request carries prompt_cache_key, a short word that is not the credential', typeof firstKey === 'string' && /^mercury-conversation:[0-9a-f]{24}$/.test(firstKey) && !firstKey.includes(TOKEN), `sent: ${JSON.stringify(firstKey)}`)
check('the session continued after an exit sends the same key', keyOf(SECOND) !== undefined && keyOf(SECOND) === firstKey, `first ${JSON.stringify(firstKey)}, continued ${JSON.stringify(keyOf(SECOND))}`)
check('another session sends another key', typeof keyOf(OTHER) === 'string' && keyOf(OTHER) !== firstKey, `first ${JSON.stringify(firstKey)}, other ${JSON.stringify(keyOf(OTHER))}`)

console.log(`\n${checks} checks, ${failures} failures${failures > 0 || KEEP ? `; world kept at ${SCRATCH}` : ''}`)
process.exit(failures === 0 ? 0 : 1)
