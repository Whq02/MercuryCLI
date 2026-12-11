#!/usr/bin/env bun
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { captureEngineEntry, resolveCaptureDriver, vshotBudgetMs } from '../lib/captureDriver.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { HANDOFF_ASK_MARK } from '../lib/fixtureApi.ts'

const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(name)
  return at < 0 ? undefined : process.argv[at + 1]
}
const ROOT = resolve(import.meta.dir, '../..')
const DIST = resolve(arg('--dist') ?? join(ROOT, 'dist/mercury.mjs'))
const FRAMES = arg('--frames')
const SCRATCH = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), arg('--scratch-prefix') ?? 'exit-note-effort-')))
const vendoredNode = join(dirname(DIST), 'vendor/node', process.platform === 'win32' ? 'node.exe' : 'bin/node')
const NODE = existsSync(vendoredNode) ? vendoredNode : 'node'
const driver = resolveCaptureDriver()
if (driver.kind === 'unavailable') throw new Error(driver.remedy)
if (!existsSync(DIST)) throw new Error(`Build missing: ${DIST}`)
if (FRAMES) mkdirSync(FRAMES, { recursive: true })
const HINT = 'per-message effort is dropped for a model only when the provider refuses the field itself (a 400 that names output_config): read noteMessageEffortRefusal in src/models/roads/anthropic/messageEffort.ts and its reader in src/engine/requests/withRetry.ts; rerun with --frames <dir> and read the frames'
let failures = 0
let checks = 0
const check = (name: string, ok: boolean, detail = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${!ok ? ` — ${HINT}${detail ? ` | ${detail}` : ''}` : ''}`)
}
type Cell = { c?: string }
type Grid = Cell[][]
type Payload = { grid: Grid; marks?: { label: string; grid: Grid }[]; sendReceipts?: { ts: number }[]; endReason?: string }
type Ask = { rows: number; beta: boolean; top: string }
type Asked = { messages?: Array<{ role?: string; output_config?: unknown }>; output_config?: { effort?: string }; model?: string; stream?: boolean }
const text = (grid: Grid): string => grid.map(row => row.map(cell => cell.c ?? ' ').join('').trimEnd()).join('\n')
const sse = (body: unknown): string => `data: ${JSON.stringify(body)}\n\n`
const event = (type: string, body: unknown): string => `event: ${type}\n${sse(body)}`
const NOTE = 'The note for the next session.'
const WORLDS = [
  { name: 'a 400 about an image', said: "messages.0.content.1.image.source.base64.media_type: Input should be 'image/jpeg', 'image/png', 'image/gif' or 'image/webp'", field: false },
  { name: 'the field refused where it stands', said: 'messages.2.output_config: Extra inputs are not permitted', field: true },
  { name: 'the field refused for the model', said: 'output_config.effort requires a model that supports per-turn effort; this model does not', field: true },
]
console.log(`bundle ${DIST}\nscratch ${SCRATCH}`)

let world = WORLDS[0]!
let asks: Ask[] = []
let seq = 0
const server = createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', piece => chunks.push(piece as Buffer))
  req.on('end', () => {
    const path = new URL(req.url ?? '/', 'http://api.anthropic.com').pathname
    const raw = Buffer.concat(chunks).toString('utf8')
    if (path.endsWith('/count_tokens')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ input_tokens: 10 }))
      return
    }
    if (req.method !== 'POST' || !path.endsWith('/v1/messages')) {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'not an address of this stand-in' } }))
      return
    }
    let asked: Asked = {}
    try {
      asked = JSON.parse(raw) as Asked
    } catch {
      asked = {}
    }
    const note = raw.includes(HANDOFF_ASK_MARK)
    const rows = (asked.messages ?? []).filter(message => message.role === 'system' && message.output_config !== undefined).length
    if (note) asks.push({ rows, beta: String(req.headers['anthropic-beta'] ?? '').includes('mid-conversation-output-config'), top: String(asked.output_config?.effort ?? '') })
    if (note && (rows > 0 || !world.field)) {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: world.said } }))
      return
    }
    const said = note ? NOTE : 'ok from the stand-in'
    const id = `msg_${++seq}`
    if (asked.stream !== true) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ id, type: 'message', role: 'assistant', model: asked.model, content: [{ type: 'text', text: said }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 8, output_tokens: 4 } }))
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(event('message_start', { type: 'message_start', message: { id, type: 'message', role: 'assistant', model: asked.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 8, output_tokens: 1 } } }))
    res.write(event('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }))
    res.write(event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: said } }))
    res.write(event('content_block_stop', { type: 'content_block_stop', index: 0 }))
    res.write(event('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { input_tokens: 8, output_tokens: 4 } }))
    res.end(event('message_stop', { type: 'message_stop' }))
  })
})
await new Promise<void>(listening => server.listen(0, '127.0.0.1', listening))
const proxy = `http://127.0.0.1:${(server.address() as { port: number }).port}`

try {
  for (const [index, next] of WORLDS.entries()) {
    world = next
    asks = []
    const home = join(SCRATCH, `home-${index}`)
    const cwd = join(home, 'work')
    mkdirSync(cwd, { recursive: true })
    seedFirstRun(home, [cwd])
    writeFileSync(join(home, 'settings.json'), '{}')
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: home,
      TMPDIR: '.',
      VSHOT_SLOTS: process.env.VSHOT_SLOTS,
      MERCURY_VSHOT_BUDGET_SCALE: process.env.MERCURY_VSHOT_BUDGET_SCALE,
      TERM: 'xterm-256color', LANG: 'en_US.UTF-8', COLORTERM: 'truecolor',
      MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', BROWSER: '/usr/bin/true',
      ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: 'http://api.anthropic.com', HTTP_PROXY: proxy, http_proxy: proxy,
      MERCURY_DAEMON_DIR: join(home, 'daemon'),
      MERCURY_HOME: join(home, 'proof-home'),
      MERCURY_HEALTH_STATE_DIR: join(home, 'health-state'), MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_BOOT_PREFLIGHT: '0', MERCURY_LIVE_GLYPHS: '0', MERCURY_LIVE_CLOCK: '0',
      MERCURY_CRITTER_GAZE: '0', MERCURY_CRITTER_IDLE: '0', MERCURY_CRITTER_SLEEP: '0',
      MERCURY_TURN_RECEIPT: '0', MERCURY_VERIFY_EVIDENCE: '0',
      MERCURY_TERMINAL_TITLE: '0', MERCURY_UPDATE_NOTICE: '0', MERCURY_OPERATOR: 'sam',
      MERCURY_CAP_FAILOVER: '0',
    }
    const out = join(home, 'grid.json')
    const cfg = join(home, 'cfg.json')
    const sends = [
      { requireAwait: true, awaitText: 'New Session', minTick: 3, awaitSettleTicks: 2, data: '\r' },
      { requireAwait: true, awaitText: '← back', minTick: 15, awaitSettleTicks: 3, data: 'say ok\r' },
      { requireAwait: true, awaitText: 'ok from the stand-in', awaitSettleTicks: 4, data: '/exit\r' },
    ]
    writeFileSync(cfg, JSON.stringify({ argv: [NODE, DIST, '--model', 'claude-opus-5-5'], cwd, cols: 120, rows: 40, total: 450, sends, out }))
    await new Promise<void>((resolveCapture, reject) => {
      execFile(driver.python, [captureEngineEntry(driver, ROOT), cfg], { env, cwd, timeout: vshotBudgetMs(180_000) }, (error, _stdout, stderr) => {
        if (error && !existsSync(out)) reject(new Error(`${error}\n${stderr}`))
        else resolveCapture()
      })
    })
    const payload = JSON.parse(readFileSync(out, 'utf8')) as Payload
    const last = text(payload.grid)
    if (FRAMES) {
      writeFileSync(join(FRAMES, `${index}-last.txt`), `${last}\n`)
      writeFileSync(join(FRAMES, `${index}-asks.json`), JSON.stringify(asks, null, 2))
    }
    const shown = JSON.stringify(asks)
    check(`${world.name}: the session answered, left and the terminal came back`, payload.sendReceipts?.length === sends.length && payload.endReason === 'eof' && last.includes('Session saved'), `${payload.sendReceipts?.length}/${sends.length}; ${payload.endReason}`)
    check(`${world.name}: the closing note is asked at low effort beside a session at high`, asks[0]?.rows === 1 && asks[0].beta && asks[0].top === 'high', shown)
    if (world.field) {
      check(`${world.name}: the ask goes out once more without the field and the note is kept`, asks.length === 2 && asks[1]!.rows === 0 && !asks[1]!.beta && last.includes('note kept'), shown)
    } else {
      check(`${world.name}: the ask is not sent again without the field, which the provider never refused`, asks.length === 1, shown)
      check(`${world.name}: the session ends without a note`, !last.includes('note kept'))
    }
  }
} finally {
  server.closeAllConnections()
  await new Promise<void>(closed => server.close(() => closed()))
}
console.log(`${checks} checks, ${failures} failures; world kept at ${SCRATCH}`)
process.exit(failures === 0 ? 0 : 1)
