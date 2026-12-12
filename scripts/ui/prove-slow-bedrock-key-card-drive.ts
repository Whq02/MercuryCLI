#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { captureEngineEntry, posixCaptureDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { builtDist, builtRun } from '../lib/builtProduct.ts'
import { vendoredNodeIn } from '../lib/vendoredNode.ts'

const driver = posixCaptureDriverOrSkip('bedrock-key-card-drive')
const REPO = join(import.meta.dir, '..', '..')
const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(name)
  return at < 0 ? undefined : process.argv[at + 1]
}
for (let at = 2; at < process.argv.length; at += 2) if (process.argv[at] !== '--frames') throw new Error(`unknown argument ${process.argv[at]}: this drive takes --frames <dir> and runs every leg on the bundle builtDist names`)
const BIN = builtDist()
const FRAMES = arg('--frames')
const { reapDaemonFoldersSync } = createRequire(import.meta.url)('../lib/proofScratch.cjs') as { reapDaemonFoldersSync: (folders: string[], graceMs?: number) => void }
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'bedrock-key-card-drive-')))
const CWD = join(ROOT, 'project')
mkdirSync(CWD)
const NODE = existsSync(vendoredNodeIn(dirname(BIN))) ? vendoredNodeIn(dirname(BIN)) : 'node'
const ESC = '\x1b'
const click = `${ESC}[<0;{X};{Y}M${ESC}[<0;{X};{Y}m`
const BEDROCK_ROW = 'Amazon Bedrock — API key'
const CARD_KEY = 'proof-key-bedrock-card-fixture-not-a-real-key'
const ENV_KEY = 'proof-key-bedrock-env-fixture-not-a-real-key'
const SIGN_IN_TOKEN = 'proof-token-sign-in-card-not-a-real-token'
const MASKED_TOKEN = '*'.repeat(SIGN_IN_TOKEN.length - 4) + SIGN_IN_TOKEN.slice(-4)
const ONE_TIME_CODE = '902416'
const BAD_REGION = 'us-west-2.fixture.example/x'
const GLOBAL = 'bedrock/global.amazon.ergo-1.0'
const GATEWAY_ID = 'bedrock/us.anthropic.claude-sonnet-4-6'
const SETTLED = 'ERGO-DRIVE-SETTLED'
const PASSED_OVER = 'AWS_BEARER_TOKEN_BEDROCK is set, not a sign-in, and no pick of Amazon Bedrock is recorded since it was signed out'
const GOOD_REGION_WORDS = 'Requests go to Region us-west-2; MERCURY_BEDROCK_REGION changes it.'
const BAD_REGION_WORDS = `AWS_REGION is '${BAD_REGION}', which is no AWS Region name such as us-west-2: correct it, or set MERCURY_BEDROCK_REGION to the Region the Amazon Bedrock key works in.`
const CARD_WORDS = (region: string): string => `Stored auth-scoped (mode 600), unchecked until the first turn; AWS_BEARER_TOKEN_BEDROCK wins. ${region} Short-term keys work only in the Region that issued them.`
const RECEIPT_WORDS = (region: string): string => region === GOOD_REGION_WORDS ? `Amazon Bedrock API key stored (auth-scoped, mode 600) · not checked: bedrock-runtime has no call that tests a key without running a model, so the first turn tests it. ${region}` : `Amazon Bedrock API key stored, not checked. ${region}`
const WITHHELD = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'OPENAI_API_KEY', 'ZAI_API_KEY', 'OPENROUTER_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_API_KEY', 'MOONSHOT_API_KEY', 'DEEPSEEK_API_KEY', 'HF_TOKEN', 'MERCURY_OAUTH_TOKEN', 'MERCURY_MODEL', 'NODE_ENV', 'AWS_BEARER_TOKEN_BEDROCK', 'AWS_REGION', 'AWS_DEFAULT_REGION', 'MERCURY_BEDROCK_REGION', 'MERCURY_BEDROCK_API_BASE']
type Send = Record<string, unknown>
type Grid = Array<Array<{ c: string }>>
const textOf = (grid: Grid): string => grid.map(row => row.map(cell => cell.c).join('')).join('\n')
const squeeze = (text: string): string => text.replace(/[│╭╮╰╯─]/g, '').replace(/\s+/g, '')
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${!ok ? ` ${detail}` : ''}`)
}
function gate(awaitText: string, data: string, mark?: string): Send {
  return { requireAwait: true, awaitText, awaitSettleTicks: 3, data, ...(mark ? { mark } : {}) }
}
function faceGate(data: string, mark?: string): Send {
  return { requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, awaitSettleTicks: 3, data, ...(mark ? { mark } : {}) }
}
function witness(awaitText: string, mark: string): Send {
  return { requireAwait: true, awaitText, awaitSettleTicks: 3, data: '', mark }
}
function capture(cfgPath: string, env: NodeJS.ProcessEnv, budgetMs: number): Promise<{ status: number | null; stderr: string }> {
  return new Promise(resolve => {
    const child = spawn(driver.python, [captureEngineEntry(driver, REPO), cfgPath], { env, stdio: ['ignore', 'pipe', 'pipe'] })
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
function rightPane(text: string): string {
  const rows = text.split('\n')
  const top = rows.findIndex(line => line.includes('╭') && line.includes('╮'))
  if (top < 0) return text
  const right = rows[top]!.indexOf('╮')
  return rows.slice(top).map(line => line.slice(right + 1)).join('\n')
}

async function ptyLeg(id: string, home: string, env: NodeJS.ProcessEnv, sends: Send[], readyText: string, cols: number, rows: number): Promise<{ result: { status: number | null; stderr: string }; marks: Map<string, string> }> {
  const out = join(ROOT, `${id}.json`)
  const cfg = join(ROOT, `${id}.cfg.json`)
  writeFileSync(cfg, JSON.stringify({ argv: [NODE, BIN], cwd: CWD, cols, rows, total: 420, sends, readyText, readySettleTicks: 3, stableTicks: 3, out }))
  const result = await capture(cfg, env, vshotBudgetMs(240_000))
  reapDaemonFoldersSync([home])
  const captured = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) as { grid: Grid; marks?: Array<{ label: string; grid: Grid }> } : null
  const marks = new Map(captured?.marks?.map(m => [m.label, textOf(m.grid)]) ?? [])
  if (FRAMES) {
    mkdirSync(FRAMES, { recursive: true })
    if (captured) writeFileSync(join(FRAMES, `${id}.json`), JSON.stringify(captured))
    for (const [mark, text] of marks) writeFileSync(join(FRAMES, `${id}-${mark}.txt`), text + '\n')
  }
  return { result, marks }
}
function ptyEnv(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ANTHROPIC_API_KEY: FIXTURE_API_KEY, MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', BROWSER: '/usr/bin/true', MERCURY_DAEMON_DIR: join(home, 'daemon'), MERCURY_HOME: join(home, 'home'), MERCURY_HEALTH_STATE_DIR: join(home, 'health'), MERCURY_BOOT_PREFLIGHT: '0', MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_LIVE_GLYPHS: '0', MERCURY_LIVE_CLOCK: '0', MERCURY_CRITTER_GAZE: '0', MERCURY_CRITTER_IDLE: '0', MERCURY_CRITTER_SLEEP: '0', TERM_PROGRAM: 'vscode' }
  for (const k of WITHHELD) delete env[k]
  env.ANTHROPIC_API_KEY = FIXTURE_API_KEY
  env.MERCURY_BEDROCK_API_BASE = SEAM
  return env
}
const chatPane = (text: string): string => text.split('\n').map(line => line.slice(line.indexOf('│') + 1)).join('\n')
const excerpt = (text: string): string => text.split('\n').filter(l => l.trim()).slice(0, 16).join('\n')

type Hit = { path: string; authorization: string | null; body: Record<string, unknown> }
const hits: Hit[] = []
let answer: 'text' | 'access' | 'throttle' | 'key' = 'text'
const amazonRefusal = (status: number, name: string, message: string): Response =>
  Response.json({ message }, { status, headers: { 'x-amzn-errortype': `${name}:http://internal.amazon.com/coral/com.amazon.bedrock/` } })
const standIn = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req: Request) {
  const body = req.method === 'POST' ? await req.json().catch(() => ({})) as Record<string, unknown> : {}
  const authorization = req.headers.get('authorization')
  const path = new URL(req.url).pathname
  if (path === '/www.perplexity.ai/api/auth/csrf') return Response.json({ csrfToken: 'proof-csrf-not-a-real-token' })
  if (path === '/www.perplexity.ai/api/auth/signin-email') return Response.json({})
  hits.push({ path, authorization, body })
  if (answer === 'access') return amazonRefusal(403, 'AccessDeniedException', 'fixture: access denied')
  if (answer === 'throttle') return amazonRefusal(429, 'ThrottlingException', 'fixture: too many tokens')
  if (answer === 'key') return amazonRefusal(403, 'UnrecognizedClientException', `fixture: the security token ${(authorization ?? '').replace(/^Bearer /, '')} included in the request is invalid`)
  const chunk = (fields: Record<string, unknown>): string => `data: ${JSON.stringify({ id: 'chatcmpl-drive', object: 'chat.completion.chunk', created: 1, model: body.model, ...fields })}\n\n`
  const stream = chunk({ choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] })
    + chunk({ choices: [{ index: 0, delta: { content: SETTLED }, finish_reason: null }] })
    + chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    + chunk({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 4, total_tokens: 124 } })
    + 'data: [DONE]\n\n'
  return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
} })
const SEAM = `http://127.0.0.1:${standIn.port}/openai/v1`

async function built(tag: string, argv: string[], extra: Record<string, string>, home = join(ROOT, `run-${tag}`)): Promise<{ code: number | null; stdout: string; said: string; hits: Hit[] }> {
  mkdirSync(home, { recursive: true })
  const before = hits.length
  const ran = await builtRun(argv, { env: { HOME: home, MERCURY_CONFIG_DIR: home, MERCURY_DAEMON_DIR: join(home, 'daemon'), MERCURY_BOOT_PREFLIGHT: '0', MERCURY_MAX_RETRIES: '0', BROWSER: '/usr/bin/true', MERCURY_BEDROCK_API_BASE: SEAM, ...extra }, timeoutMs: vshotBudgetMs(120_000) })
  reapDaemonFoldersSync([home])
  const said = `${ran.stdout}${ran.stderr}`
  console.log(`  ${tag} (exit ${ran.status}): ${said.trim().split('\n').slice(-3).join(' / ').slice(0, 400)}`)
  return { code: ran.status, stdout: ran.stdout, said, hits: hits.slice(before) }
}

const headless = (tag: string, extra: Record<string, string>, args: string[], home?: string) => built(tag, ['run', 'say the word', ...args], extra, home)

function inProject(tag: string, argv: string[], extra: Record<string, string>, home: string): Promise<{ code: number | null; said: string; hits: Hit[] }> {
  const before = hits.length
  return new Promise(resolve => {
    const env = { PATH: process.env.PATH ?? '', TMPDIR: process.env.TMPDIR ?? tmpdir(), HOME: home, MERCURY_CONFIG_DIR: home, MERCURY_DAEMON_DIR: join(home, 'daemon'), MERCURY_CREDENTIAL_STORE: 'file', MERCURY_BOOT_PREFLIGHT: '0', MERCURY_MAX_RETRIES: '0', MERCURY_LOCAL_PROBE_TARGETS: 'none', BROWSER: '/usr/bin/true', ANTHROPIC_BASE_URL: 'http://127.0.0.1:1', MERCURY_BEDROCK_API_BASE: SEAM, ...extra }
    const child = spawn(NODE, [BIN, ...argv], { cwd: CWD, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let said = ''
    child.stdout.on('data', (chunk: Buffer) => (said += chunk.toString('utf8')))
    child.stderr.on('data', (chunk: Buffer) => (said += chunk.toString('utf8')))
    const wall = setTimeout(() => child.kill('SIGKILL'), vshotBudgetMs(120_000))
    child.on('close', code => {
      clearTimeout(wall)
      reapDaemonFoldersSync([home])
      console.log(`  ${tag} (exit ${code}): ${said.trim().split('\n').slice(-3).join(' / ').slice(0, 400)}`)
      resolve({ code, said, hits: hits.slice(before) })
    })
  })
}

function newestSession(home: string): string {
  const transcripts = readdirSync(join(home, 'projects')).flatMap(dir => readdirSync(join(home, 'projects', dir)).filter(name => /^[0-9a-f-]{36}\.jsonl$/.test(name)).map(name => join(home, 'projects', dir, name)))
  return (transcripts.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0] ?? '').replace(/^.*[\\/]/, '').replace(/\.jsonl$/, '')
}

try {
  console.log(`bundle ${BIN}; scratch ${ROOT}; Amazon Bedrock is a stand-in at ${SEAM}, and no request goes to Amazon`)
  const homes = new Map<string, string>()
  for (const leg of ['region', 'bad-region'] as const) {
    const cols = 120
    const rows = 50
    const id = `${leg}-${cols}x${rows}`
    const home = join(ROOT, id)
    homes.set(leg, home)
    seedFirstRun(home, [CWD])
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ view: { reducedMotion: true }, activity: { tips: { enabled: false } } }))
    const env = ptyEnv(home)
    if (leg === 'bad-region') env.AWS_REGION = BAD_REGION
    const sends: Send[] = [
      faceGate(`${ESC}[B`, 'face'),
      gate('❯ Logins/Keys', '\r'),
      { ...gate('↵ sign in · tab to search · esc back', click, 'landed'), targetText: BEDROCK_ROW },
      gate(`❯ ${BEDROCK_ROW}`, '\r'),
      gate('↵ stores it · esc back', CARD_KEY, 'card'),
      gate('key: •', '\r'),
      witness('Amazon Bedrock API key stored', 'receipt'),
    ]
    const before = hits.length
    const { result, marks } = await ptyLeg(id, home, env, sends, 'Amazon Bedrock API key stored', cols, rows)
    const card = rightPane(marks.get('card') ?? '')
    const receipt = rightPane(marks.get('receipt') ?? '')
    console.log(`  ${id} card: ${card.split('\n').map(line => line.trim()).filter(Boolean).join(' ')}`)
    console.log(`  ${id} receipt: ${receipt.split('\n').map(line => line.trim()).filter(Boolean).join(' ')}`)
    const region = leg === 'region' ? GOOD_REGION_WORDS : BAD_REGION_WORDS
    check(`${id}: every send delivered`, result.status === 0, `${result.stderr.slice(-800)} · a gate text never painted; rerun with --frames <dir> and read the marks`)
    check(`${id}: Logins → Amazon Bedrock opens the key card, which says how the key is kept and ${leg === 'region' ? 'the Region requests go to' : 'that the Region value is no Region name'}`, squeeze(card).includes(squeeze('Amazon Bedrock API key')) && squeeze(card).includes(squeeze(CARD_WORDS(region))) && (leg === 'region' || !card.includes('Requests go to')), `${excerpt(card)} · the card's words are bedrockKeyStoreLine in src/models/roads/bedrock/bedrockLogin.ts, drawn by keyPromptPaneLines in src/screen/boot-face/logins/pickLines.ts`)
    check(`${id}: the made-up key is stored, and the receipt says it was not checked and ${leg === 'region' ? 'names the Region' : 'says the Region refusal'}, with nothing cut`, squeeze(receipt).includes(squeeze(RECEIPT_WORDS(region))) && (leg === 'region' || !receipt.includes('Requests go to')) && !receipt.includes('…') && !receipt.includes(CARD_KEY), `${excerpt(receipt)} · the receipt is storeBedrockApiKeyLogin in src/models/roads/bedrock/bedrockLogin.ts`)
    check(`${id}: storing the key sent nothing to Amazon Bedrock`, hits.length === before, JSON.stringify(hits.slice(before).map(hit => hit.path)))
  }

  const signInHome = join(ROOT, 'sign-in-card-120x50')
  seedFirstRun(signInHome, [CWD])
  writeFileSync(join(signInHome, 'settings.json'), JSON.stringify({ view: { reducedMotion: true }, activity: { tips: { enabled: false } } }))
  const composer = (data: string): Send => ({ ...gate('? for shortcuts', data), awaitPattern: '(?s)\\A(?!.*Mercury · logins)' })
  const signInCard = await ptyLeg('sign-in-card-120x50', signInHome, { ...ptyEnv(signInHome), MERCURY_SIGN_IN_STAND_IN: `http://127.0.0.1:${standIn.port}` }, [
    faceGate('\r', 'face'),
    composer('/logins compat/cloudflare-workers-ai\r'),
    gate('↵ sign in · tab to search', '\r'),
    gate('Cloudflare API token', SIGN_IN_TOKEN),
    gate(MASKED_TOKEN, ESC, 'token'),
    gate('↵ sign in · tab to search', ESC),
    composer('/logins compat/perplexity\r'),
    gate('↵ sign in · tab to search', '\r'),
    gate('Your Perplexity email address', 'proof@fixture.example\r'),
    gate('The code Perplexity emailed you', ONE_TIME_CODE),
    witness(ONE_TIME_CODE, 'code'),
  ], ONE_TIME_CODE, 120, 50)
  const cardOf = (mark: string): string => (signInCard.marks.get(mark) ?? '').replace(/^[\s\S]*?(?=Mercury · logins)/, '')
  const typedToken = cardOf('token')
  const typedCode = cardOf('code')
  check('sign-in-card: every send delivered', signInCard.result.status === 0, `${signInCard.result.stderr.slice(-800)} · a gate text never painted; rerun with --frames <dir> and read the marks`)
  check('a token typed into a sign-in card is masked in its field but for its last four characters, and is nowhere on the screen', squeeze(typedToken).includes(squeeze('Cloudflare API token') + MASKED_TOKEN) && !squeeze(typedToken).includes(SIGN_IN_TOKEN), excerpt(typedToken))
  check('a one-time code typed into a sign-in card stands in its field as it was typed', squeeze(typedCode).includes(squeeze('The code Perplexity emailed you') + ONE_TIME_CODE), excerpt(typedCode))

  const alone = await headless('variable-alone', { AWS_BEARER_TOKEN_BEDROCK: ENV_KEY }, [])
  check('AWS_BEARER_TOKEN_BEDROCK alone makes no default: the run asks for a model, as with no sign-in, and sends nothing', alone.code !== 0 && alone.said.includes('choose a model') && alone.hits.length === 0, `${alone.said.slice(-600)} · the default's candidates read presenceSignedIn and userWordStands in src/models/roads/providerUsage.ts`)
  const picked = await headless('variable-model', { AWS_BEARER_TOKEN_BEDROCK: ENV_KEY }, ['--model', GLOBAL])
  check(`the same home with --model ${GLOBAL} sends the turn on that key and prints the answer`, picked.code === 0 && picked.said.includes(SETTLED) && picked.hits.length === 1 && picked.hits[0]!.authorization === `Bearer ${ENV_KEY}` && picked.hits[0]!.body.model === 'global.amazon.ergo-1.0', `${picked.said.slice(-600)} ${JSON.stringify(picked.hits.map(hit => [hit.path, hit.authorization, hit.body.model]))}`)
  const stored = await headless('stored-key', {}, [], homes.get('region')!)
  check('the key stored on the card makes Amazon Ergo the default, and the turn carries that key', stored.code === 0 && stored.said.includes(SETTLED) && stored.hits.length === 1 && stored.hits[0]!.authorization === `Bearer ${CARD_KEY}` && stored.hits[0]!.body.model === 'global.amazon.ergo-1.0', `${stored.said.slice(-600)} ${JSON.stringify(stored.hits.map(hit => [hit.path, hit.authorization, hit.body.model]))}`)
  const regionHome = homes.get('region')!
  const bornBefore = await inProject('born-before', ['run', 'say the word'], {}, regionHome)
  const beforeId = newestSession(regionHome)
  const bornBeforeToo = await inProject('born-before-too', ['run', 'say the word'], {}, regionHome)
  check('premise: two sessions in the project are born on Amazon Ergo on the stored key before the sign-out', [bornBefore, bornBeforeToo].every(run => run.code === 0 && run.hits.length === 1 && run.hits[0]!.authorization === `Bearer ${CARD_KEY}`) && beforeId !== newestSession(regionHome), JSON.stringify([bornBefore, bornBeforeToo].map(run => run.hits.map(hit => hit.authorization))))
  await built('logout', ['auth', 'logout'], {}, homes.get('region')!)
  const afterLogout = await headless('after-logout', { AWS_BEARER_TOKEN_BEDROCK: ENV_KEY }, [], homes.get('region')!)
  check('after the card stored a key and mercury auth logout signed out, the variable still exported is no word: the run asks for a model and sends nothing', afterLogout.code !== 0 && afterLogout.said.includes('choose a model') && afterLogout.hits.length === 0, `${afterLogout.said.slice(-600)} · userWordStands in src/models/roads/providerUsage.ts`)
  const continueEnv: NodeJS.ProcessEnv = { ...ptyEnv(regionHome), AWS_BEARER_TOKEN_BEDROCK: ENV_KEY }
  delete continueEnv.ANTHROPIC_API_KEY
  const pickHome = join(ROOT, 'pick-again-120x50')
  cpSync(regionHome, pickHome, { recursive: true })
  const beforeContinue = hits.length
  const continued = await ptyLeg('continue-after-logout-120x50', regionHome, continueEnv, [faceGate(`${ESC}[B`, 'face'), gate('❯ Continue Last Session', '\r'), gate('? for shortcuts', 'hello\r', 'chat'), witness('choose a model · /model', 'answer')], 'choose a model · /model', 120, 50)
  const continuedAnswer = continued.marks.get('answer') ?? ''
  check(`after mercury auth logout, with AWS_BEARER_TOKEN_BEDROCK exported, Continue Last Session on a session born on Amazon Ergo says the variable is set and is no sign-in since the sign-out, names /model and not --model, and "hello" sends Amazon Bedrock nothing (base: "the session's model … has no credential here")`, continued.result.status === 0 && squeeze(chatPane(continuedAnswer)).includes(squeeze(`▲ Amazon Bedrock was signed out after the session's model ${GLOBAL} was chosen, and AWS_BEARER_TOKEN_BEDROCK is set, not a sign-in — the first model send picks the neutral default; /model chooses`)) && !continuedAnswer.includes('--model') && !continuedAnswer.includes('no credential') && hits.length === beforeContinue, `${continued.result.stderr.slice(-400)} ${excerpt(continuedAnswer)} requests: ${JSON.stringify(hits.slice(beforeContinue).map(hit => hit.authorization))} · choiceWithdrawn in src/models/roads/providerUsage.ts, read by the resume road in src/daemon/concourse-workers/admit.ts`)
  const beforePick = hits.length
  const pick = await ptyLeg('pick-again-120x50', pickHome, { ...continueEnv, MERCURY_CONFIG_DIR: pickHome, MERCURY_DAEMON_DIR: join(pickHome, 'daemon') }, [faceGate(`${ESC}[B`, 'face'), gate('❯ Continue Last Session', '\r'), gate('? for shortcuts', 'hello\r', 'chat'), gate('choose a model · /model', `${'\x7f'.repeat('hello'.length)}/model ${GLOBAL}\r`, 'refused'), gate('Model now:', 'hello\r', 'picked'), witness(SETTLED, 'settled')], SETTLED, 120, 50)
  const pickedAgain = hits.slice(beforePick)
  check(`in that session /model ${GLOBAL} chooses Amazon Ergo again, and the next "hello" runs on AWS_BEARER_TOKEN_BEDROCK with no refusal`, pick.result.status === 0 && (pick.marks.get('settled') ?? '').includes(SETTLED) && pickedAgain.length === 1 && pickedAgain[0]!.authorization === `Bearer ${ENV_KEY}`, `${pick.result.stderr.slice(-300)} ${excerpt(pick.marks.get('picked') ?? '')} requests: ${JSON.stringify(pickedAgain.map(hit => hit.authorization))} · /model sends set-model, which src/daemon/session-seat/model.ts applies when the record's count is not the current one, and the runner's applySeatModel stamps the choice now`)
  const resumedBefore = await inProject('resume-before', ['run', '--resume', beforeId, '--format', 'rows', 'say the word'], { AWS_BEARER_TOKEN_BEDROCK: ENV_KEY }, regionHome)
  check(`a headless --resume of a session from before the sign-out says its model is not usable and that no default model is set, and sends Amazon Bedrock nothing (base: it resumed on ${GLOBAL} with the variable's key)`, resumedBefore.hits.length === 0 && resumedBefore.said.includes(`The resumed session's model '${GLOBAL}' is not usable (Amazon Bedrock was signed out after it was chosen, and AWS_BEARER_TOKEN_BEDROCK is set, not a sign-in), and no default model is set; name one with --model.`), `${resumedBefore.said.slice(-600)} requests: ${JSON.stringify(resumedBefore.hits.map(hit => hit.authorization))} · resolveHeadlessModel in src/daemon/runner/model.ts asks choiceWithdrawn with the count the transcript's model row holds`)
  const newestBeforeRename = newestSession(regionHome)
  const renamed = await inProject('continue-named-again', ['run', '--continue', '--model', GLOBAL, 'say the word'], { AWS_BEARER_TOKEN_BEDROCK: ENV_KEY }, regionHome)
  check('mercury run --continue --model on that same session, with only the variable set, names Amazon Ergo again and runs on the variable', newestBeforeRename === beforeId && renamed.code === 0 && renamed.said.includes(SETTLED) && renamed.hits.length === 1 && renamed.hits[0]!.authorization === `Bearer ${ENV_KEY}`, `newest ${newestBeforeRename} · ${renamed.said.slice(-600)} ${JSON.stringify(renamed.hits.map(hit => [hit.authorization, hit.body.model]))}`)
  const namedAfter = await inProject('named-after', ['run', 'say the word', '--model', GLOBAL], { AWS_BEARER_TOKEN_BEDROCK: ENV_KEY }, regionHome)
  const continuedAfter = await inProject('continue-after', ['run', '--continue', 'say the word'], { AWS_BEARER_TOKEN_BEDROCK: ENV_KEY }, regionHome)
  check('a session started on the variable after the sign-out resumes on Amazon Ergo with a headless --continue, on the variable', namedAfter.code === 0 && namedAfter.hits.length === 1 && continuedAfter.code === 0 && continuedAfter.said.includes(SETTLED) && continuedAfter.hits.length === 1 && continuedAfter.hits[0]!.authorization === `Bearer ${ENV_KEY}` && continuedAfter.hits[0]!.body.model === 'global.amazon.ergo-1.0', `${continuedAfter.said.slice(-600)} ${JSON.stringify(continuedAfter.hits.map(hit => [hit.authorization, hit.body.model]))} · the transcript's model row carries the sign-out count (saveSessionModel in src/sessions/transcripts/sessionListings.ts)`)
  const health = await built('health', ['health', '--json'], { AWS_BEARER_TOKEN_BEDROCK: ENV_KEY })
  const healthChecks = (JSON.parse(health.stdout) as { sections: Array<{ checks: Array<{ id: string; status: string; evidence?: string }> }> }).sections.flatMap(section => section.checks)
  const noTurnWarn = healthChecks.find(row => row.status === 'warn' && /no provider is signed in|no turn can run/i.test(String(row.evidence ?? '')))
  const routesToBedrock = healthChecks.filter(row => /routes to (amazon )?bedrock/i.test(String(row.evidence ?? '')))
  check('with the variable alone, mercury health says no turn can run, and does not say the session routes to Amazon Bedrock', noTurnWarn !== undefined && routesToBedrock.length === 0, `${JSON.stringify({ noTurnWarn, routesToBedrock })} · signedInPresences in src/models/roads/providerUsage.ts, read by routedAuthFamily in src/platform/health/sections/auth.ts`)
  const keylessHome = join(ROOT, 'keyless-120x40')
  seedFirstRun(keylessHome, [CWD])
  writeFileSync(join(keylessHome, 'settings.json'), JSON.stringify({ view: { reducedMotion: true }, activity: { tips: { enabled: false } } }))
  const keylessEnv = ptyEnv(keylessHome)
  delete keylessEnv.ANTHROPIC_API_KEY
  keylessEnv.AWS_BEARER_TOKEN_BEDROCK = ENV_KEY
  const beforeKeyless = hits.length
  const keyless = await ptyLeg('keyless-120x40', keylessHome, keylessEnv, [faceGate('\r', 'face'), gate('? for shortcuts', 'hello\r', 'chat'), witness('choose a model · /model', 'answer')], 'choose a model · /model', 120, 40)
  const keylessAnswer = (keyless.marks.get('answer') ?? '').replace(/\s+/g, ' ')
  check('in a new interactive session with only AWS_BEARER_TOKEN_BEDROCK exported, the prompt meets no model and a sign-in is asked for, and Amazon Bedrock is sent nothing', keyless.result.status === 0 && keylessAnswer.includes('choose a model · /model') && keylessAnswer.includes('not signed in · /logins') && hits.length === beforeKeyless, `${keyless.result.stderr.slice(-400)} ${excerpt(keyless.marks.get('answer') ?? '')} requests: ${hits.length - beforeKeyless} · defaultWorkerModelId and unnamedLaunchNoAccount in src/screen/concourse-model/workerModels.ts ask namedOnlyFamilies and anyProviderSignedIn in src/models/roads/providerUsage.ts`)
  const switchHome = join(ROOT, 'switch-120x50')
  seedFirstRun(switchHome, [CWD])
  writeFileSync(join(switchHome, 'settings.json'), JSON.stringify({ view: { reducedMotion: true }, activity: { tips: { enabled: false } } }))
  const switched = await ptyLeg('switch-120x50', switchHome, { ...ptyEnv(switchHome), AWS_BEARER_TOKEN_BEDROCK: ENV_KEY }, [faceGate('\r', 'face'), gate('? for shortcuts', '/defaultprovider bedrock\r'), witness('Default provider set to Amazon Bedrock', 'receipt')], 'Default provider set to Amazon Bedrock', 120, 50)
  const switchReceipt = (switched.marks.get('receipt') ?? '').replace(/\s+/g, ' ')
  check('in a session, /defaultprovider bedrock with only the variable set makes Amazon Ergo the default', switched.result.status === 0 && switchReceipt.includes('Default provider set to Amazon Bedrock — default model now bedrock/global.amazon.ergo-1.0'), `${switched.result.stderr.slice(-400)} ${excerpt(switched.marks.get('receipt') ?? '')}`)
  await built('switch-logout', ['auth', 'logout'], {}, switchHome)
  const afterSwitchLogout = await headless('after-switch-logout', { AWS_BEARER_TOKEN_BEDROCK: ENV_KEY }, [], switchHome)
  check('and after mercury auth logout that switch no longer stands: the run asks for a model and sends nothing', afterSwitchLogout.code !== 0 && afterSwitchLogout.said.includes('choose a model') && afterSwitchLogout.hits.length === 0, `${afterSwitchLogout.said.slice(-600)} · userWordStands in src/models/roads/providerUsage.ts, withdrawnSwitchAt and recordSignOut in src/models/sign-in/account-ledger/signInLedger.ts`)
  const pinHome = join(ROOT, 'pinned-default-120x50')
  seedFirstRun(pinHome, [CWD])
  await built('pin-logout', ['auth', 'logout'], {}, pinHome)
  writeFileSync(join(pinHome, 'settings.json'), JSON.stringify({ view: { reducedMotion: true }, activity: { tips: { enabled: false } }, engine: { model: GLOBAL } }))
  const pinEnv: NodeJS.ProcessEnv = { ...ptyEnv(pinHome), AWS_BEARER_TOKEN_BEDROCK: ENV_KEY }
  delete pinEnv.ANTHROPIC_API_KEY
  const beforePin = hits.length
  const pinned = await ptyLeg('pinned-default-120x50', pinHome, pinEnv, [faceGate('\r', 'face'), gate('? for shortcuts', 'hello\r', 'chat'), witness('choose a model · /model', 'answer')], 'choose a model · /model', 120, 50)
  const pinnedAnswer = pinned.marks.get('answer') ?? ''
  check(`with only the variable set, a default written into settings by hand after a counted sign-out is passed over, and the new chat says so and what picks it again (base: no word of it)`, pinned.result.status === 0 && squeeze(chatPane(pinnedAnswer)).includes(squeeze(`▲ the saved default ${GLOBAL} is passed over: ${PASSED_OVER}; /model or /defaultprovider bedrock picks it again`)) && hits.length === beforePin, `${pinned.result.stderr.slice(-300)} ${excerpt(chatPane(pinnedAnswer))} · passedOverDefaultNote in src/daemon/switchboard/bornSession.ts hands the receipt to the birth, beside birthFallbackModel's`)
  const pinHealth = await built('pin-health', ['health', '--json'], { AWS_BEARER_TOKEN_BEDROCK: ENV_KEY }, pinHome)
  const pinRow = (JSON.parse(pinHealth.stdout) as { sections: Array<{ checks: Array<{ id: string; evidence?: string; detail?: string }> }> }).sections.flatMap(section => section.checks).find(row => row.id === 'model')
  check('mercury health says the settings pin is passed over and what picks it again, not that the live session overrides it', String(pinRow?.evidence).includes(`settings pin ${GLOBAL} is passed over: ${PASSED_OVER}`) && String(pinRow?.detail).includes('/model or /defaultprovider bedrock picks it again'), `${JSON.stringify(pinRow)} · modelCheck in src/platform/health/sections/settings/model.ts`)
  const statedHome = join(ROOT, 'run-stated-output')
  mkdirSync(statedHome, { recursive: true })
  writeFileSync(join(statedHome, 'settings.json'), JSON.stringify({ models: { [GLOBAL]: { maxOutputTokens: 16_000 } } }))
  const stated = await headless('stated-output', { AWS_BEARER_TOKEN_BEDROCK: ENV_KEY }, ['--model', GLOBAL], statedHome)
  check('a stated models["bedrock/global.amazon.ergo-1.0"].maxOutputTokens of 16,000 is the ask on the wire', stated.hits.length === 1 && stated.hits[0]!.body.max_completion_tokens === 16_000, `${JSON.stringify(stated.hits.map(hit => hit.body.max_completion_tokens))} · statedAskFloor in getModelMaxOutputTokens (src/models/facts/capabilities.ts)`)
  for (const [refusal, words] of [
    ['access', 'add bedrock:InvokeModel and bedrock:InvokeModelWithResponseStream on the two Amazon Ergo inference profiles and the foundation model amazon.ergo-1.0 to that identity in the AWS console, then retry.'],
    ['throttle', 'to reserve less, set models["bedrock/global.amazon.ergo-1.0"].maxOutputTokens in settings below 32,000 (8,192 at least); when this keeps happening, request a quota increase for the model from AWS.'],
    ['key', 'Put a current key in AWS_BEARER_TOKEN_BEDROCK, which wins over a key stored with /logins bedrock, or set MERCURY_BEDROCK_REGION to the Region that issued it.'],
  ] as const) {
    answer = refusal
    const refused = await headless(`refused-${refusal}`, { AWS_BEARER_TOKEN_BEDROCK: ENV_KEY }, ['--model', GLOBAL])
    answer = 'text'
    check(`Amazon's ${refusal} refusal prints the sentence that says what to do${refusal === 'key' ? ', with the echoed key replaced' : ''}`, refused.code !== 0 && squeeze(refused.said).includes(squeeze(words)) && (refusal !== 'key' || (refused.said.includes('fixture: the security token [redacted] included') && !refused.said.includes(ENV_KEY))), `${refused.said.slice(-900)} · the sentences are in bedrockLaneProfile and bedrockEvents (src/models/roads/bedrock/bedrockCallModel.ts)`)
  }
  const gateway = await startFixtureApi([{ kind: 'text', text: 'GATEWAY-DRIVE-SETTLED' }], {})
  try {
    const viaGateway = await headless('gateway', { ANTHROPIC_BASE_URL: gateway.url, ANTHROPIC_API_KEY: FIXTURE_API_KEY, AWS_BEARER_TOKEN_BEDROCK: ENV_KEY }, ['--model', GATEWAY_ID])
    const sent = gateway.messageRequests().map(request => (request.body as Record<string, unknown>).model)
    check(`with ANTHROPIC_BASE_URL at a gateway, ${GATEWAY_ID} rides the home lane to the gateway and Amazon Bedrock is sent nothing`, viaGateway.said.includes('GATEWAY-DRIVE-SETTLED') && sent.includes(GATEWAY_ID) && viaGateway.hits.length === 0, `${viaGateway.said.slice(-600)} gateway saw ${JSON.stringify(sent)} · heldIds and qualifiedIdSpaceOf in src/models/roads/idSpaces.ts`)
  } finally {
    await gateway.close()
  }
} finally {
  standIn.stop(true)
  rmSync(ROOT, { recursive: true, force: true })
}
console.log(`${failures} failures`)
process.exit(failures === 0 ? 0 : 1)
