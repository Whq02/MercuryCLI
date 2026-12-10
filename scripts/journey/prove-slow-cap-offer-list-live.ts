#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { posixCaptureDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { TITLE_ASK_MARK } from '../lib/fixtureApi.ts'

const driver = posixCaptureDriverOrSkip('cap-offer-list-live')

const REPO = path.resolve(import.meta.dir, '../..')
const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(name)
  return at < 0 ? undefined : process.argv[at + 1]
}
const DIST = path.resolve(arg('--dist') ?? path.join(REPO, 'dist/mercury.mjs'))
const VENDORED_NODE = path.join(path.dirname(DIST), 'vendor/node', process.platform === 'win32' ? 'node.exe' : path.join('bin', 'node'))
const NODE = existsSync(VENDORED_NODE) ? VENDORED_NODE : 'node'
const ONLY = new Set((arg('--only') ?? 'list,pool,wire,xai,meta').split(','))
const FRAMES = arg('--frames')
const SIZES = (arg('--sizes') ?? '80x14,120x40').split(',').map(size => size.split('x').map(Number) as [number, number])
const VSHOT = path.join(REPO, 'scripts/ui/vshot.py')

let failures = 0
let checks = 0
const CARD_HINT = 'where to look: the card and its guide words are drawn by src/screen/composer/CapOfferCard.tsx, the row usage words by capUsageWords in src/models/roads/capFailover.ts, the refusal wire by scripts/journey/cap-offer-fixture-server.ts; rebuild dist with bun run build.ts after a source change, and read the kept world under [forensics] at the end'
const check = (label: string, ok: boolean, detail = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}${!ok ? ` — ${CARD_HINT}` : ''}`)
}
const section = (t: string): void => {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}

if (!existsSync(DIST)) {
  console.log(`FAIL ${DIST} missing — run \`bun run build.ts\` first, or name a bundle with --dist (the drive proves the BUILT binary)`)
  process.exit(1)
}
if (FRAMES !== undefined) mkdirSync(FRAMES, { recursive: true })

const ZAI_REPLY = 'glm picked up the handoff'
const DEEPSEEK_REPLY = 'deepseek picked up the handoff'
const FABLE_REPLY = 'fable picked up the handoff'
const REFUSAL_WORDS = "Anthropic says this account's"
const GPT_REPLY = 'sol answers from the fixture'
const GPT_REPLY_AGAIN = 'sol answers again from the fixture'
const ZAI_ROW = 'glm-5.3'
const DEEPSEEK_ROW = 'deepseek-v4-pro'
const FABLE_52 = 'claude-fable-5-2'
const OPENAI_OFFER_TITLE = 'OpenAI usage window'
const ANTHROPIC_OFFER_TITLE = 'Anthropic usage window'

const ROOT_TMP = path.join(realpathSync(tmpdir()), `mercury-capoffer-list-${process.pid}`)
rmSync(ROOT_TMP, { recursive: true, force: true })
const PROBE_KEY = 'sk-ant-capoffer-list-probe-key'

function seedWorld(name: string, opts: { openaiSubscription: boolean; claudeSubscription: boolean; anthropicKeyApproved: boolean }): { home: string; cwd: string } {
  const home = path.join(ROOT_TMP, name)
  const cwd = path.join(home, 'fixture-repo')
  mkdirSync(cwd, { recursive: true })
  writeFileSync(
    path.join(home, '.mercury.json'),
    JSON.stringify({
      hasCompletedOnboarding: true,
      showCritter: true,
      lastOnboardingVersion: '99.0.0',
      numStartups: 10,
      theme: 'dark',
      projects: { [cwd]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
      ...(opts.anthropicKeyApproved ? { customApiKeyResponses: { approved: [PROBE_KEY.slice(-20)], rejected: [] } } : {}),
    }),
  )
  writeFileSync(path.join(home, 'settings.json'), JSON.stringify({}))
  if (opts.openaiSubscription) {
    writeFileSync(
      path.join(home, '.openai-auth.json'),
      JSON.stringify({
        version: 1,
        tokens: {
          idToken: 'fixture-id-token',
          accessToken: 'fixture-access-token',
          refreshToken: 'fixture-refresh-token',
          accountId: 'acct_fixture',
          planType: 'plus',
          email: 'sam@example.test',
          accessTokenExpiresAtMs: Date.now() + 24 * 3600_000,
        },
      }),
    )
  }
  if (opts.claudeSubscription) {
    writeFileSync(
      path.join(home, '.credentials.json'),
      JSON.stringify({
        claudeAiOauth: {
          accessToken: 'fixture-claude-access-token',
          refreshToken: 'fixture-claude-refresh-token',
          expiresAt: Date.now() + 24 * 3600_000,
          scopes: ['user:inference', 'user:profile'],
          subscriptionType: 'max',
          rateLimitTier: 'default_claude_max_20x',
        },
      }),
    )
  }
  writeFileSync(path.join(cwd, 'README.md'), '# cap offer list drive fixture\n')
  return { home, cwd }
}

const captureFile = path.join(ROOT_TMP, 'wire-captures.jsonl')
mkdirSync(ROOT_TMP, { recursive: true })
writeFileSync(captureFile, '')
const fixture = spawn('node', [path.join(import.meta.dir, 'cap-offer-fixture-server.ts'), captureFile], {
  stdio: ['ignore', 'pipe', 'pipe'],
})
const port = await new Promise<number>((resolve, reject) => {
  const killer = setTimeout(() => reject(new Error('fixture server never printed PORT')), 15_000)
  let buffer = ''
  fixture.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    const m = /PORT (\d+)/.exec(buffer)
    if (m) {
      clearTimeout(killer)
      resolve(Number(m[1]))
    }
  })
  fixture.on('exit', code => reject(new Error(`fixture server exited early (${code})`)))
}).catch(err => {
  console.log(`FAIL ${String(err)}`)
  process.exit(1)
})
const base = `http://127.0.0.1:${port}`

const reap = (): void => {
  try {
    fixture.kill('SIGTERM')
  } catch {
  }
  if (failures === 0) {
    try {
      rmSync(ROOT_TMP, { recursive: true, force: true })
    } catch {
    }
  } else {
    console.log(`[forensics] worlds kept: ${ROOT_TMP}`)
  }
}
process.on('exit', reap)

console.log('============================================================')
console.log(' cap offer LIST + BINDING POOL + WIRE ROAD — the real binary, loopback lanes')
console.log('============================================================')
console.log(` bundle ${DIST}`)

type Send = { atTick?: number; minTick?: number; afterPrevTicks?: number; requireAwait?: boolean; awaitText?: string; awaitPattern?: string; awaitSettleTicks?: number; data: string; mark?: string }
type Mark = { label: string; atTick: number; grid: Array<Array<{ c: string }>> }
type Payload = { grid: Array<Array<{ c: string }>>; sendReceipts?: Array<{ atTick?: number; ts?: number }>; marks?: Mark[]; endReason?: string }
type Capture = { kind: string; method?: string; url?: string; body?: Record<string, unknown>; at: number }
const isMainTurn = (c: Capture, ask: string): boolean => {
  const body = JSON.stringify(c.body ?? {})
  return body.includes(ask) && !body.includes(TITLE_ASK_MARK)
}

const gridText = (grid: Array<Array<{ c: string }>>): string => grid.map(r => r.map(c => c.c || ' ').join('')).join('\n')
const lines = (text: string): string[] => text.split('\n')

function baseEnv(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    MERCURY_CONFIG_DIR: home,
    MERCURY_CREDENTIAL_STORE: 'file',
    ANTHROPIC_BASE_URL: base,
    MERCURY_OPENAI_CHATGPT_BASE: `${base}/chatgpt`,
    MERCURY_OPENAI_API_BASE: `${base}/openai/v1`,
    MERCURY_OPENAI_AUTH_BASE: 'http://127.0.0.1:9',
    MERCURY_ANTHROPIC_OAUTH_BASE: 'http://127.0.0.1:9',
    ZAI_API_KEY: 'zai-fixture-key',
    MERCURY_ZAI_API_BASE: `${base}/zai/api/paas/v4`,
    DEEPSEEK_API_KEY: 'sk-deepseek-fixture-key',
    MERCURY_DEEPSEEK_API_BASE: `${base}/deepseek`,
    MERCURY_MOCK_LIMITS: '1',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_BOOT_PREFLIGHT: '0',
    MERCURY_LIVE_GLYPHS: '0',
    MERCURY_LIVE_CLOCK: '0',
    MERCURY_CRITTER_GAZE: '0',
    MERCURY_CRITTER_IDLE: '0',
    MERCURY_CRITTER_SLEEP: '0',
    MERCURY_OPERATOR: 'sam',
    MERCURY_TURN_RECEIPT: '0',
    MERCURY_VERIFY_EVIDENCE: '0',
    MERCURY_HEALTH_STATE_DIR: path.join(home, 'health-state'),
    MERCURY_DAEMON_DIR: path.join(home, 'daemon'),
    MERCURY_HOME: path.join(home, 'proof-home'),
  }
  delete env.NODE_ENV
  delete env.ANTHROPIC_AUTH_TOKEN
  delete env.ANTHROPIC_API_KEY
  delete env.OPENAI_API_KEY
  delete env.XAI_API_KEY
  delete env.XAI_MANAGEMENT_API_KEY
  delete env.MODEL_API_KEY
  delete env.META_API_KEY
  delete env.MOONSHOT_API_KEY
  delete env.MERCURY_CAP_FAILOVER
  delete env.MERCURY_MOCK_USAGE_PAYLOAD
  return env
}

function readCaptures(): Capture[] {
  return readFileSync(captureFile, 'utf8')
    .split('\n')
    .filter(l => l.trim() !== '')
    .map(l => JSON.parse(l) as Capture)
}

function drive(name: string, world: { home: string; cwd: string }, env: NodeJS.ProcessEnv, model: string, sends: Send[], total: number, size: [number, number] = [110, 34]): { payload: Payload | null; wire: Capture[]; status: number | null } {
  const before = readCaptures().length
  const out = path.join(world.home, `grid-${name}.json`)
  const cfg = { argv: [NODE, DIST, '--model', model], cwd: world.cwd, sends, stableTicks: 4, total, cols: size[0], rows: size[1], out }
  const cfgPath = path.join(world.home, `cfg-${name}.json`)
  writeFileSync(cfgPath, JSON.stringify(cfg))
  const res = spawnSync(driver.python, [VSHOT, cfgPath], { encoding: 'utf-8', timeout: vshotBudgetMs(total * 200 + 30_000), cwd: world.cwd, env })
  const payload = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as Payload) : null
  return { payload, wire: readCaptures().slice(before), status: res.status }
}
const markGrid = (payload: Payload | null, label: string): string => {
  const mark = payload?.marks?.find(m => m.label === label)
  return mark ? gridText(mark.grid) : ''
}
const receiptTick = (payload: Payload | null, index: number): number => payload?.sendReceipts?.[index]?.atTick ?? -1
const tail = (text: string, n = 14): string => lines(text).slice(-n).join('\n')
const rowLine = (grid: string, family: string): string | undefined =>
  lines(grid).find(l => l.includes(` ${family} ⇄ `))

const listWorld = seedWorld('list', { openaiSubscription: true, claudeSubscription: true, anthropicKeyApproved: false })
const listEnv = {
  ...baseEnv(listWorld.home),
  ANTHROPIC_BASE_URL: `${base}/refused`,
  MERCURY_MOCK_USAGE_PAYLOAD: JSON.stringify({
    five_hour: { utilization: 12, resets_at: new Date(Date.now() + 3600_000).toISOString() },
    seven_day: { utilization: 100, resets_at: new Date(Date.now() + 5 * 86400_000).toISOString() },
  }),
}
const PROBE_GAP = 60
const list = ONLY.has('list') ? drive(
  'list',
  listWorld,
  listEnv,
  FABLE_52,
  [
    { requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 3, awaitSettleTicks: 2, data: '\r' },
    { requireAwait: true, awaitText: '? for shortcuts', minTick: 20, data: 'hello fable\r', mark: 'ready' },
    { requireAwait: true, awaitText: ANTHROPIC_OFFER_TITLE, minTick: 6, awaitSettleTicks: 4, data: '\x1b', mark: 'home-offer' },
    { requireAwait: true, awaitText: '? for shortcuts', minTick: 4, awaitSettleTicks: 3, data: '/model gpt-5.6-sol\r', mark: 'after-esc' },
    { requireAwait: true, awaitText: 'GPT-5.6 Sol ·', minTick: 6, awaitSettleTicks: 3, data: '/usage\r', mark: 'usage' },
    { afterPrevTicks: 15, data: '\x1b', mark: 'usage-close' },
    { requireAwait: true, awaitText: '? for shortcuts', minTick: 6, awaitSettleTicks: 3, data: 'hello sol\r' },
    { requireAwait: true, awaitText: OPENAI_OFFER_TITLE, minTick: 12, awaitSettleTicks: 4, data: '\x1b[B', mark: 'list' },
    { requireAwait: true, awaitText: OPENAI_OFFER_TITLE, minTick: 4, awaitSettleTicks: 2, data: '\x1b[B', mark: 'down1' },
    { requireAwait: true, awaitText: OPENAI_OFFER_TITLE, minTick: 4, awaitSettleTicks: 2, data: '\r', mark: 'down2' },
    { requireAwait: true, awaitText: OPENAI_OFFER_TITLE, minTick: 4, awaitSettleTicks: 3, data: '\x1b[A', mark: 'inert' },
    { requireAwait: true, awaitText: OPENAI_OFFER_TITLE, minTick: 4, awaitSettleTicks: 2, data: '\r', mark: 'up1' },
    { requireAwait: true, awaitText: 'Set model to', minTick: 6, awaitSettleTicks: 2, data: '', mark: 'preview' },
    { requireAwait: true, awaitText: 'Set model to', minTick: 8, awaitSettleTicks: 2, data: 'pick up from gpt pls\r', mark: 'settled' },
    { afterPrevTicks: PROBE_GAP, awaitText: OPENAI_OFFER_TITLE, data: '', mark: 'probe' },
  ],
  1200,
) : null
if (list !== null) {
  const p = list.payload
  const wire = list.wire
  const finalGrid = p ? gridText(p.grid) : ''
  section("L0 — the Anthropic lane's own wire refused the Fable turn; its card rose, esc left it, the seat moved to GPT")
  const refused = wire.filter(c => c.kind === 'anthropic-refused' && isMainTurn(c, 'hello fable'))
  check('the fixture refused the Fable turn once, the spent weekly window in its headers', refused.length === 1, `kinds=${wire.map(c => c.kind).join(',')}`)
  check('the Anthropic card rose on the refusal', markGrid(p, 'home-offer').includes(ANTHROPIC_OFFER_TITLE), `status=${list.status} endReason=${p?.endReason ?? '?'}\n${tail(markGrid(p, 'home-offer'))}`)
  check("the seat moved to gpt-5.6-sol (the strip's model chip names it)", markGrid(p, 'usage').includes('GPT-5.6 Sol ·'), tail(markGrid(p, 'usage'), 8))
  section('L1 — the offer lists every other signed-in family, the at-cap lane last and marked')
  const listGrid = markGrid(p, 'list')
  check('the offer card stood when the first ↓ was sent', listGrid.includes(OPENAI_OFFER_TITLE), `status=${list.status} endReason=${p?.endReason ?? '?'}\n${tail(listGrid)}`)
  const zaiLine = rowLine(listGrid, 'Z.AI')
  const deepseekLine = rowLine(listGrid, 'DeepSeek')
  const anthropicLine = rowLine(listGrid, 'Anthropic')
  check('three rows: Z.AI, DeepSeek and Anthropic', zaiLine !== undefined && deepseekLine !== undefined && anthropicLine !== undefined, tail(listGrid))
  const order = ['Z.AI', 'DeepSeek', 'Anthropic'].map(f => lines(listGrid).findIndex(l => l.includes(` ${f} ⇄ `)))
  check('the rows keep the sign-in order with the at-cap lane LAST', order[0] < order[1] && order[1] < order[2], JSON.stringify(order))
  check(`each row names the exact landing row (${ZAI_ROW} · ${DEEPSEEK_ROW} · ${FABLE_52})`, (zaiLine ?? '').includes(ZAI_ROW) && (deepseekLine ?? '').includes(DEEPSEEK_ROW) && (anthropicLine ?? '').includes(FABLE_52))
  check("the key lanes report no usage ('no usage read'); the capped lane is marked at its cap", (zaiLine ?? '').includes('no usage read') && (deepseekLine ?? '').includes('no usage read') && (anthropicLine ?? '').includes('at its cap'))
  check('the default highlight is the first row (Z.AI), the subtitle its landing row', (zaiLine ?? '').includes('▸') && !(deepseekLine ?? '').includes('▸') && listGrid.includes(`⇄ ${ZAI_ROW}`))
  check('the guide says ↑↓ choose beside the one true enter line', listGrid.includes('↑↓ choose') && listGrid.includes('enter opens the transition preview'))

  section('L2 — ↓ moves the highlight on the real card')
  const down1 = markGrid(p, 'down1')
  check('after one ↓ the cursor sits on DeepSeek and the subtitle names its row', (rowLine(down1, 'DeepSeek') ?? '').includes('▸') && !(rowLine(down1, 'Z.AI') ?? '').includes('▸') && down1.includes(`⇄ ${DEEPSEEK_ROW}`), tail(down1))

  section('L3 — the at-cap row: enter never advertised, ↵ inert')
  const down2 = markGrid(p, 'down2')
  check('after two ↓ the cursor sits on the at-cap Anthropic row', (rowLine(down2, 'Anthropic') ?? '').includes('▸'), tail(down2))
  check('the guide there never names enter; the lane is said not usable', !down2.includes('enter opens') && down2.includes('dismisses') && down2.includes('not usable right now'))
  const inert = markGrid(p, 'inert')
  check('↵ on the at-cap row is INERT — the card still stands, no preview opened', inert.includes(OPENAI_OFFER_TITLE) && !inert.includes('Model switch preview'), tail(inert))

  section('L4 — ↑ to a usable row; ↵ settles the highlighted row with lossless history')
  const up1 = markGrid(p, 'up1')
  check('after ↑ the cursor is back on DeepSeek', (rowLine(up1, 'DeepSeek') ?? '').includes('▸'), tail(up1))
  const preview = markGrid(p, 'preview')
  check('the refusal-only history settles directly on the highlighted DeepSeek row, not the first', preview.includes('Set model to') && !preview.includes('Model switch preview') && (preview.includes('DeepSeek') || preview.includes(DEEPSEEK_ROW)) && !preview.includes(ZAI_ROW), tail(preview))
  const settledTick = receiptTick(p, 13)
  check('the settlement receipt painted (the pickup send fired on its await)', settledTick > 0, `pickup send at tick ${settledTick}; endReason=${p?.endReason ?? '?'}`)
  const settled = markGrid(p, 'settled')
  check('the receipt names the chosen row', settled.includes('Set model to') && (settled.includes('DeepSeek') || settled.includes(DEEPSEEK_ROW)), tail(settled, 8))
  const deepseekCalls = wire.filter(c => c.kind === 'deepseek')
  const main = deepseekCalls.find(c => JSON.stringify(c.body ?? {}).includes('pick up from gpt pls'))
  check("the next turn DISPATCHED to the chosen lane's wire (DeepSeek), carrying the ask", main !== undefined, `deepseek=${deepseekCalls.length} kinds=${wire.map(c => c.kind).join(',')}`)
  check(`the switched request targets the exact chosen row (${DEEPSEEK_ROW})`, String(main?.body?.model ?? '').startsWith(DEEPSEEK_ROW), String(main?.body?.model))
  check('no MAIN turn reached the Z.AI or Anthropic wires (a utility probe is not a turn)', !wire.some(c => (c.kind === 'zai' || c.kind === 'anthropic' || c.kind === 'anthropic-refused') && JSON.stringify(c.body ?? {}).includes('pick up from gpt pls')))
  check('the switched reply painted', finalGrid.includes(DEEPSEEK_REPLY) || markGrid(p, 'probe').includes(DEEPSEEK_REPLY), tail(finalGrid, 10))

  section('L5 — the offer never re-paints after the settlement')
  const probeTick = receiptTick(p, 14)
  check('the no-repaint probe fired on its DEADLINE (the card never returned)', settledTick > 0 && probeTick >= settledTick + PROBE_GAP - 1, `probe at tick ${probeTick} (pickup at ${settledTick}, gap ${PROBE_GAP})`)
  check('no offer card on the final screen', !finalGrid.includes(OPENAI_OFFER_TITLE))
}

const poolWorld = seedWorld('pool', { openaiSubscription: false, claudeSubscription: true, anthropicKeyApproved: false })
const poolResetIso = new Date(Date.now() + (22 * 3600 + 51 * 60) * 1000).toISOString()
const poolEnv = {
  ...baseEnv(poolWorld.home),
  ANTHROPIC_BASE_URL: `${base}/refused`,
  MERCURY_MOCK_USAGE_PAYLOAD: JSON.stringify({
    five_hour: { utilization: 36, resets_at: new Date(Date.now() + 3600_000).toISOString() },
    seven_day: { utilization: 44, resets_at: new Date(Date.now() + 5 * 86400_000).toISOString() },
    seven_day_fable: { utilization: 100, resets_at: poolResetIso },
  }),
}
const pool = ONLY.has('pool') ? drive(
  'pool',
  poolWorld,
  poolEnv,
  FABLE_52,
  [
    { requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 3, awaitSettleTicks: 2, data: '\r' },
    { requireAwait: true, awaitText: '? for shortcuts', minTick: 20, data: 'hello fable\r', mark: 'observed' },
    { requireAwait: true, awaitText: ANTHROPIC_OFFER_TITLE, minTick: 6, awaitSettleTicks: 4, data: '\r', mark: 'pool-offer' },
    { requireAwait: true, awaitText: 'Set model to', minTick: 6, awaitSettleTicks: 2, data: 'pick up from fable pls\r', mark: 'settled' },
    { afterPrevTicks: PROBE_GAP, awaitText: ANTHROPIC_OFFER_TITLE, data: '', mark: 'probe' },
  ],
  900,
) : null
if (pool !== null) {
  const p = pool.payload
  const wire = pool.wire
  const finalGrid = p ? gridText(p.grid) : ''
  section('P1 — an explicit weekly rejection arms the offer beside the full Fable pool')
  const offerTick = receiptTick(p, 2)
  check("the Fable turn reached its wire once and was refused, the spent weekly window in the refusal's headers", wire.filter(c => c.kind === 'anthropic-refused' && isMainTurn(c, 'hello fable')).length === 1, `kinds=${wire.map(c => c.kind).join(',')}`)
  check("the offer fired from the rejected verdict the refusal carried", offerTick > 0, `offer send at tick ${offerTick}; status=${pool.status}; endReason=${p?.endReason ?? '?'}\n${tail(markGrid(p, 'observed'))}`)
  const offer = markGrid(p, 'pool-offer')
  check('the card stood when enter was sent', offer.includes(ANTHROPIC_OFFER_TITLE), tail(offer))
  check('the card names the rejected weekly window, not the full pool percentage', offer.includes('the Anthropic weekly limit is reached') && !offer.includes('weekly Fable'), tail(offer))
  check('the card lists the two key lanes with the Z.AI row highlighted first', (rowLine(offer, 'Z.AI') ?? '').includes('▸') && rowLine(offer, 'DeepSeek') !== undefined && offer.includes(`⇄ ${ZAI_ROW}`), tail(offer))

  section("P2 — ↵ settles on the highlighted row; the next turn dispatches to that lane's wire")
  const settled = markGrid(p, 'settled')
  check('the settlement receipt painted (a plain history needs no preview)', settled.includes('Set model to'), tail(settled, 8))
  const zaiCalls = wire.filter(c => c.kind === 'zai')
  const main = zaiCalls.find(c => JSON.stringify(c.body ?? {}).includes('pick up from fable pls'))
  check("the next turn DISPATCHED to the chosen lane's wire (Z.AI)", main !== undefined, `zai=${zaiCalls.length} kinds=${wire.map(c => c.kind).join(',')}`)
  check(`the switched request targets the exact chosen row (${ZAI_ROW})`, String(main?.body?.model ?? '').startsWith(ZAI_ROW), String(main?.body?.model))
  check('the pickup reached no Anthropic wire (the seat left after the refused turn; a utility probe is not a turn)', !wire.some(c => (c.kind === 'anthropic' || c.kind === 'anthropic-refused') && JSON.stringify(c.body ?? {}).includes('pick up from fable pls')))
  check('the switched reply painted', finalGrid.includes(ZAI_REPLY) || markGrid(p, 'probe').includes(ZAI_REPLY), tail(finalGrid, 10))
  const settledTick = receiptTick(p, 3)
  const probeTick = receiptTick(p, 4)
  check('the offer never re-paints after the settlement (the probe fired on its deadline)', settledTick > 0 && probeTick >= settledTick + PROBE_GAP - 1, `probe at tick ${probeTick} (pickup at ${settledTick}, gap ${PROBE_GAP})`)
  check('no false way-home card after the switch (the home window is read for the seat\'s own model)', !finalGrid.includes('window reset — return?') && !markGrid(p, 'probe').includes('window reset — return?'), tail(finalGrid, 10))
}

const wireWorld = ONLY.has('wire') || FRAMES !== undefined ? seedWorld('wire', { openaiSubscription: true, claudeSubscription: true, anthropicKeyApproved: false }) : null
const wireEnv = (home: string): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {
    ...baseEnv(home),
    ANTHROPIC_BASE_URL: `${base}/refused`,
    MERCURY_MOCK_USAGE_PAYLOAD: JSON.stringify({
      five_hour: { utilization: 12, resets_at: new Date(Date.now() + 3600_000).toISOString() },
      seven_day: { utilization: 40, resets_at: new Date(Date.now() + 5 * 86400_000).toISOString() },
    }),
  }
  delete env.MERCURY_MOCK_LIMITS
  return env
}
const wireSends = (ready: string): Send[] => [
  { requireAwait: true, awaitText: 'New Session', minTick: 3, awaitSettleTicks: 2, data: '\r' },
  { requireAwait: true, awaitText: ready, minTick: 20, awaitSettleTicks: 2, data: 'hello fable\r', mark: 'ready' },
]
const transcriptCarries = (home: string, text: string): boolean => {
  const walk = (dir: string): boolean => {
    let entries: string[]
    try {
      entries = readdirSync(dir)
    } catch {
      return false
    }
    for (const name of entries) {
      const p = path.join(dir, name)
      try {
        if (name.endsWith('.jsonl') && readFileSync(p, 'utf8').includes(text)) return true
        if (!name.includes('.') && walk(p)) return true
      } catch {
        continue
      }
    }
    return false
  }
  return walk(path.join(home, 'projects'))
}
const wire = wireWorld !== null && ONLY.has('wire')
  ? drive(
      'wire',
      wireWorld,
      wireEnv(wireWorld.home),
      FABLE_52,
      [
        ...wireSends('← back'),
        { requireAwait: true, awaitText: ANTHROPIC_OFFER_TITLE, minTick: 6, awaitSettleTicks: 4, data: '\x1b', mark: 'home-offer' },
        { requireAwait: true, awaitText: '? for shortcuts', minTick: 4, awaitSettleTicks: 3, data: '/model gpt-5.6-sol\r', mark: 'after-esc' },
        { afterPrevTicks: 45, awaitText: 'Model switch preview', minTick: 4, awaitSettleTicks: 2, data: '\r', mark: 'switch' },
        { requireAwait: true, awaitText: 'GPT-5.6 Sol ·', minTick: 4, awaitSettleTicks: 2, data: 'hello sol\r', mark: 'switched' },
        { requireAwait: true, awaitText: OPENAI_OFFER_TITLE, minTick: 12, awaitSettleTicks: 4, data: '\x1b[B', mark: 'list' },
        { requireAwait: true, awaitText: OPENAI_OFFER_TITLE, minTick: 4, awaitSettleTicks: 2, data: '\x1b[B', mark: 'down1' },
        { requireAwait: true, awaitText: OPENAI_OFFER_TITLE, minTick: 4, awaitSettleTicks: 2, data: '\r', mark: 'down2' },
        { requireAwait: true, awaitText: OPENAI_OFFER_TITLE, minTick: 4, awaitSettleTicks: 3, data: '\x1b', mark: 'inert' },
        { requireAwait: true, awaitText: '? for shortcuts', minTick: 4, awaitSettleTicks: 3, data: '', mark: 'end' },
      ],
      900,
    )
  : null
if (wire !== null) {
  const p = wire.payload
  const captured = wire.wire
  const finalGrid = p ? gridText(p.grid) : ''
  const kinds = captured.map(c => c.kind).join(',')
  section("W1 — the home lane's own wire refused a session turn with its cap in the headers, and the card rose from the runner's verdict")
  const refusedTurn = captured.filter(c => c.kind === 'anthropic-refused' && isMainTurn(c, 'hello fable'))
  check('the fixture refused the Anthropic turn on its own wire, the rejected verdict in the refusal\'s headers', refusedTurn.length === 1, `kinds=${kinds}`)
  check("the refusal landed in the session's transcript (no reply did)", transcriptCarries(wireWorld!.home, REFUSAL_WORDS) && !transcriptCarries(wireWorld!.home, FABLE_REPLY), `status=${wire.status} endReason=${p?.endReason ?? '?'}`)
  const homeOffer = markGrid(p, 'home-offer')
  check('the offer card rose after the turn — no seam typed, the wire alone spoke', homeOffer.includes(ANTHROPIC_OFFER_TITLE), `endReason=${p?.endReason ?? '?'}\n${tail(finalGrid)}`)
  check('the card states the reached weekly limit and its reset', homeOffer.includes('the Anthropic weekly limit is reached') && homeOffer.includes('refused until reset') && homeOffer.includes('resets '), tail(homeOffer))
  check('the card lists every other signed-in lane as the way out: the OpenAI subscription row first and highlighted (the most recent timed sign-in), the Z.AI and DeepSeek key lanes after it', (rowLine(homeOffer, 'OpenAI') ?? '').includes('▸') && rowLine(homeOffer, 'Z.AI') !== undefined && rowLine(homeOffer, 'DeepSeek') !== undefined, tail(homeOffer))

  section("W2 — esc leaves the card; the seat moves to the OpenAI row on the operator's word")
  const afterEsc = markGrid(p, 'after-esc')
  check('esc left the card and the composer is back', !afterEsc.includes(ANTHROPIC_OFFER_TITLE) && afterEsc.includes('? for shortcuts'), tail(afterEsc))
  const switched = markGrid(p, 'switched')
  check("the seat moved to gpt-5.6-sol (the strip's model chip names it)", switched.includes('GPT-5.6 Sol ·'), tail(switched, 8))

  section("W3 — the GPT turn's card lists the Anthropic lane at its cap, last and marked, from the same relayed verdict")
  const listGrid = markGrid(p, 'list')
  check('the OpenAI card stood when the first ↓ was sent', listGrid.includes(OPENAI_OFFER_TITLE), `endReason=${p?.endReason ?? '?'}\n${tail(finalGrid)}`)
  const zaiLine = rowLine(listGrid, 'Z.AI')
  const deepseekLine = rowLine(listGrid, 'DeepSeek')
  const anthropicLine = rowLine(listGrid, 'Anthropic')
  check('three rows: Z.AI, DeepSeek and Anthropic', zaiLine !== undefined && deepseekLine !== undefined && anthropicLine !== undefined, tail(listGrid))
  const order = ['Z.AI', 'DeepSeek', 'Anthropic'].map(f => lines(listGrid).findIndex(l => l.includes(` ${f} ⇄ `)))
  check('the at-cap lane is LAST', order[0]! >= 0 && order[1]! > order[0]! && order[2]! > order[1]!, JSON.stringify(order))
  check("the Anthropic row is marked at its cap on the weekly limit the wire named, with its reset", (anthropicLine ?? '').includes('at its cap') && (anthropicLine ?? '').includes('weekly limit') && (anthropicLine ?? '').includes('resets'), anthropicLine ?? '(no row)')
  check("the key lanes report no usage ('no usage read')", (zaiLine ?? '').includes('no usage read') && (deepseekLine ?? '').includes('no usage read'))

  section('W4 — the at-cap row: enter never advertised, ↵ inert, esc dismisses')
  const down2 = markGrid(p, 'down2')
  check('after two ↓ the cursor sits on the at-cap Anthropic row', (rowLine(down2, 'Anthropic') ?? '').includes('▸'), tail(down2))
  check('the guide there never names enter; the lane is said not usable', !down2.includes('enter opens') && down2.includes('dismisses') && down2.includes('not usable right now'), tail(down2))
  const inert = markGrid(p, 'inert')
  check('↵ on the at-cap row is INERT — the card still stands, no preview opened', inert.includes(OPENAI_OFFER_TITLE) && !inert.includes('Model switch preview'), tail(inert))
  const end = markGrid(p, 'end')
  check('esc dismissed the card and the composer is back', !end.includes(OPENAI_OFFER_TITLE) && end.includes('? for shortcuts'), tail(end))

  section('W5 — the wire: one Anthropic turn refused on its own wire, the GPT turn on the Responses wire, nothing else on the Anthropic wire')
  check('exactly one MAIN Anthropic turn reached the wire, the refused one', refusedTurn.length === 1 && !captured.some(c => c.kind === 'anthropic' && isMainTurn(c, 'hello fable')), `kinds=${kinds}`)
  const gptWall = [finalGrid, end].some(grid => grid.includes('The next request goes to OpenAI again'))
  check('the GPT turn reached Responses and its explicit provider wall painted', captured.some(c => c.kind === 'openai' && isMainTurn(c, 'hello sol')) && gptWall && transcriptCarries(wireWorld!.home, 'openai-usage_limit_reached'), `kinds=${kinds}\n${tail(end, 8)}`)
  check('no request after the switch reached the Anthropic wires', !captured.some(c => (c.kind === 'anthropic' || c.kind === 'anthropic-refused') && isMainTurn(c, 'hello sol')), `kinds=${kinds}`)
}

for (const lane of [
  { family: 'xai', name: 'xAI', model: 'grok-4.7', key: 'XAI_API_KEY', baseKey: 'MERCURY_XAI_API_BASE' },
  { family: 'meta', name: 'Meta', model: 'muse-spark-1.3', key: 'MODEL_API_KEY', baseKey: 'MERCURY_META_API_BASE' },
]) {
  if (!ONLY.has(lane.family)) continue
  const world = seedWorld(lane.family, { openaiSubscription: true, claudeSubscription: false, anthropicKeyApproved: false })
  const env = baseEnv(world.home)
  delete env.ZAI_API_KEY
  delete env.DEEPSEEK_API_KEY
  env[lane.key] = `${lane.family}-fixture-key`
  env[lane.baseKey] = `${base}/${lane.family}/v1`
  const ask = `pickup-${lane.family}-from-capped-openai`
  const shot = drive(lane.family, world, env, 'gpt-5.6-sol', [
    { requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 3, awaitSettleTicks: 2, data: '\r' },
    { requireAwait: true, awaitText: '? for shortcuts', minTick: 8, awaitSettleTicks: 3, data: 'hello sol\r' },
    { requireAwait: true, awaitText: OPENAI_OFFER_TITLE, minTick: 8, awaitSettleTicks: 4, data: '\r', mark: 'offer' },
    { requireAwait: true, awaitText: 'Set model to', minTick: 8, awaitSettleTicks: 3, data: `${ask}\r`, mark: 'selected' },
    { requireAwait: true, awaitText: `${lane.family} picked up the handoff`, minTick: 8, awaitSettleTicks: 4, data: '', mark: 'reply' },
  ], 600, [120, 40])
  const offer = markGrid(shot.payload, 'offer')
  const reply = markGrid(shot.payload, 'reply')
  check(`${lane.family}: the cap offer names its signed-in family and exact live landing row`, shot.status === 0 && offer.includes(`⇄ ${lane.model}`) && offer.includes(`the ${lane.name} lane bills per token under your ${lane.name} account`), offer)
  const main = shot.wire.filter(capture => isMainTurn(capture, ask))
  check(`${lane.family}: selecting the offer sends the next turn only to its own wire`, main.length === 1 && main[0]?.kind === lane.family && main[0]?.body?.model === lane.model, JSON.stringify(main))
  check(`${lane.family}: the selected lane's answer paints after the handoff`, reply.includes(`${lane.family} picked up the handoff`), reply)
  if (FRAMES !== undefined) {
    writeFileSync(path.join(FRAMES, `${lane.family}-offer.txt`), offer + '\n')
    writeFileSync(path.join(FRAMES, `${lane.family}-reply.txt`), reply + '\n')
  }
}

if (FRAMES !== undefined && wireWorld !== null) {
  section(`FRAMES — the card after a session turn refused on its own wire, at ${SIZES.map(s => s.join('x')).join(', ')}`)
  for (const size of SIZES) {
    const tag = `${size[0]}x${size[1]}`
    const cockpit = size[0] >= 100 && size[1] >= 26
    const shot = drive(
      `frames-${tag}`,
      wireWorld,
      wireEnv(wireWorld.home),
      FABLE_52,
      [
        ...wireSends(cockpit ? '← back' : 'Type a prompt'),
        { requireAwait: true, awaitText: ANTHROPIC_OFFER_TITLE, minTick: 6, awaitSettleTicks: 4, data: '', mark: 'home-offer' },
      ],
      260,
      size,
    )
    const payload = shot.payload
    const card = markGrid(payload, 'home-offer')
    const final = payload ? gridText(payload.grid) : ''
    const frame = card !== '' ? card : final
    writeFileSync(path.join(FRAMES, `wire-card-${tag}.txt`), `${frame}\n`)
    writeFileSync(path.join(FRAMES, `wire-card-${tag}-final.txt`), `${final}\n`)
    console.log(`  ${tag}: ${card !== '' ? 'the card rose' : 'no card rose'} (receipts ${payload?.sendReceipts?.length ?? 0}/${3}, endReason=${payload?.endReason ?? '?'})`)
  }
}

if (failures > 0) {
  for (const world of ['list', 'pool', 'wire']) {
    try {
      const debugDir = path.join(ROOT_TMP, world, 'debug')
      if (!existsSync(debugDir)) continue
      const latest = readdirSync(debugDir).filter(f => f.endsWith('.txt')).sort().at(-1)
      if (!latest) continue
      const t = readFileSync(path.join(debugDir, latest), 'utf8').split('\n').filter(l => !l.includes('High write ratio')).slice(-20).join('\n')
      console.log(`\n[forensics] ${world} debug log tail:\n${t}`)
    } catch {
    }
  }
}

console.log(`\n ${checks} checks, ${failures} failures`)
process.exit(failures === 0 ? 0 : 1)
