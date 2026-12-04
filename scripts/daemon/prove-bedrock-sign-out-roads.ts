#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const DIST = builtDist()
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'bedrock-sign-out-roads-')))
const home = join(SCRATCH, 'home')
const daemonDir = join(SCRATCH, 'daemon')
const work = join(SCRATCH, 'work')
for (const d of [home, daemonDir, work]) mkdirSync(d, { recursive: true })
process.env.MERCURY_CONFIG_DIR = home
process.env.MERCURY_DAEMON_DIR = daemonDir
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const WITHHELD = ['MERCURY_HOME', 'CI', 'NODE_ENV', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'MERCURY_OAUTH_TOKEN', 'OPENAI_API_KEY', 'ZAI_API_KEY', 'OPENROUTER_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'HF_TOKEN', 'AWS_BEARER_TOKEN_BEDROCK', 'MERCURY_MODEL', 'MERCURY_CONCOURSE_WORKER', 'MERCURY_WARM_RUNNER', 'MERCURY_SATURN_DISABLE']
for (const name of WITHHELD) delete process.env[name]
writeFileSync(join(work, 'README.md'), '# Bedrock sign-out roads\n')
for (const args of [['init', '-q'], ['add', '-A'], ['-c', 'user.email=fixture@example.invalid', '-c', 'user.name=fixture', 'commit', '-q', '-m', 'fixture']]) spawnSync('git', ['-C', work, ...args])
seedFirstRun(home, [work])

const { daemonControlRpc } = await import('../../src/daemon/control/controlSocket.ts')
const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const { storeBedrockApiKeyLogin } = await import('../../src/models/roads/bedrock/bedrockLogin.ts')
const { switchDefaultProvider } = await import('../../src/models/facts/defaultProviderRung.ts')
const { getProjectDir } = await import('../../src/sessions/transcripts/paths.ts')
const { persistModelChoice } = await import('../../src/commands/model/persistModelChoice.ts')

const GLOBAL = 'bedrock/global.amazon.ergo-1.0'
const CARD_KEY = 'proof-key-bedrock-card-fixture-not-a-real-key'
const ENV_KEY = 'proof-key-bedrock-env-fixture-not-a-real-key'
const VARIABLE = `Bearer ${ENV_KEY}`
const SETTLED = 'ERGO-ROADS-SETTLED'
const KEY_ASK = `Amazon Bedrock was signed out after ${GLOBAL} was chosen, and AWS_BEARER_TOKEN_BEDROCK is set, not a sign-in: /model or /defaultprovider bedrock picks it again (--model on a headless run).`

let failures = 0
function check(label: string, ok: boolean, detail = '', hint = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}${!ok && hint ? ` — to fix: ${hint}` : ''}`)
}
const section = (title: string): void => console.log(`\n${title}`)
const wait = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))
async function until(cond: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms
  for (;;) {
    try {
      if (cond()) return true
    } catch {}
    if (Date.now() > deadline) return false
    await wait(200)
  }
}

type Hit = { authorization: string | null; model: unknown; said: string }
const hits: Hit[] = []
const standIn = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req: Request) {
  const raw = req.method === 'POST' ? await req.text() : ''
  const body = (() => { try { return JSON.parse(raw) as Record<string, unknown> } catch { return {} } })()
  hits.push({ authorization: req.headers.get('authorization'), model: body.model, said: raw })
  const chunk = (fields: Record<string, unknown>): string => `data: ${JSON.stringify({ id: 'chatcmpl-roads', object: 'chat.completion.chunk', created: 1, model: body.model, ...fields })}\n\n`
  const stream = chunk({ choices: [{ index: 0, delta: { role: 'assistant', content: SETTLED }, finish_reason: null }] })
    + chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    + chunk({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 4, total_tokens: 124 } })
    + 'data: [DONE]\n\n'
  return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
} })
const SEAM = `http://127.0.0.1:${standIn.port}/openai/v1`
const carriedVariable = (since: number): Hit[] => hits.slice(since).filter(hit => hit.authorization === VARIABLE)
const QUIET = { MERCURY_CACHE_CLOCK: '0', MERCURY_PARTY: '0', MERCURY_TERMINAL_TITLE: '0', MERCURY_TURN_RECEIPT: '0', MERCURY_VERIFY_EVIDENCE: '0', MERCURY_BOOT_PREFLIGHT: '0', MERCURY_MAX_RETRIES: '0' }
const productEnv = (extra: Record<string, string>, configHome = home): NodeJS.ProcessEnv => ({ PATH: process.env.PATH ?? '', TMPDIR: process.env.TMPDIR ?? tmpdir(), HOME: configHome, MERCURY_CONFIG_DIR: configHome, MERCURY_DAEMON_DIR: configHome === home ? daemonDir : join(configHome, 'daemon'), MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', BROWSER: '/usr/bin/true', ANTHROPIC_BASE_URL: 'http://127.0.0.1:1', MERCURY_BEDROCK_API_BASE: SEAM, ...QUIET, ...extra })

function cli(tag: string, argv: string[], extra: Record<string, string>, configHome = home): Promise<{ code: number | null; said: string; since: number }> {
  const since = hits.length
  return new Promise(resolve => {
    const child = spawn(nodeBinPath(), [DIST, ...argv], { cwd: work, env: productEnv(extra, configHome), stdio: ['ignore', 'pipe', 'pipe'] })
    let said = ''
    child.stdout.on('data', (chunk: Buffer) => (said += chunk.toString('utf8')))
    child.stderr.on('data', (chunk: Buffer) => (said += chunk.toString('utf8')))
    const wall = setTimeout(() => child.kill('SIGKILL'), 120_000)
    child.on('close', code => {
      clearTimeout(wall)
      console.log(`    ${tag} (exit ${code}): ${said.trim().split('\n').slice(-2).join(' / ').slice(0, 360)}`)
      resolve({ code, said, since })
    })
  })
}

function newestSession(): string {
  const projects = join(home, 'projects')
  const transcripts = readdirSync(projects).flatMap(dir => readdirSync(join(projects, dir)).filter(name => /^[0-9a-f-]{36}\.jsonl$/.test(name)).map(name => join(projects, dir, name)))
  return (transcripts.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0] ?? '').replace(/^.*[\\/]/, '').replace(/\.jsonl$/, '')
}

type Rec = { runnerId: string; sessionId: string; title?: string; pid?: number; lastDeliveryAt?: number; lastTurnSettledAt?: number; endedAt?: number }
function records(): Rec[] {
  try {
    return Object.values((JSON.parse(readFileSync(join(daemonDir, 'concourse-workers.json'), 'utf8')) as { workers: Record<string, Rec> }).workers)
  } catch {
    return []
  }
}
const recordOf = (sid: string): Rec | undefined => records().find(rec => rec.sessionId === sid && rec.endedAt === undefined)
function busy(sid: string): boolean {
  try {
    return (JSON.parse(readFileSync(join(daemonDir, 'session-facts', `${sid}.json`), 'utf8')) as { busy?: boolean }).busy !== false
  } catch {
    return true
  }
}
function transcript(sid: string): string {
  const file = join(getProjectDir(work), `${sid}.jsonl`)
  return existsSync(file) ? readFileSync(file, 'utf8').replace(/\\u2014/g, '—').replace(/\\"/g, '"') : ''
}
function settledAfter(sid: string, deliveredAfter: number): boolean {
  const rec = recordOf(sid)
  return rec !== undefined && (rec.lastDeliveryAt ?? 0) >= deliveredAfter && (rec.lastTurnSettledAt ?? 0) >= (rec.lastDeliveryAt ?? 1) && !busy(sid)
}
async function say(prompt: string, target?: string): Promise<{ ok?: boolean; sessionId?: string; error?: string }> {
  return (await daemonControlRpc({ op: 'sessionDispatch', clientMessageId: `roads-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, prompt, workspaceDir: work, ...(target !== undefined ? { targetSessionId: target } : { title: 'Bedrock roads', model: GLOBAL }) } as never, { timeoutMs: 30_000 })) as { ok?: boolean; sessionId?: string; error?: string }
}
async function turn(prompt: string, sid: string): Promise<{ carried: number; settled: boolean; reply: { ok?: boolean; error?: string } }> {
  const since = hits.length
  const at = Date.now()
  const reply = await say(prompt, sid)
  const settled = await until(() => settledAfter(sid, at), 90_000)
  return { carried: carriedVariable(since).length, settled, reply }
}
const lastWords = (sid: string): string => transcript(sid).split('\n').filter(line => line.trim() !== '').slice(-3).join('\n').slice(-700)

const logPath = join(SCRATCH, 'daemon.log')
let daemon: ChildProcess | null = null
const guard = setTimeout(() => {
  console.log('\nTIMEOUT — prove-bedrock-sign-out-roads exceeded 600s')
  daemon?.kill('SIGKILL')
  process.exit(1)
}, 600_000)
guard.unref?.()

console.log(`after a sign-out nothing is billed to AWS_BEARER_TOKEN_BEDROCK for a model the user did not choose again — five roads on the bundle ${DIST}; Amazon Bedrock is a stand-in at ${SEAM}`)
try {
  section('§1 a resume made without the variable does not renew the choice for the next resume made with it')
  await storeBedrockApiKeyLogin(CARD_KEY, { env: {} })
  const born = await cli('born on the stored key', ['run', '--model', GLOBAL, 'say the word'], {})
  check('premise: a headless session is born on Amazon Ergo on the stored key', born.code === 0 && hits.slice(born.since).some(hit => hit.authorization === `Bearer ${CARD_KEY}`), born.said.slice(-400))
  await cli('sign out', ['auth', 'logout'], {})
  const keyless = await cli('continue without the variable', ['run', '--continue', 'say the word'], {})
  check('premise: the resume without the variable sends nothing', keyless.code !== 0 && hits.length === keyless.since, keyless.said.slice(-400))
  const resumed = await cli('continue with the variable', ['run', '--continue', '--format', 'rows', 'say the word'], { AWS_BEARER_TOKEN_BEDROCK: ENV_KEY })
  const notice = resumed.said.split('\n').find(line => line.includes('is not usable')) ?? ''
  check('the next resume, with AWS_BEARER_TOKEN_BEDROCK exported, sends Amazon Bedrock nothing on the variable and says the model is not usable', carriedVariable(resumed.since).length === 0 && notice !== '', `${carriedVariable(resumed.since).length} request(s) carried the variable; ${resumed.said.slice(-500)}`, 'the runner keeps the count the model was read with (seatSession.ts writes the transcript row with it), and bedrockCallModel asks withdrawnRequestFamily before it sends the variable')
  if (notice !== '') console.log(`    notice: ${notice.slice(0, 400)}`)
  const chosen = await cli('Amazon Ergo named again', ['run', '--model', GLOBAL, 'say the word'], { AWS_BEARER_TOKEN_BEDROCK: ENV_KEY })
  const chosenCarried = carriedVariable(chosen.since).length
  const again = newestSession()
  const resumedById = await cli('resume by id', ['run', '--resume', again, 'say the word'], { AWS_BEARER_TOKEN_BEDROCK: ENV_KEY })
  check('Amazon Ergo named again after the sign-out runs on the variable, and so does mercury run --resume <id> of that session', chosen.code === 0 && chosenCarried === 1 && resumedById.code === 0 && resumedById.said.includes(SETTLED) && carriedVariable(resumedById.since).length === 1, resumedById.said.slice(-500), "listingFactsOf (conversationRecovery.ts) carries the listing's modelSignOuts, so a resume by id reads the count the model was chosen under")

  section('§2–§5 a daemon started with the variable exported; a key stored; a session on Amazon Ergo and a routine scheduled; then a sign-out')
  await storeBedrockApiKeyLogin(CARD_KEY, { env: { AWS_BEARER_TOKEN_BEDROCK: ENV_KEY } })
  daemon = spawn(nodeBinPath(), [DIST, 'daemon', 'run', work], { cwd: work, env: productEnv({ AWS_BEARER_TOKEN_BEDROCK: ENV_KEY, MERCURY_DAEMON_OWNER_FD: '3', MERCURY_DAEMON_OWNER_PID: String(process.pid) }), stdio: ['ignore', openSync(logPath, 'a'), openSync(logPath, 'a'), 'pipe'] })
  let answered = false
  for (let tries = 0; tries < 150 && !answered; tries++) {
    answered = (await daemonControlRpc({ op: 'ping' }).catch(() => ({ ok: false }))).ok === true
    if (!answered) await wait(200)
  }
  check('the daemon from the bundle answers', answered, `read ${logPath}`)
  const bornAt = Date.now()
  const bornSince = hits.length
  const opened = await say('say the word')
  const open = opened.sessionId ?? ''
  check('premise: the session is born on Amazon Ergo and its turn carries the variable, which wins over the stored key', opened.ok === true && (await until(() => settledAfter(open, bornAt), 90_000)) && hits.slice(bornSince).some(hit => hit.authorization === VARIABLE), JSON.stringify({ opened, hits: hits.slice(bornSince) }))
  const dueAt = Date.now() + 25_000
  const scheduled = (await daemonControlRpc({ op: 'sessionControl', action: 'set-schedule', sessionId: open, by: 'operator', scheduleEdit: { op: 'add', schedule: { when: { kind: 'at', atMs: dueAt, spelling: 'in 25s' }, action: { kind: 'birth', birth: { workspaceDir: work, modelKey: GLOBAL, presence: 'headless', opening: 'say the word', title: 'Routine on Ergo' } }, title: 'roads-routine' } } } as never, { timeoutMs: 10_000 })) as { ok?: boolean; outcome?: string; detail?: string }
  check('premise: a routine that births a session on Amazon Ergo is scheduled before the sign-out', scheduled.ok === true && scheduled.outcome === 'applied', JSON.stringify(scheduled))
  await cli('sign out', ['auth', 'logout'], {})

  section('§2 a session that stays open through the sign-out')
  const stayed = await turn('hello after the sign-out', open)
  check('its next turn sends Amazon Bedrock nothing on the variable, and the turn says why and what picks the model again', stayed.settled && stayed.carried === 0 && transcript(open).includes(KEY_ASK), `${stayed.carried} request(s) carried the variable; ${lastWords(open)}`, 'bedrockCallModel asks withdrawnRequestFamily with the count the session chose its model under before it sends the variable')

  section('§4 a runner the daemon revives')
  const pid = recordOf(open)?.pid
  if (pid !== undefined) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  }
  await until(() => { try { process.kill(pid ?? 0, 0); return false } catch { return true } }, 10_000)
  const revived = await turn('hello after the runner died', open)
  check('the revived runner sends Amazon Bedrock nothing on the variable', pid !== undefined && revived.settled && revived.carried === 0 && recordOf(open)?.pid !== pid, `${revived.carried} request(s) carried the variable; pid ${pid} → ${recordOf(open)?.pid}; ${lastWords(open)}`, "the revived runner's spec carries the record's count (buildConcourseWorkerSpec modelSignOuts), so the ask in bedrockCallModel reads the choice, not the revival")

  section('§3 /clear in that session')
  const cleared = (await daemonControlRpc({ op: 'sessionAdmit', workspaceDir: work, isolation: 'shared', by: 'operator', bornBlank: true, model: GLOBAL, vacatingSessionId: open } as never, { timeoutMs: 60_000 })) as { ok?: boolean; sessionId?: string; error?: string }
  const fresh = cleared.sessionId ?? ''
  const afterClear = fresh === '' ? { carried: 0, settled: false, reply: {} } : await turn('hello in the cleared chat', fresh)
  const warmClaim = readFileSync(logPath, 'utf8').includes(`takes session ${fresh}`)
  check(`the fresh chat /clear births with the cleared model (${warmClaim ? 'on a warm runner the daemon claims' : 'on a cold runner'}) sends Amazon Bedrock nothing on the variable`, cleared.ok === true && afterClear.settled && afterClear.carried === 0, `${JSON.stringify(cleared)}; ${afterClear.carried} request(s) carried the variable; ${fresh === '' ? '' : lastWords(fresh)}`, "the admission carries the cleared session's count where the named model is the cleared session's own (admit.ts), and the warm claim passes it as model_sign_outs")

  section('§5 a scheduled routine')
  const routineSince = hits.length
  const routineBorn = await until(() => records().some(rec => rec.title === 'Routine on Ergo'), Math.max(0, dueAt - Date.now()) + 75_000)
  const routine = records().find(rec => rec.title === 'Routine on Ergo')?.sessionId ?? ''
  const routineSettled = routine !== '' && (await until(() => settledAfter(routine, dueAt), 90_000))
  check('the session the routine births sends Amazon Bedrock nothing on the variable', routineBorn && routineSettled && carriedVariable(routineSince).length === 0, `born ${routineBorn}, settled ${routineSettled}; ${carriedVariable(routineSince).length} request(s) carried the variable; ${routine === '' ? readFileSync(logPath, 'utf8').slice(-600) : lastWords(routine)}`, 'the routine keeps the count it was scheduled under (saturn birth spec modelSignOuts) and the admission carries it')

  section('§6 Amazon Ergo chosen again after a sign-out runs on the variable with no refusal')
  const picked = (await daemonControlRpc({ op: 'sessionControl', action: 'set-model', sessionId: open, by: 'operator', model: GLOBAL } as never, { timeoutMs: 30_000 })) as { ok?: boolean; outcome?: string }
  const afterPick = await turn('hello after /model', open)
  check('/model naming Amazon Ergo in that session (the set-model it sends) runs the next turn on the variable', picked.ok === true && afterPick.settled && afterPick.carried === 1, `${JSON.stringify(picked)}; ${afterPick.carried} request(s) carried the variable; ${lastWords(open)}`)
  await cli('sign out', ['auth', 'logout'], {})
  const refusedAgain = await turn('hello after another sign-out', open)
  switchDefaultProvider('bedrock')
  const afterSwitch = await turn('hello after /defaultprovider bedrock', open)
  check('after another sign-out the session is refused at the key again, and /defaultprovider bedrock (the switch it records) runs the next turn on the variable', refusedAgain.settled && refusedAgain.carried === 0 && afterSwitch.settled && afterSwitch.carried === 1, `${refusedAgain.carried} then ${afterSwitch.carried} request(s) carried the variable; ${lastWords(open)}`)
  await cli('sign out', ['auth', 'logout'], {})
  const refusedThird = await turn('hello after a third sign-out', open)
  await storeBedrockApiKeyLogin(CARD_KEY, { env: { AWS_BEARER_TOKEN_BEDROCK: ENV_KEY } })
  const afterStore = await turn('hello after /logins bedrock', open)
  const storedOnly = await cli('stored key without the variable', ['run', '--model', GLOBAL, 'say the word'], {})
  check('after a third sign-out a key stored with /logins bedrock runs the next turn on the variable, and a run without the variable carries the stored key untouched', refusedThird.settled && refusedThird.carried === 0 && afterStore.settled && afterStore.carried === 1 && storedOnly.code === 0 && hits.slice(storedOnly.since).some(hit => hit.authorization === `Bearer ${CARD_KEY}`), `${refusedThird.carried} then ${afterStore.carried} request(s) carried the variable; ${storedOnly.said.slice(-300)}`)

  section('§8 Continue Last Session on a session whose model was picked again with /model after the sign-out, so it is the saved default')
  const leftAt = Date.now()
  const leftBorn = await say('say the word')
  const left = leftBorn.sessionId ?? ''
  const leftSettled = left !== '' && (await until(() => settledAfter(left, leftAt), 90_000))
  await cli('sign out', ['auth', 'logout'], {})
  const leftPid = recordOf(left)?.pid
  const stopped = (await daemonControlRpc({ op: 'sessionControl', action: 'stop', sessionId: left, by: 'operator' } as never, { timeoutMs: 15_000 })) as { ok?: boolean }
  const leftEnded = leftPid !== undefined && (await until(() => { try { process.kill(leftPid, 0); return false } catch { return true } }, 30_000))
  const repicked = persistModelChoice(GLOBAL)
  const continued = (await daemonControlRpc({ op: 'sessionAdmit', workspaceDir: work, resumeSessionId: left, isolation: 'shared', by: 'operator' } as never, { timeoutMs: 60_000 })) as { ok?: boolean; sessionId?: string; error?: string }
  const afterContinue = continued.ok === true ? await turn('hello', left) : { carried: 0, settled: false, reply: {} }
  check('Continue Last Session on that session runs its next turn on the variable, with no refusal', leftSettled && stopped.ok === true && leftEnded && repicked.outcome === 'saved' && continued.ok === true && afterContinue.settled && afterContinue.carried === 1 && !transcript(left).includes(KEY_ASK), `born ${leftSettled}, stopped ${stopped.ok}, its runner gone ${leftEnded}, /model ${repicked.outcome}, admitted ${continued.ok} ${continued.error ?? ''}; ${afterContinue.carried} request(s) carried the variable; refused at the key ${transcript(left).includes(KEY_ASK)}`, "the admission stamps the count it reads now where it kept the session's model because the saved default is that model (admit.ts carried), as the default's own road does")

  section("§9 a crewmate, a scout and a helper each named on Amazon Ergo in a session on another family's model, after a sign-out")
  await cli('sign out', ['auth', 'logout'], {})
  const OPENING = 'launch the three on Amazon Ergo'
  const CREWMATE_ASK = 'CREWMATE-ASK say the word'
  const SCOUT_ASK = 'SCOUT-ASK say the word'
  const HELPER_ASK = 'HELPER-ASK say the word'
  const leadApi = await startFixtureApi([
    { kind: 'tool_use', id: 'toolu_ergo_crewmate', name: 'Crewmate', input: { description: 'crewmate on Ergo', prompt: CREWMATE_ASK, model: GLOBAL }, whenSaid: OPENING, whenBody: '"name":"Crewmate"' },
    { kind: 'tool_use', id: 'toolu_ergo_scout', name: 'Crewmate', input: { description: 'scout on Ergo', prompt: SCOUT_ASK, crewmate_type: 'mercury-scout', model: GLOBAL }, whenBody: 'toolu_ergo_crewmate' },
    { kind: 'tool_use', id: 'toolu_ergo_helper', name: 'Eval', input: { language: 'js', code: `await completion(${JSON.stringify(HELPER_ASK)}, { model: ${JSON.stringify(GLOBAL)} })` }, whenBody: 'toolu_ergo_scout' },
    { kind: 'text', text: 'NAMED-LAUNCHES-DONE', whenBody: 'toolu_ergo_helper' },
  ], {})
  try {
    const named = await cli('three launches named on Amazon Ergo', ['run', '--model', 'claude-opus-4-8', '--sovereign', OPENING], { AWS_BEARER_TOKEN_BEDROCK: ENV_KEY, ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: leadApi.url })
    const part = (ask: string): number => carriedVariable(named.since).filter(hit => hit.said.includes(ask)).length
    const leadSaw = leadApi.messageRequests().map(request => request.raw).join('\n')
    const refusal = leadSaw.includes('was chosen') ? leadSaw.slice(leadSaw.indexOf('signed out after') - 40, leadSaw.indexOf('signed out after') + 200) : ''
    check('each launch counts as Amazon Ergo chosen now and carries the variable: the crewmate, the scout, and the helper (completion in Eval)', named.code === 0 && named.said.includes('NAMED-LAUNCHES-DONE') && part(CREWMATE_ASK) > 0 && part(SCOUT_ASK) > 0 && part(HELPER_ASK) > 0 && refusal === '', `crewmate ${part(CREWMATE_ASK)}, scout ${part(SCOUT_ASK)}, helper ${part(HELPER_ASK)} request(s) carried the variable; ${refusal}; ${named.said.slice(-300)}`, 'a launch that names its model runs inside a model choice made at the launch (runWithModelChoice), and withdrawnRequestFamily reads that choice before the session\'s own')
  } finally {
    await leadApi.close()
  }

  section('§10 a crewmate named on Amazon Ergo after the sign-out keeps that choice at a turn ResumeCrewmate gives it')
  const RESUMING = 'launch the crewmate on Amazon Ergo, then give it a second turn'
  const FIRST_ASK = 'MATE-FIRST-ASK say the word'
  const RESUME_ASK = 'MATE-RESUME-ASK say the word again'
  const resumeApi = await startFixtureApi([
    { kind: 'tool_use', id: 'toolu_ergo_mate', name: 'Crewmate', input: { description: 'crewmate on Ergo', name: 'ergo-mate', prompt: FIRST_ASK, model: GLOBAL }, whenSaid: RESUMING, whenBody: '"name":"Crewmate"' },
    { kind: 'tool_use', id: 'toolu_ergo_resume', name: 'ResumeCrewmate', input: { to: 'ergo-mate', message: RESUME_ASK }, whenBody: 'toolu_ergo_mate' },
    { kind: 'text', text: 'RESUME-SENT', whenBody: 'toolu_ergo_resume' },
    { kind: 'text', text: 'RESUMED-TURN-NOTED' },
    { kind: 'text', text: 'RESUMED-TURN-NOTED' },
  ], {})
  try {
    const resumed = await cli('a crewmate named on Amazon Ergo, then resumed', ['run', '--model', 'claude-opus-4-8', '--sovereign', RESUMING], { AWS_BEARER_TOKEN_BEDROCK: ENV_KEY, ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: resumeApi.url })
    const asked = (ask: string): number => carriedVariable(resumed.since).filter(hit => hit.said.includes(ask)).length
    const leadSaw = resumeApi.messageRequests().map(request => request.raw).join('\n')
    const refusal = leadSaw.includes('was chosen') ? leadSaw.slice(leadSaw.indexOf('signed out after') - 40, leadSaw.indexOf('signed out after') + 200) : ''
    check('its resumed turn, with no model named, carries the variable too: the record keeps the count its launch named the model under', resumed.code === 0 && asked(FIRST_ASK) > 0 && asked(RESUME_ASK) > 0 && refusal === '', `launch ${asked(FIRST_ASK)}, resumed turn ${asked(RESUME_ASK)} request(s) carried the variable; lead requests ${resumeApi.messageRequests().length}; ${refusal}; ${resumed.said.slice(-300)}`, "the crewmate's record keeps modelSignOuts beside its model (runStartRecordOf), and resumeCrewmate runs the turn inside that choice")
  } finally {
    await resumeApi.close()
  }

  section('§7 a home with no Amazon Bedrock anything')
  const plainHome = join(SCRATCH, 'plain-home')
  seedFirstRun(plainHome, [work])
  const api = await startFixtureApi([{ kind: 'text', text: 'PLAIN-HOME-SETTLED' }, { kind: 'text', text: 'PLAIN-HOME-SETTLED' }], {})
  try {
    const plainEnv = { ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: api.url }
    const before = await cli('before a sign-out', ['run', '--model', 'claude-opus-4-8', 'say the word'], plainEnv, plainHome)
    await cli('sign out', ['auth', 'logout'], plainEnv, plainHome)
    const after = await cli('after a sign-out', ['run', '--model', 'claude-opus-4-8', 'say the word'], plainEnv, plainHome)
    check('a run there answers the same before and after mercury auth logout, and Amazon Bedrock is sent nothing', before.code === 0 && after.code === 0 && before.said.includes('PLAIN-HOME-SETTLED') && after.said.includes('PLAIN-HOME-SETTLED') && hits.length === before.since, `${before.said.slice(-200)} / ${after.said.slice(-200)}`)
  } finally {
    await api.close()
  }
} finally {
  clearTimeout(guard)
  if (daemon !== null) {
    await daemonControlRpc({ op: 'shutdown', reapWorkers: true } as never, { timeoutMs: 5_000 }).catch(() => undefined)
    await wait(500)
    daemon.kill('SIGKILL')
  }
  standIn.stop(true)
  if (failures === 0) removeScratch(SCRATCH)
  else console.log(`[forensics] world kept: ${SCRATCH}`)
}
console.log(`\n${failures === 0 ? '✅' : '❌'} prove-bedrock-sign-out-roads: ${failures} failure(s)`)
process.exit(failures === 0 ? 0 : 1)
