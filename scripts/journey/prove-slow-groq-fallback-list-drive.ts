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
const SCRATCH = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), arg('--scratch-prefix') ?? 'groq-fallback-')))
const vendoredNode = join(dirname(DIST), 'vendor/node', process.platform === 'win32' ? 'node.exe' : 'bin/node')
const NODE = existsSync(vendoredNode) ? vendoredNode : 'node'
const driver = resolveCaptureDriver()
if (driver.kind === 'unavailable') throw new Error(driver.remedy)
if (!existsSync(DIST)) throw new Error(`Build missing: ${DIST}`)
if (FRAMES) mkdirSync(FRAMES, { recursive: true })
const HINT = 'the Groq rows offered when the live list cannot be read are the pins Groq still serves to every plan; a model shut down for the free and developer plans is offered only where the account\'s own list names it: read GROQ_UNLISTED_PINS in src/models/facts/pins/groqPins.ts and groqCatalogueRows in src/models/roads/groq/groqCatalogue.ts; rerun with --frames <dir> and read the frames'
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
const STANDING = 'openai/gpt-oss-120b'
const SHUT = 'llama-3.3-70b-versatile'
console.log(`bundle ${DIST}\nscratch ${SCRATCH}`)

let listed = false
const server = createServer((req, res) => {
  req.on('data', () => {})
  req.on('end', () => {
    const url = (req.url ?? '').split('?')[0] ?? ''
    if (req.method === 'GET' && url.endsWith('/models') && listed) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [STANDING, SHUT].map(id => ({ id, object: 'model', created: 1_780_000_000, owned_by: 'fixture', active: true, context_window: 131_072 })) }))
      return
    }
    res.writeHead(503, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'the stand-in holds no list' } }))
  })
})
await new Promise<void>(listening => server.listen(0, '127.0.0.1', listening))
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`

try {
  for (const world of [{ name: 'the list cannot be read', listed: false }, { name: 'the account\'s own list names the model', listed: true }]) {
    listed = world.listed
    const home = join(SCRATCH, world.listed ? 'home-listed' : 'home-unread')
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
      GROQ_API_KEY: 'proof-key-groq-not-real', MERCURY_GROQ_API_BASE: `${base}/openai/v1`,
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
      { requireAwait: true, awaitText: '← back', minTick: 15, awaitSettleTicks: 3, data: `/model groq/${SHUT}\r` },
      { requireAwait: true, awaitText: 'Mercury · model', awaitPattern: '\\d+ of \\d+ match', awaitSettleTicks: 4, data: '', mark: 'asked' },
    ]
    writeFileSync(cfg, JSON.stringify({ argv: [NODE, DIST, '--model', `groq/${STANDING}`], cwd, cols: 120, rows: 40, total: 450, stableTicks: 4, sends, out }))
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
    const asked = text(payload.marks?.find(mark => mark.label === 'asked')?.grid ?? payload.grid)
    if (FRAMES) writeFileSync(join(FRAMES, `${world.listed ? 'listed' : 'unread'}-asked.txt`), `${asked}\n`)
    check(`${world.name}: the drive reached every state`, status === 0 && payload.sendReceipts?.length === sends.length, `${payload.sendReceipts?.length}/${sends.length}; ${payload.endReason}`)
    const offered = /Llama 3\.3 70B\s{2,}groq\/llama-3\.3-70b-versatile/.test(asked)
    if (world.listed) check(`${world.name}: the picker offers it`, offered && /GROQ · API key · \S+ · 1 of 2/.test(asked), flat(asked).slice(0, 700))
    else check(`${world.name}: the picker does not offer the model shut down for the free and developer plans`, !offered && asked.includes('0 of ') && asked.includes('names no listed model'), flat(asked).slice(0, 700))
  }
} finally {
  server.closeAllConnections()
  await new Promise<void>(closed => server.close(() => closed()))
}
console.log(`${checks} checks, ${failures} failures; world kept at ${SCRATCH}`)
process.exit(failures === 0 ? 0 : 1)
