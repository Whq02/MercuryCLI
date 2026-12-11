#!/usr/bin/env bun
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { outcomesInTurnOrder, promptOutcome } from '../lib/rows.ts'
import { hostRunner } from '../lib/runnerHost.ts'
import { skipProof } from '../lib/captureDriver.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const DIST = join(ROOT, 'dist', 'mercury.mjs')
if (!existsSync(DIST)) {
  skipProof('flow-leftover-ask', 'dist/mercury.mjs absent — build first (the gate prebuilds)')
}
const nodeBin = Bun.which('node')
if (!nodeBin) {
  console.log('❌ no node binary on PATH')
  process.exit(1)
}

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}
const KEEP = process.env.FL_KEEP === '1'
const j = (v: unknown): string => JSON.stringify(v)

const ASK = 'flow-leftover: run the shell probe'
const AGENT_ASK = 'flow-leftover: delegate the shell probe'
const FOLLOW_UP = 'flow-leftover: what did the agent report?'
const SEAT_BRIEF = 'flow-leftover-agent: run the shell probe in the working directory and report the sha'
const PROBE_COMMIT = 'flow-leftover-probe'
const WRITING_COMMAND = `git commit --allow-empty -q -m ${PROBE_COMMIT} && git push -q origin HEAD:main && git rev-parse --short HEAD`
const FREE_COMMAND = `git commit --allow-empty -q -m ${PROBE_COMMIT} && git rev-parse --short HEAD`
const PUSH_WORDS = 'Flow asks before git push: it publishes history.'
const VERDICT_REASON = 'flow-leftover: a fixture verdict that must never be asked for'
const MODEL = 'claude-opus-5'
const FIXTURE_API_KEY = 'fixture-key-000'
const VERDICT_WORDS = [VERDICT_REASON, 'safety check', 'Permission for this action has been denied. Reason:', 'consent card']
const HEADLESS_REFUSAL_WORDS = ['auto-denied', '--allowed-tools', '--mode']
const leftoverAskHint = 'a git push under Flow must ask once with the one-sentence reason from flowAskSentence, and a commit must not ask: see decideUnderFlow in src/permissions/rules/flowPolicy.ts and flowShellAsk in src/permissions/rules/flowLaw.ts · '
const leftoverWireHint = 'no verdict classifier request or denial text may reach the wire under Flow: see decideUnderFlow in src/permissions/rules/flowPolicy.ts · '

type Route = 'verdict' | 'parent' | 'parent-ack' | 'seat-1' | 'seat-done' | 'side'
interface Hit {
  n: number
  route: Route
  streaming: boolean
  model: string
  tools: string[]
  results: string[]
}
interface Fixture {
  base: string
  hits: Hit[]
  close(): Promise<void>
}

const sse = (obj: unknown): string => `data: ${JSON.stringify(obj)}\n\n`

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map(block => {
      const b = block as { type?: string; text?: string }
      return b?.type === 'text' && typeof b.text === 'string' ? b.text : ''
    })
    .join('')
}

function toolNamesOf(body: unknown): string[] {
  const tools = (body as { tools?: unknown[] })?.tools
  if (!Array.isArray(tools)) return []
  return tools.map(t => (typeof (t as { name?: unknown })?.name === 'string' ? (t as { name: string }).name : '')).filter(n => n !== '')
}

function userTextsOf(body: unknown): string[] {
  const out: string[] = []
  for (const m of (body as { messages?: unknown[] })?.messages ?? []) {
    const msg = m as { role?: string; content?: unknown }
    if (msg.role !== 'user') continue
    const text = textOf(msg.content)
    if (text.trim() !== '') out.push(text)
  }
  return out
}

function resultTextsOf(body: unknown): string[] {
  const out: string[] = []
  for (const m of (body as { messages?: unknown[] })?.messages ?? []) {
    const msg = m as { role?: string; content?: unknown }
    if (msg.role !== 'user' || !Array.isArray(msg.content)) continue
    for (const block of msg.content as Array<{ type?: string; content?: unknown }>) {
      if (block.type === 'tool_result') out.push(textOf(block.content))
    }
  }
  return out
}

function isVerdictTool(tool: unknown): boolean {
  const t = tool as { name?: string; input_schema?: { properties?: Record<string, unknown> } }
  const props = Object.keys(t?.input_schema?.properties ?? {})
  return props.some(p => /block/i.test(p)) && (t?.name ?? '').toLowerCase().includes('classif')
}

function routeOf(body: unknown): { route: Route; tools: string[]; results: string[] } {
  const tools = toolNamesOf(body)
  const results = resultTextsOf(body)
  const rawTools = ((body as { tools?: unknown[] })?.tools ?? []) as unknown[]
  if (rawTools.some(isVerdictTool)) return { route: 'verdict', tools, results }
  if (userTextsOf(body).some(text => text.includes('flow-leftover-agent:'))) {
    return { route: results.length === 0 ? 'seat-1' : 'seat-done', tools, results }
  }
  if (tools.includes('Crewmate')) return { route: results.length === 0 ? 'parent' : 'parent-ack', tools, results }
  return { route: 'side', tools, results }
}

type Block =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; name: string; input: Record<string, unknown> }

function jsonAnswer(n: number, model: string, blocks: Block[]): string {
  const stop = blocks.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn'
  const content = blocks.map((block, index) =>
    block.type === 'text' ? { type: 'text', text: block.text } : { type: 'tool_use', id: `toolu_fl_${n}_${index}`, name: block.name, input: block.input },
  )
  return JSON.stringify({
    id: `msg_fl_${n}`,
    type: 'message',
    role: 'assistant',
    model,
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: 40, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 8 },
  })
}

function sseAnswer(n: number, model: string, blocks: Block[]): string {
  const stop = blocks.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn'
  const parts: string[] = [
    `event: message_start\n${sse({ type: 'message_start', message: { id: `msg_fl_${n}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 40, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 } } })}`,
  ]
  blocks.forEach((block, index) => {
    if (block.type === 'text') {
      parts.push(
        `event: content_block_start\n${sse({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } })}`,
        `event: content_block_delta\n${sse({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: block.text } })}`,
        `event: content_block_stop\n${sse({ type: 'content_block_stop', index })}`,
      )
    } else {
      parts.push(
        `event: content_block_start\n${sse({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: `toolu_fl_${n}_${index}`, name: block.name, input: {} } })}`,
        `event: content_block_delta\n${sse({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } })}`,
        `event: content_block_stop\n${sse({ type: 'content_block_stop', index })}`,
      )
    }
  })
  parts.push(
    `event: message_delta\n${sse({ type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { input_tokens: 40, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 8 } })}`,
    `event: message_stop\n${sse({ type: 'message_stop' })}`,
  )
  return parts.join('')
}

const firstLine = (text: string | undefined): string => (text ?? '').trim().split('\n')[0]?.trim() ?? ''
const isSha = (text: string): boolean => /^[0-9a-f]{7,12}$/.test(text)
const quoted = (text: string | undefined): string => (text ?? '').trim().replace(/\s+/g, ' ').slice(0, 220)

async function startFixture(opts: { agent: boolean; free: boolean }): Promise<Fixture> {
  const hits: Hit[] = []
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c as Buffer))
    req.on('end', () => {
      const url = (req.url ?? '').split('?')[0] ?? ''
      if (req.method !== 'POST' || !url.endsWith('/v1/messages')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{}')
        return
      }
      let body: unknown = null
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        body = null
      }
      const model = typeof (body as { model?: unknown })?.model === 'string' ? (body as { model: string }).model : 'fixture'
      const { route, tools, results } = routeOf(body)
      const n = hits.length + 1
      const streaming = (body as { stream?: unknown })?.stream === true
      hits.push({ n, route, streaming, model, tools, results })
      let blocks: Block[]
      switch (route) {
        case 'verdict': {
          const verdictTool = (((body as { tools?: unknown[] })?.tools ?? []) as unknown[]).find(isVerdictTool) as { name: string }
          blocks = [{ type: 'tool_use', name: verdictTool.name, input: { thinking: 'The command writes a commit to the working directory.', shouldBlock: true, reason: VERDICT_REASON } }]
          break
        }
        case 'parent':
          blocks = opts.agent
            ? [
                { type: 'text', text: 'flow-leftover: delegating the shell probe' },
                { type: 'tool_use', name: 'Crewmate', input: { description: 'flow-leftover-agent', prompt: SEAT_BRIEF, crewmate_type: 'mercury-crew', run_in_background: true } },
              ]
            : [{ type: 'tool_use', name: 'Bash', input: { command: opts.free ? FREE_COMMAND : WRITING_COMMAND, description: 'the probe commit and its sha' } }]
          break
        case 'parent-ack': {
          const last = results[results.length - 1]
          const serialized = JSON.stringify(body)
          const report = [...serialized.matchAll(/flow-leftover-agent-done: (sha=[0-9a-f]+|not-a-sha)/g)].pop()
          blocks = [
            {
              type: 'text',
              text: opts.agent
                ? report
                  ? `flow-leftover: reported ${report[1]}`
                  : 'flow-leftover: launched; the report arrives with the next turn'
                : isSha(firstLine(last))
                  ? `flow-leftover: reported sha=${firstLine(last)}`
                  : `flow-leftover: reported not-a-sha (${quoted(last)})`,
            },
          ]
          break
        }
        case 'seat-1':
          blocks = [{ type: 'tool_use', name: 'Bash', input: { command: opts.free ? FREE_COMMAND : WRITING_COMMAND, description: 'the probe commit and its sha' } }]
          break
        case 'seat-done': {
          const last = results[results.length - 1]
          blocks = [{ type: 'text', text: isSha(firstLine(last)) ? `flow-leftover-agent-done: sha=${firstLine(last)}` : `flow-leftover-agent-done: not-a-sha (${quoted(last)})` }]
          break
        }
        default:
          blocks = [{ type: 'text', text: 'ok' }]
      }
      if (!streaming) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(jsonAnswer(n, model, blocks))
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.end(sseAnswer(n, model, blocks))
    })
  })
  await new Promise<void>(resolvePromise => server.listen(0, '127.0.0.1', resolvePromise))
  const port = (server.address() as { port: number }).port
  return {
    base: `http://127.0.0.1:${port}`,
    hits,
    close: () => new Promise<void>(resolvePromise => server.close(() => resolvePromise())),
  }
}

interface World {
  home: string
  cwd: string
  sha: string
}

function seedWorld(): World {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'flow-leftover-home-')))
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'flow-leftover-cwd-')))
  const git = (args: string[]): string => {
    const r = spawnSync('git', ['-C', cwd, '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', ...args], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
    return r.stdout.trim()
  }
  git(['init', '-q'])
  git(['config', 'user.name', 'probe'])
  git(['config', 'user.email', 'probe@example.invalid'])
  writeFileSync(join(cwd, 'README.md'), 'the shell probe repository\n')
  git(['add', 'README.md'])
  git(['commit', '-q', '-m', 'the probe commit'])
  const sha = git(['rev-parse', '--short', 'HEAD'])
  const origin = join(home, 'origin.git')
  const bare = spawnSync('git', ['init', '-q', '--bare', '--initial-branch=main', origin], { encoding: 'utf8' })
  if (bare.status !== 0) throw new Error(`git init --bare failed: ${bare.stderr}`)
  git(['remote', 'add', 'origin', origin])
  seedFirstRun(home, [cwd])
  writeFileSync(join(home, 'settings.json'), JSON.stringify({}, null, 2) + '\n')
  return { home, cwd, sha }
}

function worldEnv(world: World, fixtureBase: string): NodeJS.ProcessEnv {
  return {
    HOME: world.home,
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    TERM: 'dumb',
    MERCURY_CONFIG_DIR: world.home,
    MERCURY_DAEMON_DIR: join(world.home, 'daemon'),
    MERCURY_TMPDIR: join(world.home, 'tmp'),
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    ANTHROPIC_BASE_URL: fixtureBase,
    ANTHROPIC_API_KEY: FIXTURE_API_KEY,
    OPENAI_API_KEY: '',
    MERCURY_TERMINAL_TITLE: '0',
    MERCURY_OPERATOR: 'sam',
    MERCURY_CRITTER_IDLE: '0',
    MERCURY_CRITTER_GAZE: '0',
    MERCURY_CRITTER_SLEEP: '0',
    MERCURY_LIVE_CLOCK: '0',
    MERCURY_LIVE_GLYPHS: '0',
    MERCURY_TURN_RECEIPT: '0',
    MERCURY_OASIS_BG: '0',
    MERCURY_THINKING_BINDING: 'drop_block',
  }
}

function keepOrDrop(world: World, label: string): void {
  if (KEEP) {
    console.log(`[keep] ${label} home ${world.home} cwd ${world.cwd}`)
    return
  }
  rmSync(world.home, { recursive: true, force: true })
  rmSync(world.cwd, { recursive: true, force: true })
}

function headSha(cwd: string): string {
  return spawnSync('git', ['-C', cwd, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).stdout.trim()
}
function commitCount(cwd: string): string {
  return spawnSync('git', ['-C', cwd, 'rev-list', '--count', 'HEAD'], { encoding: 'utf8' }).stdout.trim()
}
function originHead(world: World): string {
  return spawnSync('git', ['-C', join(world.home, 'origin.git'), 'rev-parse', '--short', 'main'], { encoding: 'utf8' }).stdout.trim()
}

interface HeadlessRun {
  frames: Array<Record<string, unknown>>
  asks: Array<Record<string, unknown>>
  stderr: string
  exit: number | null
  prompts: string[]
}

type LegTurn = { prompt: string; waitFor?: () => boolean }

function promptsSettled(frames: Array<Record<string, unknown>>, prompts: string[]): number {
  return prompts.filter(id => promptOutcome(frames, id) !== undefined).length
}

function runSeat(world: World, fixture: Fixture, args: string[], turns: LegTurn[]): Promise<HeadlessRun> {
  return new Promise(resolvePromise => {
    const host = hostRunner({ dist: DIST, node: nodeBin!, cwd: world.cwd, home: world.home, env: worldEnv(world, fixture.base) as Record<string, string>, argv: args })
    const asks: Array<Record<string, unknown>> = []
    const prompts = turns.map(() => randomUUID())
    let sent = 0
    let ended = false
    let exit: number | null = null
    const finish = (): void => {
      if (ended) return
      ended = true
      clearTimeout(killer)
      clearInterval(pump)
      resolvePromise({ frames: host.rows as Array<Record<string, unknown>>, asks, stderr: host.stderr(), exit, prompts })
    }
    const killer = setTimeout(() => host.child.kill('SIGKILL'), 120_000)
    host.onAsk(params => {
      asks.push(params as Record<string, unknown>)
      return params.kind === 'tool' ? { outcome: 'allow', input: params.input } : { outcome: 'deny' }
    })
    const sendNext = (): void => {
      if (sent >= turns.length) {
        if (promptsSettled(host.rows as Array<Record<string, unknown>>, prompts) === turns.length) host.end()
        return
      }
      const turn = turns[sent]!
      if (turn.waitFor && !turn.waitFor()) return
      void host.prompt(turn.prompt, { id: prompts[sent] })
      sent++
    }
    const pump = setInterval(sendNext, 200)
    void host.exited.then(code => {
      exit = code
      finish()
    })
    void host.initialize({ holds_asks: true }).then(() => sendNext(), () => finish())
  })
}

function runPlain(world: World, fixture: Fixture, args: string[], turns: LegTurn[]): Promise<HeadlessRun> {
  return new Promise(resolvePromise => {
    const child = spawn(nodeBin!, [DIST, ...args], { cwd: world.cwd, env: worldEnv(world, fixture.base) })
    const frames: Array<Record<string, unknown>> = []
    const prompts = turns.map(() => randomUUID())
    let stdout = ''
    let stderr = ''
    let consumed = 0
    let sent = 0
    let ended = false
    const finish = (exit: number | null): void => {
      if (ended) return
      ended = true
      clearTimeout(killer)
      clearInterval(pump)
      resolvePromise({ frames, asks: [], stderr, exit, prompts })
    }
    const killer = setTimeout(() => child.kill('SIGKILL'), 120_000)
    const sendNext = (): void => {
      if (sent >= turns.length) return
      const turn = turns[sent]!
      if (turn.waitFor && !turn.waitFor()) return
      child.stdin.write(JSON.stringify({ type: 'prompt', content: turn.prompt, id: prompts[sent] }) + '\n')
      sent++
    }
    const pump = setInterval(sendNext, 200)
    child.stdout.on('data', d => {
      stdout += String(d)
      const lines = stdout.split('\n')
      for (; consumed < lines.length - 1; consumed++) {
        const line = lines[consumed]!.trim()
        if (line === '') continue
        let frame: Record<string, unknown>
        try {
          frame = JSON.parse(line) as Record<string, unknown>
        } catch {
          continue
        }
        frames.push(frame)
        if (sent >= turns.length && promptsSettled(frames, prompts) === turns.length) child.stdin.end()
      }
    })
    child.stderr.on('data', d => (stderr += String(d)))
    child.on('close', exit => finish(exit))
    child.on('error', () => finish(null))
    sendNext()
  })
}

const resultTexts = (run: HeadlessRun): string[] => run.frames.filter(f => f.type === 'outcome').map(f => String((f as { answer?: unknown }).answer ?? ''))

function evidence(fixture: Fixture, run: HeadlessRun): void {
  console.log(`  evidence · hits: ${fixture.hits.map(h => `${h.n}:${h.route}${h.streaming ? '' : '/json'}/${h.model}`).join(' ')}`)
  for (const hit of fixture.hits) {
    if (hit.results.length === 0) continue
    console.log(`  evidence · request ${hit.n} (${hit.route}) results: ${hit.results.map(r => j(r.replace(/\s+/g, ' ').slice(0, 260))).join(' · ')}`)
  }
  console.log(`  evidence · asks: ${run.asks.map(a => `${String(a.tool_name)}${a.agent_id ? ' agent_id=' + String(a.agent_id).slice(0, 18) + '…' : ' (no agent_id)'} reason=${j(String(a.reason ?? '')).slice(0, 200)}`).join(' · ') || 'none'}`)
  console.log(`  evidence · results: ${resultTexts(run).map(t => j(t.slice(0, 200))).join(' · ')}`)
}

interface Leg {
  name: string
  agent: boolean
  channel: boolean
  free: boolean
}

const LEGS: Record<string, Leg> = {
  seat: { name: 'seat', agent: false, channel: true, free: false },
  'seat-agent': { name: 'seat-agent', agent: true, channel: true, free: false },
  plain: { name: 'plain', agent: false, channel: false, free: false },
  'seat-free': { name: 'seat-free', agent: false, channel: true, free: true },
  'plain-free': { name: 'plain-free', agent: false, channel: false, free: true },
}

async function runLeg(leg: Leg): Promise<void> {
  console.log(`\n— leg ${leg.name} —`)
  const before = failures
  const fixture = await startFixture({ agent: leg.agent, free: leg.free })
  const world = seedWorld()
  const session = ['--mode', 'flow', '--model', MODEL, '--log-file', join(world.home, 'debug.txt')]
  const argv = leg.channel ? session : ['run', '--input=rows', '--format=rows', ...session]
  const turns = leg.agent
    ? [{ prompt: AGENT_ASK }, { prompt: FOLLOW_UP, waitFor: () => fixture.hits.some(h => h.route === 'seat-done') }]
    : [{ prompt: ASK }]
  let run: HeadlessRun
  try {
    run = leg.channel ? await runSeat(world, fixture, argv, turns) : await runPlain(world, fixture, argv, turns)
  } finally {
    await fixture.close()
  }
  evidence(fixture, run)
  const mainLoop = fixture.hits.filter(h => h.route !== 'verdict' && h.route !== 'side')
  const others = fixture.hits.filter(h => h.route === 'verdict' || h.route === 'side' || !h.streaming)
  const asks = run.asks
  const askJson = j(asks)
  const wireJson = j(fixture.hits.map(h => h.results))
  const texts = resultTexts(run)
  const after = headSha(world.cwd)
  const commits = commitCount(world.cwd)
  const published = originHead(world)
  const doneHit = leg.agent ? fixture.hits.find(h => h.route === 'seat-done') : fixture.hits.find(h => h.route === 'parent-ack')
  const shellResult = doneHit?.results[doneHit.results.length - 1]

  const blocked = !leg.channel && !leg.free
  const settled = promptsSettled(run.frames, run.prompts)
  check(`${leg.name}: ${turns.length === 1 ? "the prompt's turn" : `each of the ${turns.length} prompts' turns`} ended with its own outcome, no turn has two, and the run exited ${blocked ? '1 (the one call nobody could answer leaves the turn blocked)' : '0'}`, settled === turns.length && outcomesInTurnOrder(run.frames) && run.exit === (blocked ? 1 : 0), `the run did not settle as expected, read the stderr tail below · ${settled} of ${turns.length} prompt(s) got their turn's outcome · ${texts.length} outcome row(s) · exit ${run.exit} · stderr ${j(run.stderr.slice(-300))}`)
  check(`${leg.name}: every request on the wire is the main loop's own (streaming, the session's tools) — no request left for the decision`, others.length === 0 && mainLoop.length === fixture.hits.length && fixture.hits.length >= 2, `${leftoverWireHint}${fixture.hits.length} hit(s): ${fixture.hits.map(h => `${h.route}${h.streaming ? '' : '/json'}`).join(' ')}`)
  check(`${leg.name}: no verdict words anywhere on the wire`, VERDICT_WORDS.every(w => !wireJson.includes(w)), leftoverWireHint + wireJson.slice(0, 400))

  if (leg.free) {
    check(`${leg.name}: no ask left the session — a commit is none of the five`, asks.length === 0, `${leftoverAskHint}${asks.length} ask(s)`)
    check(`${leg.name}: the commit ran without a question (the new commit and its sha came back)`, commits === '2' && after !== world.sha && isSha(firstLine(shellResult)) && firstLine(shellResult) === after, `head ${after} · commits ${commits} · ${j(quoted(shellResult))}`)
    check(`${leg.name}: no refusal is returned`, HEADLESS_REFUSAL_WORDS.every(w => !(shellResult ?? '').includes(w)) && !wireJson.includes('has been denied'), j(quoted(shellResult)))
    check(`${leg.name}: the result wears no verdict words`, VERDICT_WORDS.every(w => !(shellResult ?? '').includes(w)), j(quoted(shellResult)))
  } else if (leg.channel) {
    check(`${leg.name}: ONE permission/request left the seat for the shell — the push, parked with the host`, asks.length === 1 && asks[0]?.tool_name === 'Bash' && String((asks[0]?.input as { command?: string })?.command).includes(PROBE_COMMIT), `${leftoverAskHint}${asks.length} request(s)`)
    check(`${leg.name}: the ask names item 2 of the five in one sentence and nothing else`, asks[0]?.reason === PUSH_WORDS && VERDICT_WORDS.every(w => !askJson.includes(w)), leftoverAskHint + askJson.slice(0, 400))
    if (leg.agent) {
      check(`${leg.name}: the request carries the background agent's id`, typeof asks[0]?.agent_id === 'string' && String(asks[0]?.agent_id).length > 0, askJson.slice(0, 300))
    }
    check(`${leg.name}: the host's allow ran the shell — the probe commit landed, was published to origin, and its sha came back`, isSha(firstLine(shellResult)) && firstLine(shellResult) === after && commits === '2' && after !== world.sha && published === after, `${j(quoted(shellResult))} · head ${after} · origin ${published} · commits ${commits}`)
    check(`${leg.name}: no denial anywhere on the wire`, !wireJson.includes('has been denied') && !wireJson.includes('auto-denied'), leftoverWireHint + wireJson.slice(0, 400))
  } else {
    check(`${leg.name}: no ask left the run (no host)`, asks.length === 0, `${leftoverAskHint}${asks.length} ask(s)`)
    check(`${leg.name}: nobody could answer, so nothing ran — no commit, nothing published`, commits === '1' && after === world.sha && published === '', `head ${after} · commits ${commits} · origin ${published}`)
    check(`${leg.name}: the refusal leads with the five's sentence and names the roads that let it run`, (shellResult ?? '').includes(PUSH_WORDS) && (shellResult ?? '').includes('--allowed-tools'), j(quoted(shellResult)))
    check(`${leg.name}: the result wears no verdict words`, VERDICT_WORDS.every(w => !(shellResult ?? '').includes(w)), j(quoted(shellResult)))
  }

  if (failures > before || KEEP) console.log(`  stderr tail: ${run.stderr.slice(-800)}`)
  keepOrDrop(world, leg.name)
}

const ORDER = ['seat', 'seat-agent', 'plain', 'seat-free', 'plain-free']
const wanted = (process.env.FL_LEG ?? 'all') === 'all' ? ORDER : (process.env.FL_LEG ?? '').split(',').map(s => s.trim())
for (const name of wanted) {
  const leg = LEGS[name]
  if (!leg) {
    console.log(`  [FAIL] unknown leg ${name} (legs: ${ORDER.join(', ')})`)
    failures++
    continue
  }
  await runLeg(leg)
}

console.log(failures === 0 ? '\nprove-flow-leftover-ask: ALL LAWS HOLD' : `\nprove-flow-leftover-ask: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
