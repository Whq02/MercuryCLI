#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { startFixtureApi, handoffTurn, isHandoffRequest, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { hostRunner, scratchHome } from '../lib/runnerHost.ts'

const at = process.argv.indexOf('--dist')
const dist = resolve(at < 0 ? join(import.meta.dir, '../../dist/mercury.mjs') : process.argv[at + 1]!)
if (!existsSync(dist)) { console.error(`FAIL run bundle exists: ${dist}`); process.exit(1) }

let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail = ''): void => { checks++; console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok || !detail ? '' : `: ${detail}`}`); if (!ok) failures++ }
const head = (text: string): string => JSON.stringify(text.slice(0, 160))
const codeWhere = 'withCodeModeWords in src/engine/system-prompt/codeMode.ts joins the words where the runner hands a turn its brief addition; the session row is code-mode, read by codeModeOfSession in src/sessions/transcripts/writer.ts'
const agentWhere = 'the --agent and --brief flags are declared in src/boot/main/rootOptions.ts; the agent prompt must reach the system prompt of the first request'

const AGENT_BRIEF = 'AGENT_BRIEF_MARKER: answer as the fixture agent and name the file you would open first.'
const OTHER_BRIEF = 'OPERATOR_BRIEF_MARKER: answer in one line.'
const AGENT_OPENING = 'AGENT_OPENING_MARKER: list the project.'
const definitions = (extra: Record<string, unknown> = {}): string => JSON.stringify({ fixture: { description: 'A fixture agent with a prompt of its own', prompt: AGENT_BRIEF, ...extra } })

const WORDS_HEAD = '# Code mode\n'
const WORDS_BYTES = 1742
const WORDS_SHA256 = '103ed8739f12f474067ca6870bb4033f2c1a9ac55e30471f1c56375c4af8d4aa'
const STANDS = 'Code mode is chosen at the start of a session, before its first request; this session '
const FLAG_LATE = '--code-mode changes nothing here: code mode is chosen at the start of a session, and this session was started without it'
const FLAG_NEEDS = 'Code mode is not on: it runs in Flow or Sovereign mode, and this session starts in Default (--mode flow or --sovereign)'
const TYPED_NEEDS = 'Code mode runs in Flow or Sovereign mode, and this session is in Default. Change the mode (shift+tab), then type /codemode again.'
const modeWhere = 'codeModeRunsIn in src/engine/system-prompt/codeMode.ts names the two modes; settleBriefs in src/daemon/runner/boot/settleBriefs.ts asks it for the flag and runCodeModeCommand in src/commands/codemode/codemode.ts for the typed command'

type Seen = { code: number | null; err: string; out: string; status: string | undefined; system: string; tools: string; said: string; requests: number }
type Place = { home: string; cwd: string }

const places: Place[] = []
function place(): Place {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'agent-prompt-')))
  const cwd = join(home, 'project')
  mkdirSync(cwd, { recursive: true })
  mkdirSync(join(home, 'tmp'), { recursive: true })
  seedFirstRun(home, [cwd])
  places.push({ home, cwd })
  return { home, cwd }
}
const first = place()
const home = first.home

async function run(args: string[], at: Place = first): Promise<Seen> {
  const { home, cwd } = at
  const turns: ScriptedTurn[] = [{ kind: 'text', text: 'FIXTURE_ANSWER' }, handoffTurn(), handoffTurn(), handoffTurn()]
  const api = await startFixtureApi(turns)
  try {
    const child = spawn('node', [dist, 'run', '--format', 'json', '--model', 'claude-opus-4-8', ...args], {
      cwd,
      env: {
        HOME: home, PATH: process.env.PATH ?? '', TMPDIR: join(home, 'tmp'), MERCURY_TMPDIR: join(home, 'tmp'), MERCURY_CONFIG_DIR: home, MERCURY_HOME: home, MERCURY_CREDENTIAL_STORE: 'file',
        MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_DAEMON_DIR: join(home, 'daemon'), ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: api.url,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = '', err = ''
    child.stdout.on('data', d => { out += String(d) })
    child.stderr.on('data', d => { err += String(d) })
    const guard = setTimeout(() => child.kill('SIGKILL'), 120_000)
    const code = await new Promise<number | null>(done => child.on('close', exit => { clearTimeout(guard); done(exit) }))
    const asked = api.requests.filter(request => request.path.includes('/v1/messages') && !request.path.includes('count_tokens') && !isHandoffRequest(request))
    const body = (asked[0]?.body ?? {}) as { system?: unknown; tools?: unknown; messages?: unknown }
    const blocks = Array.isArray(body.system) ? body.system as Array<{ text?: string }> : [{ text: typeof body.system === 'string' ? body.system : '' }]
    let status: string | undefined
    try { status = (JSON.parse(out) as { status?: string }).status } catch { status = undefined }
    return { code, err, out, status, system: blocks.map(block => block.text ?? '').join('\n\n').replaceAll(home, '<home>').replaceAll(home.replace(/[^A-Za-z0-9]/g, '-'), '<home>'), tools: JSON.stringify(body.tools ?? null), said: JSON.stringify(body.messages ?? []), requests: asked.length }
  } finally {
    await api.close()
  }
}

try {
  console.log('§1 what a run rides without an agent: the default brief, and an operator brief in its place')
  const plain = await run(['PLAIN_PROMPT'])
  const briefed = await run(['--brief', OTHER_BRIEF, 'BRIEFED_PROMPT'])
  check('the scene: both runs complete and each asks the model once', plain.code === 0 && briefed.code === 0 && plain.status === 'completed' && briefed.status === 'completed' && plain.requests === 1 && briefed.requests === 1, `plain rc ${plain.code} ${plain.status} · briefed rc ${briefed.code} ${briefed.status} · ${plain.err.slice(0, 200)} — both runs must exit 0 with status completed; read the stderr here`)
  check('the operator brief rides the system prompt and the default brief does not', briefed.system.includes(OTHER_BRIEF) && !plain.system.includes(OTHER_BRIEF) && briefed.system !== plain.system, `${head(briefed.system)} — ${agentWhere}`)

  console.log('\n§2 --agent: the agent the operator chose brings its prompt on the first run')
  const session = randomUUID()
  const chosen = await run(['--agent-defs', definitions(), '--agent', 'fixture', '--session-id', session, 'AGENT_PROMPT'])
  check('the run completes', chosen.code === 0 && chosen.status === 'completed' && chosen.requests === 1, `rc ${chosen.code} ${chosen.status} · ${chosen.err.slice(0, 300)} — the run with --agent must complete with one model request`)
  check("the request's system prompt carries the agent's prompt", chosen.system.includes(AGENT_BRIEF), `${head(chosen.system)} — ${agentWhere}`)
  check('it rides where an operator brief rides: the same system prompt with the one text for the other', chosen.system.split(AGENT_BRIEF).join(OTHER_BRIEF) === briefed.system, `agent ${chosen.system.length} chars ${head(chosen.system)} · brief ${briefed.system.length} chars ${head(briefed.system)} — ${agentWhere}`)
  check('the default brief is not sent beside it', chosen.system !== plain.system && chosen.system.length < plain.system.length + AGENT_BRIEF.length, `${chosen.system.length} against the default's ${plain.system.length} — ${agentWhere}`)

  console.log('\n§3 the same session resumed without the flag keeps the same prompt')
  const resumed = await run(['--agent-defs', definitions(), '--resume', session, 'RESUMED_PROMPT'])
  check('the resumed run completes and its system prompt carries the agent prompt', resumed.code === 0 && resumed.status === 'completed' && resumed.system.includes(AGENT_BRIEF), `rc ${resumed.code} ${resumed.status} · ${head(resumed.system)} · ${resumed.err.slice(0, 200)} — ${agentWhere}`)
  check('the first run and the resumed run ride one system prompt', resumed.system === chosen.system, `first ${chosen.system.length} chars · resumed ${resumed.system.length} chars — a resumed session must keep the agent prompt; ${agentWhere}`)

  console.log("\n§4 an operator brief beside --agent is the operator's: the brief rides, the agent's prompt does not")
  const both = await run(['--agent-defs', definitions(), '--agent', 'fixture', '--brief', OTHER_BRIEF, 'BOTH_PROMPT'])
  check('the brief is sent and the agent prompt is not', both.code === 0 && both.system.includes(OTHER_BRIEF) && !both.system.includes(AGENT_BRIEF), `rc ${both.code} · ${head(both.system)} — --brief must win over the agent prompt; ${agentWhere}`)

  console.log("\n§5 an agent's opening prompt still opens the run, under the agent's own prompt")
  const opened = await run(['--agent-defs', definitions({ initialPrompt: AGENT_OPENING }), '--agent', 'fixture'])
  check('with no prompt given the opening prompt is what the model is asked', opened.code === 0 && opened.said.includes(AGENT_OPENING), `rc ${opened.code} · ${opened.err.slice(0, 200)} — the agent initialPrompt must be what the model is asked when no prompt is given`)
  check("…and the system prompt carries the agent's prompt", opened.system.includes(AGENT_BRIEF), `${head(opened.system)} — ${agentWhere}`)

  console.log('\n§6 the agent named by settings.engine.agent brings its prompt the same way')
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ engine: { agent: 'fixture' } }))
  const settled = await run(['--agent-defs', definitions(), 'SETTINGS_PROMPT'])
  check('the run completes and its system prompt carries the agent prompt', settled.code === 0 && settled.status === 'completed' && settled.system.includes(AGENT_BRIEF), `rc ${settled.code} ${settled.status} · ${head(settled.system)} · ${settled.err.slice(0, 200)} — settings.engine.agent must select the agent as --agent does; ${agentWhere}`)

  console.log("\n§7 the runner door, which a window's session runs behind, takes the same flag the same way")
  const node = Bun.which('node')
  const api = await startFixtureApi([{ kind: 'text', text: 'FIXTURE_ANSWER' }, handoffTurn(), handoffTurn()])
  const scratch = scratchHome('agent-prompt-runner-')
  mkdirSync(join(scratch.home, 'tmp'), { recursive: true })
  const host = hostRunner({ dist, node: node ?? 'node', cwd: scratch.cwd, home: scratch.home, env: { ...scratch.env, TMPDIR: join(scratch.home, 'tmp'), MERCURY_TMPDIR: join(scratch.home, 'tmp'), ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: FIXTURE_API_KEY }, argv: ['--model', 'claude-opus-4-8', '--agent-defs', definitions(), '--agent', 'fixture'] })
  try {
    await host.initialize({}, 90_000)
    await host.prompt('RUNNER_PROMPT')
    const outcome = await host.waitFor('the first outcome', row => row.type === 'outcome', 90_000) as { status?: string }
    const asked = api.requests.filter(request => request.path.includes('/v1/messages') && !request.path.includes('count_tokens') && !isHandoffRequest(request))
    const system = ((asked[0]?.body ?? {}) as { system?: Array<{ text?: string }> }).system?.map(block => block.text ?? '').join('\n\n') ?? ''
    check("the turn completes and its request's system prompt carries the agent's prompt", outcome.status === 'completed' && system.includes(AGENT_BRIEF), `${outcome.status} · ${head(system)} — the runner door must take --agent the same way; ${agentWhere}`)
  } finally {
    await host.stop()
    await api.close()
    rmSync(scratch.home, { recursive: true, force: true })
    rmSync(scratch.cwd, { recursive: true, force: true })
  }

  console.log('\n§8 --code-mode in Sovereign mode: the words ride the first request where a brief addition rides, and a run without it sends what it sent; in Default the flag turns nothing on')
  const born = randomUUID()
  const codedAt = place()
  const uncodedAt = place()
  const coded = await run(['--sovereign', '--code-mode', '--session-id', born, 'CODED_PROMPT'], codedAt)
  const uncoded = await run(['--sovereign', '--session-id', born, 'CODED_PROMPT'], uncodedAt)
  const added = await run(['--sovereign', '--brief-add', OTHER_BRIEF, '--session-id', born, 'CODED_PROMPT'], place())
  const asking = await run(['--code-mode', 'CODED_PROMPT'], place())
  const wordsAt = coded.system.indexOf(WORDS_HEAD)
  const words = wordsAt < 0 ? '' : coded.system.slice(wordsAt, wordsAt + WORDS_BYTES)
  check('the three runs complete, one model request each', [coded, uncoded, added].every(seen => seen.code === 0 && seen.status === 'completed' && seen.requests === 1), `coded rc ${coded.code} ${coded.status} · ${coded.err.slice(0, 300)} — ${codeWhere}`)
  check("the first request's system prompt carries the words, byte for byte the text that was frozen", Buffer.byteLength(words) === WORDS_BYTES && createHash('sha256').update(words).digest('hex') === WORDS_SHA256, `${words.length} chars at ${wordsAt} ${head(words)} — ${codeWhere}`)
  check('they ride where a brief addition rides: the same system prompt with the one text for the other', words !== '' && coded.system.split(words).join(OTHER_BRIEF) === added.system, `coded ${coded.system.length} chars · added ${added.system.length} chars — ${codeWhere}`)
  check('a run without the flag sends that system prompt without the words and nothing else moved, the tool list included', words !== '' && coded.system === `${uncoded.system}\n\n${words}` && coded.tools === uncoded.tools && !uncoded.said.includes(WORDS_HEAD), `coded ${coded.system.length} chars · uncoded ${uncoded.system.length} chars · tools equal ${coded.tools === uncoded.tools} — ${codeWhere}`)
  check('given to a run in Default the flag turns nothing on: the run completes and its one request carries no word of code mode', asking.code === 0 && asking.status === 'completed' && asking.requests === 1 && !asking.system.includes(WORDS_HEAD) && !asking.said.includes(WORDS_HEAD), `rc ${asking.code} ${asking.status} · ${asking.requests} requests · words at ${asking.system.indexOf(WORDS_HEAD)} — ${modeWhere}`)
  check('…and that run says in one line where code mode runs', asking.err.split('\n').filter(line => line.includes(FLAG_NEEDS)).length === 1, `${JSON.stringify(asking.err.slice(0, 300))} — ${modeWhere}`)

  console.log('\n§9 a resumed session keeps what it was started with, in whatever mode it is resumed')
  const again = await run(['--resume', born, 'RESUMED_PROMPT'], codedAt)
  check('resumed without the flag and in Default, the code-mode session sends the system prompt it sent', again.code === 0 && again.status === 'completed' && again.system === coded.system, `rc ${again.code} ${again.status} · first ${coded.system.length} chars · resumed ${again.system.length} chars · ${again.err.slice(0, 200)} — ${codeWhere}`)
  const late = await run(['--sovereign', '--resume', born, '--code-mode', 'LATE_PROMPT'], uncodedAt)
  check('a session started without it, resumed with the flag, sends the system prompt it sent', late.code === 0 && late.status === 'completed' && late.system === uncoded.system, `rc ${late.code} ${late.status} · first ${uncoded.system.length} chars · resumed ${late.system.length} chars — ${codeWhere}`)
  check('…and the run says in one line that the flag changed nothing', late.err.split('\n').filter(line => line.includes(FLAG_LATE)).length === 1, `${JSON.stringify(late.err.slice(0, 300))} — settleBriefs in src/daemon/runner/boot/settleBriefs.ts writes the line`)

  console.log("\n§10 the runner door: /codemode before the session's first request chooses in Flow mode and not in Default, and after the first request it changes nothing")
  const codeApi = await startFixtureApi([{ kind: 'text', text: 'FIRST_ANSWER' }, { kind: 'text', text: 'SECOND_ANSWER' }, handoffTurn(), handoffTurn()])
  const codeScratch = scratchHome('agent-prompt-code-')
  mkdirSync(join(codeScratch.home, 'tmp'), { recursive: true })
  const codeHost = hostRunner({ dist, node: node ?? 'node', cwd: codeScratch.cwd, home: codeScratch.home, env: { ...codeScratch.env, TMPDIR: join(codeScratch.home, 'tmp'), MERCURY_TMPDIR: join(codeScratch.home, 'tmp'), ANTHROPIC_BASE_URL: codeApi.url, ANTHROPIC_API_KEY: FIXTURE_API_KEY }, argv: ['--model', 'claude-opus-4-8'] })
  try {
    await codeHost.initialize({}, 90_000)
    const typed = async (turn: number, words: string): Promise<string> => {
      await codeHost.prompt(words)
      const outcome = await codeHost.waitFor(`turn ${turn} ends`, row => row.type === 'outcome' && row.turn === turn, 90_000) as { answer?: string }
      return outcome.answer ?? ''
    }
    const systems = (): string[] => codeApi.requests.filter(request => request.path.includes('/v1/messages') && !request.path.includes('count_tokens') && !isHandoffRequest(request)).map(request => ((request.body ?? {}) as { system?: Array<{ text?: string }> }).system?.map(block => block.text ?? '').join('\n\n') ?? '')
    const asked = await typed(1, '/codemode')
    check('typed in Default it says where code mode runs, and no request is made', asked === TYPED_NEEDS && systems().length === 0, `${JSON.stringify(asked)} · ${systems().length} requests — ${modeWhere}`)
    await codeHost.request('session/set_mode', { mode: 'flow' })
    const on = await typed(2, '/codemode')
    const off = await typed(3, '/codemode')
    const onAgain = await typed(4, '/codemode')
    check('typed in Flow before the first request it turns code mode on, which the line typed in Default had not, typed again off, and one line says which; no request is made', on === 'Code mode is on for this session.' && off === 'Code mode is off for this session.' && onAgain === on && systems().length === 0, `${JSON.stringify([on, off, onAgain])} · ${systems().length} requests — runCodeModeCommand in src/commands/codemode/codemode.ts`)
    await typed(5, 'FIRST_PROMPT')
    const firstSystem = systems()[0] ?? ''
    check("the session's first request carries the words", systems().length === 1 && firstSystem.includes(words) && words !== '', `${systems().length} requests · ${head(firstSystem)} — ${codeWhere}`)
    const later = await typed(6, '/codemode')
    const laterOff = await typed(7, '/codemode off')
    check('typed after the first request it says its one line and makes no request', later === `${STANDS}has it.` && laterOff === later && systems().length === 1, `${JSON.stringify([later, laterOff])} · ${systems().length} requests — runCodeModeCommand in src/commands/codemode/codemode.ts`)
    await typed(8, 'SECOND_PROMPT')
    check('…and changes nothing: the next request sends the same system prompt', systems().length === 2 && systems()[1] === firstSystem, `${systems().length} requests · first ${firstSystem.length} chars · second ${(systems()[1] ?? '').length} chars — ${codeWhere}`)
  } finally {
    await codeHost.stop()
    await codeApi.close()
    rmSync(codeScratch.home, { recursive: true, force: true })
    rmSync(codeScratch.cwd, { recursive: true, force: true })
  }
} finally {
  for (const made of places) rmSync(made.home, { recursive: true, force: true })
}
console.log(`\n${failures ? 'FAIL' : 'PASS'} agent-flag-carries-its-prompt: ${checks} checks, ${failures} failed`)
process.exit(failures ? 1 : 0)
