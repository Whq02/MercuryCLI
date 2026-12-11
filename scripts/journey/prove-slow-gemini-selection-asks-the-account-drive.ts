#!/usr/bin/env bun
import { execFile } from 'node:child_process'
import { webcrypto } from 'node:crypto'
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
const SCRATCH = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), arg('--scratch-prefix') ?? 'gemini-selection-')))
const vendoredNode = join(dirname(DIST), 'vendor/node', process.platform === 'win32' ? 'node.exe' : 'bin/node')
const NODE = existsSync(vendoredNode) ? vendoredNode : 'node'
const driver = resolveCaptureDriver()
if (driver.kind === 'unavailable') throw new Error(driver.remedy)
if (!existsSync(DIST)) throw new Error(`Build missing: ${DIST}`)
if (FRAMES) mkdirSync(FRAMES, { recursive: true })
const HINT = 'a typed Gemini model is asked of the list the signed-in Gemini account serves, as the first turn will be: read validateGeminiModel in src/models/roads/validate-model/credentials.ts; rerun with --frames <dir> and read the frames'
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
const sse = (body: unknown): string => `data: ${JSON.stringify(body)}\n\n`
const SERVED = 'gemini-2.5-flash'
console.log(`bundle ${DIST}\nscratch ${SCRATCH}`)

const turns: string[] = []
const server = createServer((req, res) => {
  req.on('data', () => {})
  req.on('end', () => {
    const url = (req.url ?? '').split('?')[0] ?? ''
    if (req.method === 'GET' && url.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ models: [{ name: `models/${SERVED}`, displayName: 'Gemini 2.5 Flash', inputTokenLimit: 1_048_576, outputTokenLimit: 65_536, supportedGenerationMethods: ['generateContent'] }] }))
      return
    }
    const asked = /\/models\/([^/:]+):streamGenerateContent$/.exec(url)?.[1]
    if (req.method === 'POST' && asked !== undefined) {
      turns.push(asked)
      if (asked !== SERVED) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { code: 404, message: `models/${asked} is not found for API version v1beta, or is not supported for generateContent.`, status: 'NOT_FOUND' } }))
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(sse({ candidates: [{ index: 0, content: { role: 'model', parts: [{ text: `${asked} answers from the stand-in` }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 4 } }))
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{}')
  })
})
await new Promise<void>(listening => server.listen(0, '127.0.0.1', listening))
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`

type World = { name: string; account: string; boot: string; stays: RegExp; turn: boolean; sign: (home: string, env: NodeJS.ProcessEnv) => Promise<void> }
const WORLDS: World[] = [
  {
    name: 'a Gemini API key',
    account: 'Gemini API key (GEMINI_API_KEY env)',
    boot: SERVED,
    stays: /ready · Gemini 2\.5 Flash/,
    turn: true,
    sign: async (_home, env) => {
      env.GEMINI_API_KEY = 'AIza-fixture-0000000000000000000000'
    },
  },
  {
    name: 'the Google AI Ultra plan',
    account: 'Google AI Ultra plan',
    boot: 'gemini-4-neon',
    stays: /ready · Gemini 4 Neon/,
    turn: false,
    sign: async (home, env) => {
      const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
      const { kty, crv, x, y, d } = await webcrypto.subtle.exportKey('jwk', pair.privateKey)
      writeFileSync(join(home, '.gemini-auth.json'), JSON.stringify({ version: 1, preferredSource: 'ai-plan', aiPlan: { tokens: { accessToken: 'fixture-access', refreshToken: 'fixture-refresh', accessTokenExpiresAtMs: Date.now() + 86_400_000 }, subject: 'subject-fixture', email: 'sam@example.test', clientId: 'fixture-client', dpopKey: { kty, crv, x, y, d } } }), { mode: 0o600 })
      env.MERCURY_GEMINI_AI_PLAN_CLIENT_ID = 'fixture-client'
    },
  },
]

try {
  for (const [index, world] of WORLDS.entries()) {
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
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
      MERCURY_GEMINI_API_BASE: `${base}/gemini/v1beta`, MERCURY_GEMINI_OAUTH_AUTH_BASE: 'http://127.0.0.1:9', MERCURY_GEMINI_OAUTH_TOKEN_BASE: 'http://127.0.0.1:9',
      MERCURY_DAEMON_DIR: join(home, 'daemon'),
      MERCURY_HOME: join(home, 'proof-home'),
      MERCURY_HEALTH_STATE_DIR: join(home, 'health-state'), MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_BOOT_PREFLIGHT: '0', MERCURY_LIVE_GLYPHS: '0', MERCURY_LIVE_CLOCK: '0',
      MERCURY_CRITTER_GAZE: '0', MERCURY_CRITTER_IDLE: '0', MERCURY_CRITTER_SLEEP: '0',
      MERCURY_TURN_RECEIPT: '0', MERCURY_VERIFY_EVIDENCE: '0',
      MERCURY_TERMINAL_TITLE: '0', MERCURY_UPDATE_NOTICE: '0', MERCURY_OPERATOR: 'sam',
      MERCURY_CAP_FAILOVER: '0',
    }
    await world.sign(home, env)
    const out = join(home, 'grid.json')
    const cfg = join(home, 'cfg.json')
    const sends = [
      { requireAwait: true, awaitText: 'New Session', minTick: 3, awaitSettleTicks: 2, data: '\r' },
      { requireAwait: true, awaitText: '← back', minTick: 15, awaitSettleTicks: 3, data: '/model gemini\r', mark: 'born' },
      { requireAwait: true, awaitText: 'ready', awaitPattern: 'Model set to gemini|is not served by your', awaitSettleTicks: 4, data: world.turn ? 'say hello\r' : '', mark: 'asked' },
      ...(world.turn ? [{ requireAwait: true, awaitText: 'say hello', awaitPattern: 'answers from the stand-in|API Error', awaitSettleTicks: 4, data: '', mark: 'turn' }] : []),
    ]
    writeFileSync(cfg, JSON.stringify({ argv: [NODE, DIST, '--model', world.boot], cwd, cols: 120, rows: 40, total: 450, stableTicks: 4, sends, out }))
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
    const born = frame('born')
    const asked = frame('asked')
    if (FRAMES) for (const label of ['born', 'asked', 'turn']) writeFileSync(join(FRAMES, `${index}-${label}.txt`), `${frame(label)}\n`)
    check(`${world.name}: the drive reached every state`, status === 0 && payload.sendReceipts?.length === sends.length, `${payload.sendReceipts?.length}/${sends.length}; ${payload.endReason}`)
    check(`${world.name}: the session starts on a model the account serves`, world.stays.test(born), flat(born).slice(-300))
    check(`${world.name}: the family word is refused with the account that does not serve it`, asked.includes(`Model "gemini" is not served by your ${world.account}`) && !asked.includes('Model set to gemini'), flat(asked).slice(-420))
    check(`${world.name}: the session stays on the model it had`, world.stays.test(asked) && !/ready · gemini\s/.test(asked))
    if (world.turn) {
      const turn = frame('turn')
      check(`${world.name}: the next turn is answered and nothing was sent for the refused word`, turn.includes(`${SERVED} answers from the stand-in`) && !turn.includes('API Error') && turns.every(asked => asked === SERVED), `${flat(turn).slice(-420)} | sent for: ${turns.join(', ')}`)
    }
  }
} finally {
  server.closeAllConnections()
  await new Promise<void>(closed => server.close(() => closed()))
}
console.log(`${checks} checks, ${failures} failures; world kept at ${SCRATCH}`)
process.exit(failures === 0 ? 0 : 1)
