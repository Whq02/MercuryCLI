#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { handoffTurn, isHandoffRequest, startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { MERCURY_CONSTITUTION, MERCURY_HEADLESS_CONSTITUTION } from '../../src/engine/system-prompt/mercuryContract.ts'

const root = resolve(import.meta.dir, '../..')
const at = process.argv.indexOf('--dist')
const dist = at < 0 ? join(root, 'dist/mercury.mjs') : resolve(process.argv[at + 1]!)
const fixtureText = (name: string): string => readFileSync(join(import.meta.dir, 'fixtures', 'prompt-tiers', name), 'utf8').replace(/\n$/, '')
const SHORT_MAIN = fixtureText('short-main.txt')
const SHORT_CREWMATE = fixtureText('short-crewmate.txt')
const SHORT_SCOUT = fixtureText('short-scout.txt')
const SECTIONS = [MERCURY_CONSTITUTION, MERCURY_HEADLESS_CONSTITUTION].flatMap(law => law.split(/\n\n(?=## )/).slice(1))
const node = Bun.which('node')!
const scratch = mkdtempSync(join(tmpdir(), 'prompt-tiers-run-'))
let failures = 0
let checks = 0
function check(label: string, cond: boolean, detail = '', hint = ''): void {
  checks++
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}${!cond && hint ? ` — to fix: ${hint}` : ''}`)
}

const systemText = (body: unknown): string => ((body as { system?: Array<{ text?: string }> }).system ?? []).map(block => block.text ?? '').join('\n\n')
const lawFree = (text: string): boolean => !SECTIONS.some(section => text.includes(section))

function homeFor(bootEnv?: Record<string, string>): { home: string; cwd: string } {
  const home = mkdtempSync(join(scratch, 'home-'))
  const cwd = join(home, 'work')
  mkdirSync(cwd, { recursive: true })
  seedFirstRun(join(home, 'config'), [cwd])
  if (bootEnv !== undefined) writeFileSync(join(home, 'config', 'boot-env.json'), JSON.stringify({ version: 1, env: bootEnv }))
  return { home, cwd }
}

async function run(place: { home: string; cwd: string }, model: string, args: string[], turns: ScriptedTurn[] = [handoffTurn(), { kind: 'text', text: 'TIER-ANSWER', model }]): Promise<{ code: number | null; system: string; stderr: string; systemOf: (model: string) => string }> {
  const fixture = await startFixtureApi(turns)
  try {
    const env = {
      HOME: place.home, PATH: `/usr/bin:/bin:${dirname(node)}`, TERM: 'dumb',
      MERCURY_CONFIG_DIR: join(place.home, 'config'), MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_DAEMON_DIR: join(place.home, 'daemon'), ANTHROPIC_BASE_URL: fixture.url, ANTHROPIC_API_KEY: 'proof-key-ci-gate-not-a-real-key', MERCURY_THINKING_BINDING: 'drop_block',
    }
    const outcome = await new Promise<{ code: number | null; stderr: string }>(done => {
      const child = spawn(node, [dist, 'run', ...args, '--model', model, '--format', 'rows'], { cwd: place.cwd, env })
      let stderr = ''
      child.stderr.on('data', data => { stderr += data })
      child.stdout.on('data', () => {})
      const timer = setTimeout(() => child.kill('SIGKILL'), 120000)
      child.on('close', code => { clearTimeout(timer); done({ code, stderr }) })
    })
    const requests = fixture.messageRequests().filter(request => !isHandoffRequest(request))
    const systemOf = (wanted: string): string => systemText(requests.find(request => (request.body as { model?: string }).model === wanted)?.body ?? {})
    return { ...outcome, system: systemText(requests[0]?.body ?? {}), systemOf }
  } finally {
    await fixture.close()
  }
}

const RUN_FIX = 'mercury run composes through getSystemPrompt and systemPromptComposer (src/engine/rows/turn/prompt.ts); both take the law from mainSeatLaw in src/engine/system-prompt/promptTier.ts'
try {
  console.log(`prompt tiers on the built bundle: ${dist}`)
  const opus = await run(homeFor(), 'claude-opus-5-5', ['say hi'])
  check('mercury run on Opus 5.5 sends the short main text and no section of either constitution', opus.code === 0 && opus.system.includes(SHORT_MAIN) && lawFree(opus.system), `exit ${opus.code} · ${opus.stderr.slice(-300)}`, RUN_FIX)

  const fable = await run(homeFor(), 'claude-fable-5-1', ['say hi'])
  check('mercury run on Fable 5.1 sends the headless constitution whole and no short text', fable.code === 0 && fable.system.includes(MERCURY_HEADLESS_CONSTITUTION) && !fable.system.includes(SHORT_MAIN), `exit ${fable.code} · ${fable.stderr.slice(-300)}`, RUN_FIX)

  const saved = await run(homeFor({ MERCURY_LIGHT_PROMPT: '1' }), 'claude-sonnet-5-5', ['say hi'])
  check('the Light prompt row saved in boot-env.json reaches mercury run: Sonnet 5.5 sends the short main text', saved.code === 0 && saved.system.includes(SHORT_MAIN) && lawFree(saved.system), `exit ${saved.code} · ${saved.stderr.slice(-300)}`, 'applyBootMenuEnv (src/boot/main.tsx) stamps the saved row; promptTierOf reads MERCURY_LIGHT_PROMPT')

  const briefOpus = await run(homeFor(), 'claude-opus-5-5', ['say hi', '--brief', 'TIER-BRIEF-WORDS stay whole.'])
  check('--brief on Opus 5.5: the short main text, then the brief whole, and no section of either constitution', briefOpus.code === 0 && briefOpus.system.includes(`${SHORT_MAIN}\n\nTIER-BRIEF-WORDS stay whole.`) && lawFree(briefOpus.system), `exit ${briefOpus.code} · ${briefOpus.system.slice(0, 160)}`, RUN_FIX)
  const briefSonnet = await run(homeFor(), 'claude-sonnet-5-5', ['say hi', '--brief', 'TIER-BRIEF-WORDS stay whole.'])
  check('--brief on Sonnet 5.5: the constitution, then the brief whole, as today', briefSonnet.code === 0 && briefSonnet.system.includes(`${MERCURY_CONSTITUTION}\n\nTIER-BRIEF-WORDS stay whole.`) && !briefSonnet.system.includes(SHORT_MAIN), `exit ${briefSonnet.code} · ${briefSonnet.system.slice(0, 160)}`, RUN_FIX)

  const agentDefs = JSON.stringify({ tierproof: { description: 'a custom agent for the tiers proof', prompt: 'TIER-AGENT-WORDS: you are the custom agent, whole.' } })
  const agent = await run(homeFor(), 'claude-opus-5-5', ['say hi', '--agent', 'tierproof', '--agent-defs', agentDefs])
  check('--agent on Opus 5.5: the short main text, then the agent\'s own prompt whole', agent.code === 0 && agent.system.includes(SHORT_MAIN) && agent.system.includes('TIER-AGENT-WORDS: you are the custom agent, whole.') && lawFree(agent.system), `exit ${agent.code} · ${agent.system.slice(0, 160)}`, RUN_FIX)

  const launch = (description: string, type: string, model: string): ScriptedTurn => ({ kind: 'tool_use', name: 'Crewmate', input: { description, prompt: 'report one line and stop', crewmate_type: type, run_in_background: false, model }, model: 'claude-sonnet-5-5', whenModel: 'sonnet' })
  const seats = await run(homeFor(), 'claude-sonnet-5-5', ['launch two crewmates'], [
    handoffTurn(),
    launch('tier crew', 'mercury-crew', 'opus'),
    { kind: 'text', text: 'TIER-CREW-DONE', model: 'claude-opus-5-5', whenModel: 'opus' },
    launch('tier scout', 'mercury-scout', 'fable'),
    { kind: 'text', text: 'TIER-SCOUT-DONE', model: 'claude-fable-5-2', whenModel: 'fable' },
    { kind: 'text', text: 'TIER-MAIN-DONE', model: 'claude-sonnet-5-5', whenModel: 'sonnet' },
  ])
  const crew = seats.systemOf('claude-opus-5-5')
  const scout = seats.systemOf('claude-fable-5-2')
  const SEAT_FIX = 'enhanceSystemPromptWithEnvDetails in src/engine/system-prompt/defaultSystemPrompt.ts puts the seat\'s short text where the constitution was and drops the doctrine'
  check('a crewmate on Opus 5.5 launched from a Sonnet 5.5 run sends the short crewmate text, no doctrine and no constitution section', seats.code === 0 && crew.includes(SHORT_CREWMATE) && !crew.includes('<subagent-doctrine>') && lawFree(crew), `exit ${seats.code} · ${crew.slice(0, 120)} · ${seats.stderr.slice(-200)}`, SEAT_FIX)
  check('a scout on Fable 5.2 sends the short scout text, no doctrine and no constitution section', scout.includes(SHORT_SCOUT) && !scout.includes('<subagent-doctrine>') && lawFree(scout), scout.slice(0, 120), SEAT_FIX)
  check('the Sonnet 5.5 run that launched them keeps the headless constitution whole', seats.systemOf('claude-sonnet-5-5').includes(MERCURY_HEADLESS_CONSTITUTION), '', RUN_FIX)

  const place = homeFor()
  const sid = crypto.randomUUID()
  const recorded = await run(place, 'claude-opus-5-5', ['record this', '--session-id', sid])
  const resumed = await run(place, 'claude-opus-5-5', ['go on', '--resume', sid])
  check('a session recorded on Opus 5.5 resumes with its system prompt byte for byte, the short text included', recorded.code === 0 && resumed.code === 0 && recorded.system.includes(SHORT_MAIN) && resumed.system === recorded.system, `exit ${recorded.code}/${resumed.code} · ${resumed.stderr.slice(-300)}`, 'add MERCURY_SHORT_MAIN to currentStaticSets in src/engine/system-prompt/recordedComposition.ts')
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

console.log(`\n${failures === 0 ? '✅' : '❌'} prompt tiers on the built bundle: ${checks - failures}/${checks} checks passed`)
process.exit(failures === 0 ? 0 : 1)
