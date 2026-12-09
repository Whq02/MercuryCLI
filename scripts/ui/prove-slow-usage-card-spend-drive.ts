#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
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
const WIDE = 260
const NARROWEST_CARD = 150
const ROWS = 70
const FIRST_KEY = 'proof-key-usage-card-drive-not-a-real-key-0001'
const SECOND_KEY = 'proof-key-usage-card-drive-not-a-real-key-0002'
const SIGN_IN_REPLY = 'USAGE-CARD-SIGN-IN-REPLY'
const FIRST_REPLY = 'USAGE-CARD-FIRST-KEY-REPLY'
const SECOND_REPLY = 'USAGE-CARD-SECOND-KEY-REPLY'
const TURN = { input_tokens: 40_000, output_tokens: 9_000 }
const TURN_TOKENS = '40,000 input · 9,000 output tokens'
const KEY_ROW = 'Anthropic API key — usage-based billing'
const USAGE_TITLE = 'Mercury · usage'
const TALLY = 'This session: [\\d,]+ input'
const CREDITS_ROW = 'credits console only'
const CREDITS_LINE = 'credits: Anthropic publishes no balance for an API key — the Claude Console billing page shows it: platform.claude.com/settings/billing'
const REFUSAL = 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.'
const REFUSED_ASK = 'pay'
const REFUSED_ROW = "Anthropic says this account's credit balance is too low · Add funds at https://platform.claude.com/settings/billing"
const WITHHELD = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ZAI_API_KEY', 'OPENROUTER_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_API_KEY', 'MOONSHOT_API_KEY', 'DEEPSEEK_API_KEY', 'HF_TOKEN', 'MERCURY_OAUTH_TOKEN', 'MERCURY_MODEL', 'NODE_ENV']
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
  const top = rows.findIndex((row, at) => at > rows.indexOf(title) && row.includes('Anthropic usage'))
  const next = rows.findIndex(row => row.includes('OpenAI usage'))
  if (edge < 0 || top < 0 || next < 0) return ''
  const from = rows[top]!.indexOf('Anthropic usage')
  const to = next === top ? rows[top]!.indexOf('OpenAI usage') : edge
  return rows.slice(top, next === top ? rows.length : next).map(row => row.slice(from, to).trim()).filter(Boolean).join(' ')
}
function usageTally(text: string): string | null {
  return /This session: [\d,]+ input · [\d,]+ output tokens · (\S+)/.exec(anthropicSection(text))?.[1] ?? null
}
const cardKey = (key: string): string => `API key · …${key.slice(-4)}`
const SIGN_OUT_ROW = 'Sign out — signed in'
function loginsCard(): Send[] {
  return [{ ...gate('? for shortcuts', '/logins anthropic\r'), awaitPattern: `(?s)\\A(?!.*${USAGE_TITLE})` }, gate('↵ sign in · tab to search', '\r')]
}
function keyPasted(key: string): Send[] {
  return [gate(KEY_ROW, `${ESC}[6~`), { ...gate(KEY_ROW, '\r'), awaitPattern: `❯ \\d+\\. ${KEY_ROW}` }, gate('Paste your Anthropic API key', key), gate('Key: *', '\r')]
}
function signedOutThenKey(key: string): Send[] {
  return [...loginsCard(), gate(SIGN_OUT_ROW, `${ESC}[B`), { ...gate(SIGN_OUT_ROW, '\r'), awaitPattern: `❯ \\d+\\. ${SIGN_OUT_ROW}` }, gate('Confirm again to remove', '\r'), gate('state: not signed in', '\r'), ...keyPasted(key)]
}
function keySwitch(key: string): Send[] {
  return [...loginsCard(), gate('Sign in / re-login', '\r'), ...keyPasted(key)]
}
function usageOpened(reply: string, mark: string): Send[] {
  return [{ ...gate(reply, '/usage\r'), awaitSettleTicks: 6 }, tallyShown(mark), gate(USAGE_TITLE, ESC)]
}
function transcriptsUnder(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? transcriptsUnder(join(folder, entry.name)) : entry.name.endsWith('.jsonl') ? [join(folder, entry.name)] : []))
}
const excerpt = (text: string): string => usageCard(text).split('\n').slice(0, 8).join(' / ')

const fixture = await startFixtureApi(
  [
    { kind: 'text', text: SIGN_IN_REPLY, usage: TURN },
    { kind: 'text', text: FIRST_REPLY, usage: TURN },
    { kind: 'text', text: SECOND_REPLY, usage: TURN },
    ...[FIRST_KEY, SECOND_KEY, FIRST_KEY].map(() => ({ kind: 'text' as const, text: 'ok', whenBody: '{"role":"user","content":"test"}' })),
    { kind: 'error', status: 400, errorType: 'invalid_request_error', message: REFUSAL, whenSaid: REFUSED_ASK },
  ],
  { jsonForNonStream: true, captureAllHeaders: true },
)
try {
  console.log(`bundle ${BIN}; scratch ${ROOT}; Anthropic is a stand-in at ${fixture.url}, and no request goes to Anthropic`)
  seedFirstRun(HOME, [CWD])
  writeFileSync(join(HOME, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'proof-subscriber-not-a-real-token', refreshToken: null, expiresAt: Date.now() + 3_600_000, scopes: ['user:profile', 'user:inference'], subscriptionType: 'max', rateLimitTier: 'default_claude_max_5x' } }))
  writeFileSync(join(HOME, 'settings.json'), JSON.stringify({ view: { reducedMotion: true }, activity: { tips: { enabled: false } } }))
  const env: NodeJS.ProcessEnv = { ...process.env, ANTHROPIC_BASE_URL: fixture.url, MERCURY_ANTHROPIC_OAUTH_BASE: fixture.url, MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1', MERCURY_CONFIG_DIR: HOME, MERCURY_CREDENTIAL_STORE: 'file', BROWSER: '/usr/bin/true', MERCURY_DAEMON_DIR: join(HOME, 'daemon'), MERCURY_HOME: join(HOME, 'home'), MERCURY_HEALTH_STATE_DIR: join(HOME, 'health'), MERCURY_BOOT_PREFLIGHT: '0', MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_LIVE_GLYPHS: '0', MERCURY_LIVE_CLOCK: '0', MERCURY_CRITTER_GAZE: '0', MERCURY_CRITTER_IDLE: '0', MERCURY_CRITTER_SLEEP: '0', TERM_PROGRAM: 'vscode' }
  for (const name of WITHHELD) delete env[name]

  const session = await ptyLeg('session', env, WIDE, [
    faceGate('\r'),
    gate('? for shortcuts', 'hello\r'),
    ...usageOpened(SIGN_IN_REPLY, 'sign-in'),
    ...signedOutThenKey(FIRST_KEY),
    gate(cardKey(FIRST_KEY), 'again\r', 'first-key'),
    ...usageOpened(FIRST_REPLY, 'first-key-turn'),
    ...keySwitch(SECOND_KEY),
    gate(cardKey(SECOND_KEY), 'more\r', 'second-key'),
    ...usageOpened(SECOND_REPLY, 'second-key-turn'),
    ...keySwitch(FIRST_KEY),
    gate(cardKey(FIRST_KEY), `${REFUSED_ASK}\r`, 'first-key-again'),
    { requireAwait: true, awaitText: 'credit balance is too low', awaitSettleTicks: 6, data: '', mark: 'refused' },
  ], 'credit balance is too low')
  const mark = (name: string): string => session.marks.get(name) ?? ''
  const turns = fixture.messageRequests().filter(request => (request.body as { max_tokens?: number }).max_tokens !== 1)
  const turnCost = usageTally(mark('first-key-turn'))
  const usageOf = (name: string): string => anthropicSection(mark(name)).replace(/\s+/g, ' ')
  check('session: every send delivered', session.result.status === 0, `${session.result.stderr.slice(-800)} · a gate text never painted; rerun with --frames <dir> and read the marks`)
  check('premise: the first turn went out on the sign-in, the second on the first pasted key, the third on the second', turns[0]?.headers.authorization !== undefined && turns[0]?.headers['x-api-key'] === undefined && turns[1]?.headers['x-api-key'] === FIRST_KEY && turns[2]?.headers['x-api-key'] === SECOND_KEY, JSON.stringify(turns.map(request => [request.headers.authorization === undefined ? 'no bearer' : 'bearer', request.headers['x-api-key'] ?? 'no key'])))
  check('on the sign-in /usage counts the turn under Subscription with no dollar figure', usageOf('sign-in').includes(`This session: ${TURN_TOKENS}`) && usageTally(mark('sign-in')) === null, usageOf('sign-in').slice(0, 400))
  check('when /logins moves the session onto a key, the card names that key and its spend row reads $0.00: nothing of the sign-in turn', usageCard(mark('first-key')).includes(cardKey(FIRST_KEY)) && cardSpend(mark('first-key')) === '$0.00 session', `card: ${excerpt(mark('first-key'))} · the row is the key's own bucket of model_spend rows, chosen by familySpendCredential in src/models/roads/providerIdentityLine.ts and summed by spendForRoute in src/models/roads/provider-usage/spend.ts`)
  check(`after one turn on that key the spend row reads that turn's cost, the figure /usage shows as This session (${turnCost})`, turnCost !== null && cardSpend(mark('first-key-turn')) === `${turnCost} session` && usageOf('first-key-turn').includes(`This session: ${TURN_TOKENS} · ${turnCost}`), `card: ${excerpt(mark('first-key-turn'))} · /usage: ${usageOf('first-key-turn').slice(0, 500)}`)
  check('/usage keeps what ran on the sign-in beside the key, priced at API rates and labelled not billed to a key', usageOf('first-key-turn').includes(`Sign-in: ${TURN_TOKENS} · ${turnCost} at API rates, not billed to a key`), usageOf('first-key-turn').slice(0, 700))
  check('a second key starts at $0.00 and after its own turn reads that turn alone, with the first key under Other keys in /usage', usageCard(mark('second-key')).includes(cardKey(SECOND_KEY)) && cardSpend(mark('second-key')) === '$0.00 session' && cardSpend(mark('second-key-turn')) === `${turnCost} session` && usageOf('second-key-turn').includes(`Other keys: ${TURN_TOKENS} · ${turnCost}`), `card at the switch: ${excerpt(mark('second-key'))} · after its turn: ${excerpt(mark('second-key-turn'))} · /usage: ${usageOf('second-key-turn').slice(0, 700)}`)
  check("back on the first key the spend row reads the first key's own figure again", usageCard(mark('first-key-again')).includes(cardKey(FIRST_KEY)) && cardSpend(mark('first-key-again')) === `${turnCost} session`, `card: ${excerpt(mark('first-key-again'))}`)
  check(`on an Anthropic key the card's credits row reads "${CREDITS_ROW}" and /usage names the Claude Console billing page`, usageCard(mark('first-key-turn')).split('\n').includes(CREDITS_ROW) && usageOf('first-key-turn').includes(CREDITS_LINE), `card: ${excerpt(mark('first-key-turn'))} · /usage: ${usageOf('first-key-turn').slice(0, 400)} · the row is ANTHROPIC_KEY_CREDITS in src/models/roads/providerUsage.ts`)
  check('when Anthropic refuses a request on the key for a low credit balance, the row names the Claude Console billing page and the request is sent once', mark('refused').includes(REFUSED_ROW) && turns.length === 4 && turns[3]!.headers['x-api-key'] === FIRST_KEY, `${mark('refused').split('\n').filter(row => row.includes('credit balance')).map(row => row.trim()).join(' / ').slice(0, 400)} · ${turns.length} request(s) · the row is drawn for CREDIT_BALANCE_TOO_LOW_ERROR_MESSAGE in src/screen/messages/AssistantTextMessage.tsx, the page is ANTHROPIC_BILLING_PAGE in src/models/roads/anthropic/anthropicBilling.ts`)

  const resumedLeg = (id: string, cols: number): ReturnType<typeof ptyLeg> => ptyLeg(id, env, cols, [faceGate(`${ESC}[B`), gate('❯ Continue Last Session', '\r'), { ...gate(SECOND_REPLY, '/usage\r'), awaitSettleTicks: 6 }, { requireAwait: true, awaitText: USAGE_TITLE, awaitPattern: 'This session: ', awaitSettleTicks: 6, data: '', mark: id }], USAGE_TITLE)
  const resumed = await resumedLeg('resumed', WIDE)
  const after = resumed.marks.get('resumed') ?? ''
  const afterUsage = anthropicSection(after).replace(/\s+/g, ' ')
  check('resumed: every send delivered', resumed.result.status === 0, `${resumed.result.stderr.slice(-800)} · a gate text never painted; rerun with --frames <dir> and read the marks`)
  check("in a new process, Continue Last Session keeps each figure: the key's own on the card, the sign-in's and the other key's in /usage", cardSpend(after) === `${turnCost} session` && afterUsage.includes(`This session: ${TURN_TOKENS} · ${turnCost}`) && afterUsage.includes(`Sign-in: ${TURN_TOKENS} · ${turnCost} at API rates, not billed to a key`) && afterUsage.includes(`Other keys: ${TURN_TOKENS} · ${turnCost}`), `card: ${excerpt(after)} · /usage: ${afterUsage.slice(0, 800)} · a resume rebuilds the figures from the sentOn stamp of each assistant row, in src/models/usage/usageRollup.ts`)

  const transcripts = transcriptsUnder(join(HOME, 'projects'))
  for (const path of transcripts) writeFileSync(path, readFileSync(path, 'utf8').split('\n').map(line => (line.includes('"sentOn"') ? JSON.stringify(JSON.parse(line), (key, value) => (key === 'sentOn' ? undefined : value)) : line)).join('\n'))
  const saved = JSON.parse(readFileSync(join(HOME, '.mercury.json'), 'utf8')) as { projects?: Record<string, Record<string, unknown>> }
  for (const project of Object.values(saved.projects ?? {})) {
    delete project.lastCredentialUsage
    delete project.lastCredentialUnpricedTurns
  }
  writeFileSync(join(HOME, '.mercury.json'), JSON.stringify(saved))
  const before = await resumedLeg('saved-before', NARROWEST_CARD)
  const old = before.marks.get('saved-before') ?? ''
  const oldUsage = anthropicSection(old).replace(/\s+/g, ' ')
  check('saved-before: every send delivered', before.result.status === 0 && transcripts.length > 0, `${before.result.stderr.slice(-800)} · ${transcripts.length} transcript(s) · a gate text never painted; rerun with --frames <dir> and read the marks`)
  check(`at ${NARROWEST_CARD} columns, where the card is narrowest, the credits row is still one row`, usageCard(old).split('\n').includes(CREDITS_ROW), `card: ${excerpt(old)}`)
  check('a session whose saved costs name no credential shows nothing of them under the key: the card reads $0.00 and /usage lists the three turns as No credential recorded', cardSpend(old) === '$0.00 session' && oldUsage.includes('This session: 0 tokens.') && oldUsage.includes('No credential recorded: 120,000 input · 27,000 output tokens') && !oldUsage.includes('Sign-in:') && !oldUsage.includes('Other keys:'), `card: ${excerpt(old)} · /usage: ${oldUsage.slice(0, 800)}`)
} finally {
  await fixture.close()
  rmSync(ROOT, { recursive: true, force: true })
}
console.log(`${failures} failures`)
process.exit(failures === 0 ? 0 : 1)
