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
const SCRATCH = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), arg('--scratch-prefix') ?? 'model-pickers-open-')))
const vendoredNode = join(dirname(DIST), 'vendor/node', process.platform === 'win32' ? 'node.exe' : 'bin/node')
const NODE = existsSync(vendoredNode) ? vendoredNode : 'node'
const driver = resolveCaptureDriver()
if (driver.kind === 'unavailable') throw new Error(driver.remedy)
if (!existsSync(DIST)) throw new Error(`Build missing: ${DIST}`)
if (FRAMES) mkdirSync(FRAMES, { recursive: true })
const HINT = 'every model picker opens the same way, through useCatalogueRefreshOnOpen in src/commands/model/picker/roads.ts: the rows held are painted, each signed-in family\'s list is read once, and a changed list is named; rerun with --frames <dir> and read the frames'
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
const text = (grid: Grid): string => grid.map(row => row.map(cell => cell.c ?? ' ').join('').trimEnd()).join('\n')
const flat = (frame: string): string => frame.replace(/\s+/g, ' ')
const model = (id: string, display_name: string, priority: number) => ({ id, display_name, priority, visibility: 'public', supported_in_api: true, supported_reasoning_levels: ['low', 'medium', 'high'], default_reasoning_level: 'medium', context_window: 400_000, input_modalities: ['text', 'image'] })
const ROWS = [model('gpt-6-astra', 'GPT-6 Astra', 1), model('gpt-5.6-sol', 'GPT-5.6 Sol', 2), model('gpt-5.6-terra', 'GPT-5.6 Terra', 3), model('gpt-5.6-luna', 'GPT-5.6 Luna', 4)]
console.log(`bundle ${DIST}\nscratch ${SCRATCH}`)

const reads: { at: number; rows: number }[] = []
const server = createServer((req, res) => {
  req.on('data', () => {})
  req.on('end', () => {
    const url = (req.url ?? '').split('?')[0] ?? ''
    res.writeHead(req.method === 'GET' && url.endsWith('/models') ? 200 : 404, { 'content-type': 'application/json' })
    if (res.statusCode !== 200) {
      res.end('{}')
      return
    }
    const rows = 2 + (reads.length % 3)
    reads.push({ at: Date.now(), rows })
    res.end(JSON.stringify({ data: ROWS.slice(0, rows) }))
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
  check('the account signs in with the product\'s own command', signedIn.includes('Live catalogue: '), signedIn.trim())
  const out = join(home, 'grid.json')
  const cfg = join(home, 'cfg.json')
  const CHANGED = 'GPT — the live list changed'
  const closed = (still: string): string => `\\A(?![\\s\\S]*Mercury · model)[\\s\\S]*${still}`
  const PICKERS = [
    { label: 'the landing picker (m)', mark: 'landing-picker', open: 2 },
    { label: 'the /model popup', mark: 'popup', open: 5 },
    { label: 'the session picker on the board (m)', mark: 'session-picker', open: 8 },
  ]
  const sends = [
    { requireAwait: true, awaitText: 'New Session', minTick: 3, awaitSettleTicks: 3, data: '' },
    { requireAwait: true, awaitText: 'm to select model-default', awaitSettleTicks: 2, data: '' },
    { requireAwait: true, awaitText: 'New Session', awaitSettleTicks: 2, data: 'm' },
    { requireAwait: true, awaitText: CHANGED, awaitSettleTicks: 3, data: '\x1b', mark: 'landing-picker' },
    { requireAwait: true, awaitText: 'New Session', awaitPattern: closed('New Session'), awaitSettleTicks: 3, data: '\r' },
    { requireAwait: true, awaitText: '← back', minTick: 15, awaitSettleTicks: 3, data: '/model\r' },
    { requireAwait: true, awaitText: CHANGED, awaitSettleTicks: 3, data: '\x1b', mark: 'popup' },
    { requireAwait: true, awaitText: '← back', awaitPattern: closed('← back'), awaitSettleTicks: 3, data: '\x1b[1;2D' },
    { requireAwait: true, awaitText: '+ new · n', awaitSettleTicks: 4, data: 'm' },
    { requireAwait: true, awaitText: CHANGED, awaitSettleTicks: 3, data: '\x1b', mark: 'session-picker' },
    { requireAwait: true, awaitText: 'sessions', awaitPattern: closed('sessions'), awaitSettleTicks: 3, data: '', mark: 'end' },
  ]
  writeFileSync(cfg, JSON.stringify({ argv: [NODE, DIST], cwd, cols: 120, rows: 40, total: 600, stableTicks: 4, sends, out }))
  const status = await new Promise<number>((resolveCapture, reject) => {
    execFile(driver.python, [captureEngineEntry(driver, ROOT), cfg], { env, cwd, timeout: vshotBudgetMs(240_000) }, (error, _stdout, stderr) => {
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
  if (FRAMES) {
    for (const picker of PICKERS) writeFileSync(join(FRAMES, `${picker.mark}.txt`), `${frame(picker.mark)}\n`)
    writeFileSync(join(FRAMES, 'reads.json'), JSON.stringify({ reads, receipts: payload.sendReceipts }, null, 2))
  }
  check('the drive reached every state', status === 0 && payload.sendReceipts?.length === sends.length, `${payload.sendReceipts?.length}/${sends.length}; ${payload.endReason}`)
  for (const picker of PICKERS) {
    const shown = frame(picker.mark)
    const opened = payload.sendReceipts?.[picker.open]?.ts ?? Infinity
    const shut = payload.sendReceipts?.[picker.open + 1]?.ts ?? -Infinity
    const during = reads.filter(read => read.at >= opened && read.at <= shut)
    const live = during.at(-1)?.rows ?? 0
    check(`${picker.label} reads the signed-in account's list once as it opens`, during.length === 1, `${during.length} reads while it was open; all ${JSON.stringify(reads)}; receipts ${JSON.stringify(payload.sendReceipts)}`)
    check(`${picker.label} shows the rows of the list it just read and names the change`, shown.includes(CHANGED) && new RegExp(`OPENAI · API key · \\S+ · ${live} live`).test(shown) && ROWS.slice(0, live).every(row => new RegExp(`${row.display_name.replace('.', '\\.')}\\s{2,}${row.id.replace('.', '\\.')}\\s{2,}(?:current\\s{2,})?400k ctx`).test(shown)), flat(shown).slice(0, 900))
  }
} finally {
  server.closeAllConnections()
  await new Promise<void>(closed => server.close(() => closed()))
}
console.log(`${checks} checks, ${failures} failures; world kept at ${SCRATCH}`)
process.exit(failures === 0 ? 0 : 1)
