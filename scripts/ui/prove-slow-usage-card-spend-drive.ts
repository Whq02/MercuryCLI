#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { captureEngineEntry, resolveCaptureDriver, vshotBudgetMs } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { builtDist } from '../lib/builtProduct.ts'
import { vendoredNodeIn } from '../lib/vendoredNode.ts'

const REPO = join(import.meta.dir, '..', '..')
const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(name)
  return at < 0 ? undefined : process.argv[at + 1]
}
for (let at = 2; at < process.argv.length; at += 2) if (process.argv[at] !== '--frames') throw new Error(`unknown argument ${process.argv[at]}: this drive takes --frames <dir> and runs on the bundle builtDist names`)
const BIN = builtDist()
const FRAMES = arg('--frames')
const { reapDaemonFoldersSync } = createRequire(import.meta.url)('../lib/proofScratch.cjs') as { reapDaemonFoldersSync: (folders: string[], graceMs?: number) => void }
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'usage-card-spend-drive-')))
const CWD = join(ROOT, 'project')
const HOME = join(ROOT, 'home')
mkdirSync(CWD)
const NODE = existsSync(vendoredNodeIn(dirname(BIN))) ? vendoredNodeIn(dirname(BIN)) : 'node'
const driver = resolveCaptureDriver()
if (driver.kind !== 'posix-pty') throw new Error(`capture unavailable: ${driver.kind}`)
const ENGINE = [driver.python, captureEngineEntry(driver, REPO)] as const
const ESC = '\x1b'
const WIDE = 200
const NARROWEST_CARD = 150
const ROWS = 50
const FIRST_KEY = 'proof-key-usage-card-drive-not-a-real-key-0001'
const SECOND_KEY = 'proof-key-usage-card-drive-not-a-real-key-0002'
const FIRST_REPLY = 'USAGE-CARD-FIRST-REPLY'
const SECOND_REPLY = 'USAGE-CARD-SECOND-REPLY'
const KEY_ROW = 'Anthropic API key — usage-based billing'
const USAGE_TITLE = 'Mercury · usage'
const TALLY = 'This session: [\\d,]+ input'
const CREDITS_ROW = 'credits console only'
const CREDITS_LINE = 'credits: Anthropic publishes no balance for an API key — the Claude Console billing page shows it: platform.claude.com/settings/billing'
const REFUSAL = 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.'
const REFUSED_ASK = 'pay'
const REFUSED_ROW = "Anthropic says this account's credit balance is too low · Add funds at https://platform.claude.com/settings/billing"
const WITHHELD = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ZAI_API_KEY', 'OPENROUTER_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_API_KEY', 'MOONSHOT_API_KEY', 'DEEPSEEK_API_KEY', 'HF_TOKEN', 'MERCURY_OAUTH_TOKEN', 'MERCURY_MODEL', 'NODE_ENV', 'CI']
type Send = Record<string, unknown>
type Grid = Array<Array<{ c: string }>>
const textOf = (grid: Grid): string => grid.map(row => row.map(cell => cell.c).join('')).join('\n')
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${!ok ? ` ${detail}` : ''}`)
}
function gate(awaitText: string, data: string, mark?: string): Send {
  return { requireAwait: true, awaitText, awaitSettleTicks: 3, data, ...(mark ? { mark } : {}) }
}
function faceGate(data: string): Send {
  return { requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, awaitSettleTicks: 3, data }
}
function tallyShown(mark: string): Send {
  return { requireAwait: true, awaitText: USAGE_TITLE, awaitPattern: TALLY, awaitSettleTicks: 6, data: '', mark }
}
function capture(cfgPath: string, env: NodeJS.ProcessEnv, budgetMs: number): Promise<{ status: number | null; stderr: string }> {
  return new Promise(resolve => {
    const child = spawn(ENGINE[0], [ENGINE[1], cfgPath], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.stdout.on('data', () => {})
    const wall = setTimeout(() => {
      stderr += '\nthe capture wall was reached; the engine was killed'
      child.kill('SIGKILL')
    }, budgetMs)
    child.on('exit', code => {
      clearTimeout(wall)
      resolve({ status: code, stderr })
    })
  })
}
async function ptyLeg(id: string, env: NodeJS.ProcessEnv, cols: number, sends: Send[], readyText: string): Promise<{ result: { status: number | null; stderr: string }; marks: Map<string, string> }> {
  const out = join(ROOT, `${id}.json`)
  const cfg = join(ROOT, `${id}.cfg.json`)
  writeFileSync(cfg, JSON.stringify({ argv: [NODE, BIN], cwd: CWD, cols, rows: ROWS, total: 420, sends, readyText, readySettleTicks: 3, stableTicks: 3, out }))
  const result = await capture(cfg, env, vshotBudgetMs(240_000))
  reapDaemonFoldersSync([HOME])
  const captured = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) as { marks?: Array<{ label: string; grid: Grid }> } : null
  const marks = new Map(captured?.marks?.map(m => [m.label, textOf(m.grid)]) ?? [])
  if (FRAMES) {
    mkdirSync(FRAMES, { recursive: true })
    for (const [mark, text] of marks) writeFileSync(join(FRAMES, `${id}-${mark}.txt`), text + '\n')
  }
  return { result, marks }
}
function usageCard(text: string): string {
  const rows = text.split('\n')
  const from = (rows[0] ?? '').lastIndexOf('╭')
  return rows.map(row => row.slice(from).replace(/[│╭╮╰╯─]/g, '').trim()).filter(Boolean).join('\n')
}
function cardSpend(text: string): string | null {
  return /^spend (.+)$/m.exec(usageCard(text))?.[1] ?? null
}
function anthropicSection(text: string): string {
  const rows = text.split('\n')
  const title = rows.find(row => row.includes(USAGE_TITLE)) ?? ''
  const edge = title.indexOf('│', title.indexOf(USAGE_TITLE))
  const top = rows.findIndex(row => row.includes('Anthropic usage'))
  const next = rows.findIndex(row => row.includes('OpenAI usage'))
  if (edge < 0 || top < 0 || next < 0) return ''
  const from = rows[top]!.indexOf('Anthropic usage')
  const to = next === top ? rows[top]!.indexOf('OpenAI usage') : edge
  return rows.slice(top, next === top ? rows.length : next).map(row => row.slice(from, to).trim()).filter(Boolean).join(' ')
}
function usageTally(text: string): string | null {
  return /This session: [\d,]+ input · [\d,]+ output tokens · (\S+)/.exec(anthropicSection(text))?.[1] ?? null
}
const excerpt = (text: string): string => usageCard(text).split('\n').slice(0, 8).join(' / ')

const fixture = await startFixtureApi(
  [
    { kind: 'text', text: FIRST_REPLY, usage: { input_tokens: 40_000, output_tokens: 9_000 } },
    { kind: 'text', text: SECOND_REPLY, usage: { input_tokens: 40_000, output_tokens: 9_000 } },
    { kind: 'text', text: 'ok', whenBody: '{"role":"user","content":"test"}' },
    { kind: 'error', status: 400, errorType: 'invalid_request_error', message: REFUSAL, whenSaid: REFUSED_ASK },
  ],
  { jsonForNonStream: true, captureAllHeaders: true },
)
try {
  console.log(`bundle ${BIN}; scratch ${ROOT}; Anthropic is a stand-in at ${fixture.url}, and no request goes to Anthropic`)
  seedFirstRun(HOME, [CWD])
  const config = JSON.parse(readFileSync(join(HOME, '.mercury.json'), 'utf8')) as { primaryApiKey?: string; customApiKeyResponses: { approved: string[] } }
  config.primaryApiKey = FIRST_KEY
  config.customApiKeyResponses.approved.push(FIRST_KEY.slice(-20))
  writeFileSync(join(HOME, '.mercury.json'), JSON.stringify(config))
  writeFileSync(join(HOME, 'settings.json'), JSON.stringify({ view: { reducedMotion: true }, activity: { tips: { enabled: false } } }))
  const env: NodeJS.ProcessEnv = { ...process.env, ANTHROPIC_BASE_URL: fixture.url, MERCURY_CONFIG_DIR: HOME, MERCURY_CREDENTIAL_STORE: 'file', BROWSER: '/usr/bin/true', MERCURY_DAEMON_DIR: join(HOME, 'daemon'), MERCURY_HOME: join(HOME, 'home'), MERCURY_HEALTH_STATE_DIR: join(HOME, 'health'), MERCURY_BOOT_PREFLIGHT: '0', MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_LIVE_GLYPHS: '0', MERCURY_LIVE_CLOCK: '0', MERCURY_CRITTER_GAZE: '0', MERCURY_CRITTER_IDLE: '0', MERCURY_CRITTER_SLEEP: '0', TERM_PROGRAM: 'vscode' }
  for (const name of WITHHELD) delete env[name]

  const session = await ptyLeg('session', env, WIDE, [
    faceGate('\r'),
    gate('? for shortcuts', 'hello\r'),
    { ...gate(FIRST_REPLY, '/usage\r'), awaitSettleTicks: 6 },
    tallyShown('first'),
    gate(USAGE_TITLE, ESC),
    { ...gate('? for shortcuts', '/logins anthropic\r'), awaitPattern: `(?s)\\A(?!.*${USAGE_TITLE})` },
    gate('↵ sign in · tab to search', '\r'),
    gate('Sign in / re-login', '\r'),
    gate(KEY_ROW, `${ESC}[6~`),
    { ...gate(KEY_ROW, '\r'), awaitPattern: `❯ \\d+\\. ${KEY_ROW}` },
    gate('Paste your Anthropic API key', SECOND_KEY),
    gate('Key: *', '\r'),
    gate('Login successful', 'again\r', 'switched'),
    { ...gate(SECOND_REPLY, '/usage\r'), awaitSettleTicks: 6 },
    tallyShown('second'),
    gate(USAGE_TITLE, ESC),
    { ...gate('? for shortcuts', `${REFUSED_ASK}\r`), awaitPattern: `(?s)\\A(?!.*${USAGE_TITLE})` },
    { requireAwait: true, awaitText: 'credit balance is too low', awaitSettleTicks: 6, data: '', mark: 'refused' },
  ], 'credit balance is too low')
  const first = session.marks.get('first') ?? ''
  const switched = session.marks.get('switched') ?? ''
  const second = session.marks.get('second') ?? ''
  const refused = session.marks.get('refused') ?? ''
  const turns = fixture.messageRequests().filter(request => (request.body as { max_tokens?: number }).max_tokens !== 1)
  check('session: every send delivered', session.result.status === 0, `${session.result.stderr.slice(-800)} · a gate text never painted; rerun with --frames <dir> and read the marks`)
  check('premise: the two replies were billed to the stored key and then to the key /logins pasted', turns[0]?.headers['x-api-key'] === FIRST_KEY && turns[1]?.headers['x-api-key'] === SECOND_KEY, JSON.stringify(turns.map(request => request.headers['x-api-key'])))
  check(`after a reply with priced usage the usage card's spend row reads the session figure /usage shows (${usageTally(first)})`, usageTally(first) !== null && cardSpend(first) === `${usageTally(first)} session`, `card: ${excerpt(first)} · /usage: ${usageTally(first)} · the card's spend is spendForRoute in src/models/roads/provider-usage/spend.ts, read through activeSourceUsage by src/screen/fullscreen-layout/HelmVitalsRail.tsx`)
  check('after /logins switches to a pasted key the card names that key and keeps the session figure', usageCard(switched).includes(`API key · …${SECOND_KEY.slice(-4)}`) && usageTally(first) !== null && cardSpend(switched) === `${usageTally(first)} session`, `card: ${excerpt(switched)} · before the switch /usage showed ${usageTally(first)}`)
  check(`after a reply on the pasted key the spend row reads the larger figure /usage shows (${usageTally(second)})`, usageTally(second) !== null && usageTally(second) !== usageTally(first) && cardSpend(second) === `${usageTally(second)} session`, `card: ${excerpt(second)} · /usage: ${usageTally(second)}`)
  check(`on an Anthropic key the card's credits row reads "${CREDITS_ROW}" and /usage names the Claude Console billing page`, usageCard(first).split('\n').includes(CREDITS_ROW) && anthropicSection(first).includes(CREDITS_LINE), `card: ${excerpt(first)} · /usage: ${anthropicSection(first).slice(0, 400)} · the row is ANTHROPIC_KEY_CREDITS in src/models/roads/providerUsage.ts`)
  check('when Anthropic refuses a request on the key for a low credit balance, the row names the Claude Console billing page and the request is sent once', refused.includes(REFUSED_ROW) && turns.length === 3 && turns[2]!.headers['x-api-key'] === SECOND_KEY, `${refused.split('\n').filter(row => row.includes('credit balance')).map(row => row.trim()).join(' / ').slice(0, 400)} · ${turns.length} request(s) · the row is drawn for CREDIT_BALANCE_TOO_LOW_ERROR_MESSAGE in src/screen/messages/AssistantTextMessage.tsx, the page is ANTHROPIC_BILLING_PAGE in src/models/roads/anthropic/anthropicBilling.ts`)

  const resumed = await ptyLeg('resumed', env, NARROWEST_CARD, [
    faceGate(`${ESC}[B`),
    gate('❯ Continue Last Session', '\r'),
    { ...gate(SECOND_REPLY, '/usage\r'), awaitSettleTicks: 6 },
    tallyShown('resumed'),
  ], USAGE_TITLE)
  const after = resumed.marks.get('resumed') ?? ''
  check('resumed: every send delivered', resumed.result.status === 0, `${resumed.result.stderr.slice(-800)} · a gate text never painted; rerun with --frames <dir> and read the marks`)
  check(`in a new process, Continue Last Session paints the figure the session had reached, as /usage shows it (${usageTally(after)})`, usageTally(after) !== null && usageTally(after) === usageTally(second) && cardSpend(after) === `${usageTally(after)} session`, `card: ${excerpt(after)} · /usage: ${usageTally(after)} · before the resume: ${usageTally(second)}`)
  check(`at ${NARROWEST_CARD} columns, where the card is narrowest, the credits row is still one row`, usageCard(after).split('\n').includes(CREDITS_ROW), `card: ${excerpt(after)}`)
} finally {
  await fixture.close()
  rmSync(ROOT, { recursive: true, force: true })
}
console.log(`${failures} failures`)
process.exit(failures === 0 ? 0 : 1)
