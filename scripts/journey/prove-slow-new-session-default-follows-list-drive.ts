#!/usr/bin/env bun
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { captureEngineEntry, resolveCaptureDriver, vshotBudgetMs } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'

const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(name)
  return at < 0 ? undefined : process.argv[at + 1]
}
const ROOT = resolve(import.meta.dir, '../..')
const DIST = resolve(arg('--dist') ?? join(ROOT, 'dist/mercury.mjs'))
const FRAMES = arg('--frames')
const SCRATCH = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), arg('--scratch-prefix') ?? 'new-session-default-')))
const vendoredNode = join(dirname(DIST), 'vendor/node', process.platform === 'win32' ? 'node.exe' : 'bin/node')
const NODE = existsSync(vendoredNode) ? vendoredNode : 'node'
const driver = resolveCaptureDriver()
if (driver.kind === 'unavailable') throw new Error(driver.remedy)
if (!existsSync(DIST)) throw new Error(`Build missing: ${DIST}`)
if (FRAMES) mkdirSync(FRAMES, { recursive: true })
const HINT = 'a forced catalogue read asks the provider even when a list is already held: read readCatalogueIfPending in src/models/roads/catalogueOnDemand.ts and readComputedDefaultCatalogue in src/models/catalogue/computedDefault.ts; rerun with --frames <dir> and read the frames'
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
type Wire = { kind: 'list' | 'turn'; leader?: string }
const text = (grid: Grid): string => grid.map(row => row.map(cell => cell.c ?? ' ').join('').trimEnd()).join('\n')
const flat = (frame: string): string => frame.replace(/\s+/g, ' ')
const model = (id: string, display_name: string, priority: number) => ({ id, display_name, priority, visibility: 'public', supported_in_api: true, supported_reasoning_levels: ['low', 'medium', 'high'], default_reasoning_level: 'medium', context_window: 400_000, input_modalities: ['text', 'image'] })
const BEFORE = [model('gpt-5.6-sol', 'GPT-5.6 Sol', 1), model('gpt-5.6-terra', 'GPT-5.6 Terra', 2)]
const AFTER = [model('gpt-6-astra', 'GPT-6 Astra', 1), model('gpt-5.6-sol', 'GPT-5.6 Sol', 2)]
const sse = (body: unknown): string => `data: ${JSON.stringify(body)}\n\n`
console.log(`bundle ${DIST}\nscratch ${SCRATCH}`)

const wire: Wire[] = []
const server = createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', piece => chunks.push(piece as Buffer))
  req.on('end', () => {
    const url = (req.url ?? '').split('?')[0] ?? ''
    if (req.method === 'GET' && url.endsWith('/models')) {
      const served = wire.some(event => event.kind === 'turn') ? AFTER : BEFORE
      wire.push({ kind: 'list', leader: served[0]!.id })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: served }))
      return
    }
    if (req.method === 'POST' && url.endsWith('/responses')) {
      let asked: { model?: string } = {}
      try {
        asked = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model?: string }
      } catch {
        asked = {}
      }
      wire.push({ kind: 'turn' })
      const id = `resp_${wire.length}`
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end([
        sse({ type: 'response.created', response: { id } }),
        sse({ type: 'response.output_item.done', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `${asked.model} answers from the stand-in` }] } }),
        sse({ type: 'response.completed', response: { id, usage: { input_tokens: 12, output_tokens: 6 } } }),
      ].join(''))
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{}')
  })
})
await new Promise<void>(listening => server.listen(0, '127.0.0.1', listening))
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`

try {
  const home = join(SCRATCH, 'home')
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
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
    MERCURY_OPENAI_CHATGPT_BASE: `${base}/chatgpt`, MERCURY_OPENAI_API_BASE: `${base}/openai/v1`,
    MERCURY_OPENAI_AUTH_BASE: 'http://127.0.0.1:9',
    MERCURY_DAEMON_DIR: join(home, 'daemon'),
    MERCURY_HOME: join(home, 'proof-home'),
    MERCURY_HEALTH_STATE_DIR: join(home, 'health-state'), MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_BOOT_PREFLIGHT: '0', MERCURY_LIVE_GLYPHS: '0', MERCURY_LIVE_CLOCK: '0',
    MERCURY_CRITTER_GAZE: '0', MERCURY_CRITTER_IDLE: '0', MERCURY_CRITTER_SLEEP: '0',
    MERCURY_TURN_RECEIPT: '0', MERCURY_VERIFY_EVIDENCE: '0',
    MERCURY_TERMINAL_TITLE: '0', MERCURY_UPDATE_NOTICE: '0', MERCURY_OPERATOR: 'sam',
    MERCURY_CAP_FAILOVER: '0',
  }
  const signedIn = await new Promise<string>(done => {
    execFile(NODE, [DIST, 'auth', 'login', 'openai', '--key', 'key-of-the-account'], { env, cwd, timeout: vshotBudgetMs(60_000) }, (error, stdout, stderr) => done(`${error ? `${error} ` : ''}${stdout}${stderr}`))
  })
  check('the account signs in with the product\'s own command', signedIn.includes('Live catalogue: 2 model'), signedIn.trim())
  const out = join(home, 'grid.json')
  const cfg = join(home, 'cfg.json')
  const sends = [
    { requireAwait: true, awaitText: 'New Session', minTick: 3, awaitSettleTicks: 2, data: '\r', mark: 'landing' },
    { requireAwait: true, awaitText: '← back', minTick: 15, awaitSettleTicks: 3, data: 'say hello\r' },
    { requireAwait: true, awaitText: 'answers from the stand-in', awaitSettleTicks: 4, data: '\x1b[1;2D', mark: 'first-session' },
    { requireAwait: true, awaitText: '+ new · n', awaitSettleTicks: 4, data: 'n' },
    { requireAwait: true, awaitText: 'Type a prompt, or / for commands', awaitPattern: 'ready · GPT-', awaitSettleTicks: 4, data: '', mark: 'second-session' },
  ]
  writeFileSync(cfg, JSON.stringify({ argv: [NODE, DIST], cwd, cols: 120, rows: 40, total: 450, stableTicks: 4, sends, out }))
  const status = await new Promise<number>((resolveCapture, reject) => {
    execFile(driver.python, [captureEngineEntry(driver, ROOT), cfg], { env, cwd, timeout: vshotBudgetMs(180_000) }, (error, _stdout, stderr) => {
      if (error && !existsSync(out)) reject(new Error(`${error}\n${stderr}`))
      else {
        if (error) console.log(stderr)
        resolveCapture(error ? Number(error.code) || 1 : 0)
      }
    })
  })
  const payload = JSON.parse(readFileSync(out, 'utf8')) as Payload
  const frame = (label: string): string => {
    const mark = payload.marks?.find(candidate => candidate.label === label)
    return mark ? text(mark.grid) : ''
  }
  const landing = frame('landing')
  const first = frame('first-session')
  const second = frame('second-session')
  if (FRAMES) {
    for (const label of ['landing', 'first-session', 'second-session']) writeFileSync(join(FRAMES, `${label}.txt`), `${frame(label)}\n`)
    writeFileSync(join(FRAMES, 'wire.json'), JSON.stringify(wire, null, 2))
  }
  const turnAt = wire.findIndex(event => event.kind === 'turn')
  const readsAfterTurn = turnAt < 0 ? [] : wire.slice(turnAt + 1).filter(event => event.kind === 'list')
  check('the drive reached every state', status === 0 && payload.sendReceipts?.length === sends.length, `${payload.sendReceipts?.length}/${sends.length}; ${payload.endReason}`)
  check('the first session is born on the model that leads the account\'s list', /Model GPT-5\.6 Sol/.test(landing) && first.includes('gpt-5.6-sol answers from the stand-in'), flat(landing).slice(-300))
  check('starting a new session asks the provider for its list again', readsAfterTurn.length >= 1 && readsAfterTurn[0]!.leader === 'gpt-6-astra', `list reads after the turn: ${readsAfterTurn.length}; wire ${JSON.stringify(wire)}`)
  check('the new session is born on the model that leads the list now', /ready · GPT-6 Astra/.test(second) && !/ready · GPT-5\.6 Sol/.test(second), flat(second).slice(-420))
} finally {
  server.closeAllConnections()
  await new Promise<void>(closed => server.close(() => closed()))
}
console.log(`${checks} checks, ${failures} failures; world kept at ${SCRATCH}`)
process.exit(failures === 0 ? 0 : 1)
