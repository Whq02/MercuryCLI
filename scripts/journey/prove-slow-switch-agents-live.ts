#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { posixCaptureDriverOrSkip, skipProof, vshotBudgetMs } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { reachesTool } from '../lib/toolReach.ts'

const driver = posixCaptureDriverOrSkip('switch-agents-live')

const ROOT = join(import.meta.dir, '..', '..')
const DIST = join(ROOT, 'dist', 'mercury.mjs')
const VSHOT = join(ROOT, 'scripts', 'ui', 'vshot.py')
if (!existsSync(DIST)) {
  skipProof('switch-agents-live', 'dist/mercury.mjs absent — build first (the gate prebuilds)')
}

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

const SEAT_ONE = 'harbour-count'
const SEAT_TWO = 'lantern-index'
const ASK = 'switch-drive: launch two in the background'
const CONTINUE = 'switch-drive: continue'
const FIXTURE_API_KEY = 'fixture-key-000'
const FABLE = 'claude-fable-5-1'
const OPUS = 'claude-opus-5'
const INSPECT_BOUND_MS = 5_000
const SEAT_HOLD_MS = vshotBudgetMs(280_000)
const SEAT_CALL_MS = SEAT_HOLD_MS + 20_000
const ENDED_RUN = 'The previous run ended before this call returned a result; whether the call started or finished is not known.'

type Route = 'launch' | 'launch-ack' | 'continue' | 'inspect-ack' | 'seat' | 'seat-ack' | 'side'
interface Hit {
  route: Route
  model: string
  seat: string | null
  pid: number | null
  atMs: number
  registry?: string
  notices?: number
  inspectMs?: number
}
interface Fixture {
  base: string
  hits: Hit[]
  killedPid: number | null
  close(): Promise<void>
}
const sse = (obj: unknown): string => `data: ${JSON.stringify(obj)}\n\n`

type Block = { type?: string; id?: string; name?: string; text?: string; tool_use_id?: string; content?: unknown }
type Item = { role?: string; content?: unknown }
const itemsOf = (body: unknown): Item[] => {
  const b = body as { messages?: unknown }
  return Array.isArray(b?.messages) ? (b.messages as Item[]) : []
}
const blocksOf = (content: unknown): Block[] => (Array.isArray(content) ? (content as Block[]) : [])
const textOf = (content: unknown): string =>
  typeof content === 'string' ? content : blocksOf(content).filter(b => b.type === 'text' && typeof b.text === 'string').map(b => b.text as string).join('\n')

function answeredTool(items: Item[]): { name: string; resultText: string } | null {
  const last = items[items.length - 1]
  if (!last || last.role !== 'user') return null
  const results = blocksOf(last.content).filter(b => b.type === 'tool_result' && typeof b.tool_use_id === 'string')
  if (results.length === 0) return null
  const ids = new Set(results.map(b => b.tool_use_id as string))
  for (let i = items.length - 2; i >= 0; i--) {
    const item = items[i]!
    if (item.role !== 'assistant') continue
    const use = blocksOf(item.content).find(b => b.type === 'tool_use' && typeof b.id === 'string' && ids.has(b.id))
    if (use) return { name: use.name ?? '', resultText: textOf(results[0]!.content) }
  }
  return null
}

const userTexts = (items: Item[]): string[] =>
  items
    .filter(item => item.role === 'user')
    .flatMap(item => (typeof item.content === 'string' ? [item.content] : blocksOf(item.content).flatMap(b => (b.type === 'text' && typeof b.text === 'string' ? [b.text] : b.type === 'tool_result' ? [textOf(b.content)] : []))))
const noticeCount = (items: Item[]): number =>
  userTexts(items)
    .flatMap(text => text.match(/<task-notification>[\s\S]*?<\/task-notification>/g) ?? [])
    .filter(row => /<status>(killed|stopped)<\/status>/.test(row)).length

function routeOf(body: unknown): { route: Route; seat: string | null; resultText: string; notices: number } {
  const items = itemsOf(body)
  const answered = answeredTool(items)
  const notices = noticeCount(items)
  if (answered) {
    if (answered.name === 'Crewmate') return { route: 'launch-ack', seat: null, resultText: answered.resultText, notices }
    if (answered.name === 'Inspect') return { route: 'inspect-ack', seat: null, resultText: answered.resultText, notices }
    if (answered.name === 'Bash') {
      const text = items.map(i => (i.role === 'user' ? textOf(i.content) : '')).join('\n')
      return { route: answered.resultText.includes(ENDED_RUN) ? 'seat' : 'seat-ack', seat: text.includes(SEAT_ONE) ? SEAT_ONE : SEAT_TWO, resultText: answered.resultText, notices }
    }
  }
  const last = [...items].reverse().find(i => i.role === 'user')
  const text = last ? textOf(last.content) : ''
  if (text.includes('switch-seat:') && reachesTool(body, 'Bash')) return { route: 'seat', seat: text.includes(SEAT_ONE) ? SEAT_ONE : SEAT_TWO, resultText: '', notices }
  if (text.includes('switch-drive:') && text.includes('continue') && reachesTool(body, 'Inspect')) return { route: 'continue', seat: null, resultText: '', notices }
  if (text.includes('switch-drive:') && !text.includes('continue') && reachesTool(body, 'Crewmate')) return { route: 'launch', seat: null, resultText: '', notices }
  return { route: 'side', seat: null, resultText: '', notices }
}

type Answer = { type: 'text'; text: string } | { type: 'tool_use'; name: string; input: Record<string, unknown> }
function answer(model: string, blocks: Answer[], usage: { input: number; output: number }): string {
  const stop = blocks.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn'
  const parts: string[] = [
    `event: message_start\n${sse({ type: 'message_start', message: { id: `msg_sw_${Date.now() % 1e6}_${Math.floor(Math.random() * 1e4)}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: usage.input, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 } } })}`,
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
        `event: content_block_start\n${sse({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: `toolu_sw_${Date.now() % 100000}_${index}_${Math.floor(Math.random() * 1e4)}`, name: block.name, input: {} } })}`,
        `event: content_block_delta\n${sse({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } })}`,
        `event: content_block_stop\n${sse({ type: 'content_block_stop', index })}`,
      )
    }
  })
  parts.push(
    `event: message_delta\n${sse({ type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { input_tokens: usage.input, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: usage.output } })}`,
    `event: message_stop\n${sse({ type: 'message_stop' })}`,
  )
  return parts.join('')
}

function runnerPid(home: string): number | null {
  try {
    const file = join(home, 'daemon', 'concourse-workers.json')
    if (!existsSync(file)) return null
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { workers?: Record<string, { pid?: number; endedAt?: number; spawnedAt?: number }> }
    const live = Object.values(raw.workers ?? {})
      .filter(w => w.endedAt === undefined && typeof w.pid === 'number')
      .sort((a, b) => (b.spawnedAt ?? 0) - (a.spawnedAt ?? 0))
    return live[0]?.pid ?? null
  } catch {
    return null
  }
}

async function startFixture(port: number, home: string, opts: { killAfterLaunchMs?: number }): Promise<Fixture> {
  const hits: Hit[] = []
  let inspectAskedAt = 0
  let checks = 0
  const fixture: Fixture = { base: '', hits, killedPid: null, close: async () => {} }
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => {
      const url = (req.url ?? '').split('?')[0] ?? ''
      if (!url.includes('/v1/messages')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(url.endsWith('/models') ? JSON.stringify({ object: 'list', data: [], models: [] }) : '{}')
        return
      }
      let body: unknown = null
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        body = null
      }
      const model = typeof (body as { model?: unknown })?.model === 'string' ? (body as { model: string }).model : 'fixture'
      const { route, seat, resultText, notices } = routeOf(body)
      const hit: Hit = { route, model, seat, pid: runnerPid(home), atMs: Date.now() }
      let blocks: Answer[]
      let usage: { input: number; output: number }
      switch (route) {
        case 'launch':
          blocks = [
            { type: 'text', text: 'launching two in the background' },
            { type: 'tool_use', name: 'Crewmate', input: { description: SEAT_ONE, prompt: `switch-seat: count the ${SEAT_ONE}`, crewmate_type: 'mercury-crew', run_in_background: true } },
            { type: 'tool_use', name: 'Crewmate', input: { description: SEAT_TWO, prompt: `switch-seat: index the ${SEAT_TWO}`, crewmate_type: 'mercury-crew', run_in_background: true } },
          ]
          usage = { input: 1200, output: 90 }
          break
        case 'launch-ack':
          blocks = [{ type: 'text', text: 'switch-drive: launched two in the background.' }]
          usage = { input: 1500, output: 30 }
          if (opts.killAfterLaunchMs !== undefined && fixture.killedPid === null) {
            const delay = opts.killAfterLaunchMs
            setTimeout(() => {
              const pid = runnerPid(home)
              if (pid === null) return
              fixture.killedPid = pid
              try {
                process.kill(pid, 'SIGKILL')
              } catch {
              }
            }, delay).unref?.()
          }
          break
        case 'continue':
          blocks = [{ type: 'tool_use', name: 'Inspect', input: { ref: 'mercury://agent' } }]
          usage = { input: 1600, output: 40 }
          inspectAskedAt = Date.now()
          break
        case 'inspect-ack': {
          const summary = resultText.match(/\d+ task\(s\) · \d+ running/)?.[0] ?? 'no summary'
          hit.registry = summary
          hit.notices = notices
          hit.inspectMs = inspectAskedAt > 0 ? Date.now() - inspectAskedAt : -1
          checks += 1
          blocks = [{ type: 'text', text: `switch-drive: check ${checks}: registry says ${summary} · notices ${notices}` }]
          usage = { input: 1700, output: 50 }
          break
        }
        case 'seat':
          blocks = [{ type: 'tool_use', name: 'Bash', input: { command: `sleep ${SEAT_HOLD_MS / 1000}`, description: 'hold the seat', timeout: SEAT_CALL_MS } }]
          usage = { input: 900, output: 40 }
          break
        case 'seat-ack':
          blocks = [{ type: 'text', text: `switch-seat-done: ${seat ?? 'seat'}.` }]
          usage = { input: 950, output: 60 }
          break
        default:
          blocks = [{ type: 'text', text: 'ok' }]
          usage = { input: 20, output: 2 }
      }
      hits.push(hit)
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.end(answer(model, blocks, usage))
    })
  })
  await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve))
  const address = server.address()
  const bound = typeof address === 'object' && address !== null ? address.port : port
  fixture.base = `http://127.0.0.1:${bound}`
  fixture.close = () => new Promise<void>(resolve => server.close(() => resolve()))
  return fixture
}

interface Capture {
  text: string
  marks: Record<string, string>
  sends: number
  receipts: number
  endReason: string
}
type Grid = Array<Array<{ c?: string } | string>>
const gridText = (grid: Grid): string =>
  grid.map(row => row.map(c => (typeof c === 'object' && c !== null ? (c.c ?? ' ') : String(c))).join('').trimEnd()).join('\n')

async function capture(cfg: Record<string, unknown>, env: Record<string, string>, budgetMs: number): Promise<Capture> {
  const dir = mkdtempSync(join(tmpdir(), 'switch-drive-cfg-'))
  const cfgPath = join(dir, 'cfg.json')
  const outPath = join(dir, 'grid.json')
  writeFileSync(cfgPath, JSON.stringify({ ...cfg, out: outPath }))
  const stderr: string[] = []
  await new Promise<void>((resolve, reject) => {
    const child = spawn(driver.python, [VSHOT, cfgPath], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    const deadline = setTimeout(() => child.kill('SIGKILL'), vshotBudgetMs(budgetMs))
    child.stderr?.on('data', c => stderr.push(String(c)))
    child.on('error', reject)
    child.on('close', () => {
      clearTimeout(deadline)
      resolve()
    })
  })
  if (!existsSync(outPath)) throw new Error(`vshot wrote no grid: ${stderr.join('').slice(0, 400)}`)
  const payload = JSON.parse(readFileSync(outPath, 'utf8')) as {
    grid: Grid
    sendReceipts?: unknown[]
    marks?: Array<{ label: string; grid: Grid }>
    endReason?: string
  }
  const marks: Record<string, string> = {}
  for (const m of payload.marks ?? []) marks[m.label] = gridText(m.grid)
  rmSync(dir, { recursive: true, force: true })
  return {
    text: gridText(payload.grid),
    marks,
    sends: Array.isArray(cfg.sends) ? cfg.sends.length : 0,
    receipts: Array.isArray(payload.sendReceipts) ? payload.sendReceipts.length : 0,
    endReason: payload.endReason ?? '',
  }
}

function seedWorld(): { home: string; cwd: string } {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'switch-drive-home-')))
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'switch-drive-cwd-')))
  seedFirstRun(home, [cwd])
  return { home, cwd }
}

function driveEnv(home: string, fixtureBase: string): Record<string, string> {
  return {
    MERCURY_CONFIG_DIR: home,
    MERCURY_DAEMON_DIR: join(home, 'daemon'),
    MERCURY_CREDENTIAL_STORE: 'file',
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
    MERCURY_SHELL_MAX_TIMEOUT_MS: String(SEAT_CALL_MS),
  }
}

const agentRow = (text: string, name: string, ...words: Array<string | RegExp>): boolean =>
  text.split('\n').some(line => line.includes(name) && words.every(w => (typeof w === 'string' ? line.includes(w) : w.test(line))))
const flat = (s: string): string => s.replace(/\s+/g, ' ')
function sessionFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) out.push(...sessionFiles(path))
    else if (name.endsWith('.jsonl')) out.push(path)
  }
  return out
}

const bootSends = (ask: string): Array<Record<string, unknown>> => [
  { data: '\r', atTick: 999, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, requireAwait: true, minTick: 10, awaitStableTicks: 6, awaitSettleTicks: 4 },
  { data: ask, atTick: 999, awaitText: 'ype a prompt', requireAwait: true, minTick: 2, awaitSettleTicks: 3 },
  { data: '\r', afterPrevTicks: 4 },
]
const switchSends = (model: string, chipAfter: string, mark: string): Array<Record<string, unknown>> => [
  { data: `/model ${model}\r`, afterPrevTicks: 6 },
  { data: '\r', afterPrevTicks: 12, awaitText: 'Model switch preview', minTick: 2, awaitSettleTicks: 3 },
  { data: `${CONTINUE}\r`, atTick: 999, awaitText: chipAfter, requireAwait: true, minTick: 4, awaitSettleTicks: 3, mark },
]

function dump(label: string, frame: string | undefined, cols: number): void {
  console.log(`\n── ${label} ──`)
  if (frame === undefined) {
    console.log('(no frame)')
    return
  }
  for (const row of frame.split('\n')) if (row.trim()) console.log(`│ ${row.slice(0, cols)}`)
}

const LEG = process.env.SWITCH_LEG ?? 'all'
const KEEP = process.env.SWITCH_KEEP === '1'
const hitLine = (hits: Hit[]): string => hits.map(h => `${h.route}${h.seat ? `(${h.seat})` : ''}:${h.model}:pid${h.pid ?? '?'}${h.registry ? `:[${h.registry}·n${h.notices}·${h.inspectMs}ms]` : ''}`).join(' ')

async function switchLeg(): Promise<void> {
  console.log('\n— switch · 120×40 —')
  const before = failures
  const { home, cwd } = seedWorld()
  const fixture = await startFixture(Number(process.env.SWITCH_PORT_SWITCH ?? 0), home, {})
  const COLS = 120
  const ROWS = 40
  let cap: Capture
  try {
    cap = await capture(
      {
        cols: COLS,
        rows: ROWS,
        total: 700,
        cwd,
        argv: ['node', DIST, '--model', FABLE],
        sends: [
          ...bootSends(ASK),
          { data: '/crewmates', atTick: 999, awaitText: 'launched two in the background', requireAwait: true, minTick: 2, awaitSettleTicks: 10, mark: 'launched' },
          { data: '\r', afterPrevTicks: 4 },
          { data: '\x1b', atTick: 999, awaitText: 'Crewmates', requireAwait: true, minTick: 2, awaitSettleTicks: 3, mark: 'crew-launched' },
          ...switchSends(OPUS, 'Opus 5 ·', 'opus-set'),
          { data: '/crewmates', atTick: 999, awaitText: 'check 1:', requireAwait: true, minTick: 4, awaitSettleTicks: 6, mark: 'after-opus' },
          { data: '\r', afterPrevTicks: 4 },
          { data: '\x1b', atTick: 999, awaitText: 'Crewmates', requireAwait: true, minTick: 2, awaitSettleTicks: 3, mark: 'crew-opus' },
          ...switchSends(FABLE, 'Fable 5.1 ·', 'fable-set'),
          { data: '/crewmates', atTick: 999, awaitText: 'check 2:', requireAwait: true, minTick: 4, awaitSettleTicks: 6, mark: 'after-fable' },
          { data: '\r', afterPrevTicks: 4 },
          { data: '\x1b', atTick: 999, awaitText: 'Crewmates', requireAwait: true, minTick: 2, awaitSettleTicks: 3, mark: 'crew-fable' },
        ],
        stableTicks: 6,
      },
      driveEnv(home, fixture.base),
      300_000,
    )
  } finally {
    await fixture.close()
  }
  const tag = 'switch'
  const { marks } = cap
  if (KEEP) for (const [label, frame] of Object.entries(marks)) dump(`${tag} · ${label}`, frame, COLS)
  console.log(`  hits: ${hitLine(fixture.hits)}`)
  check(`${tag}: every send became due (the frames the sends waited on all painted)`, cap.receipts === cap.sends, `${cap.receipts}/${cap.sends} · end ${cap.endReason} · a send never became due: read the frames dumped below for the text it awaited, then the send list in switchLeg of this script`)
  const parentHits = fixture.hits.filter(h => h.route !== 'seat' && h.route !== 'seat-ack' && h.route !== 'side')
  check(`${tag}: the parent launched once and never again (no phantom launch on either model)`, fixture.hits.filter(h => h.route === 'launch').length === 1 && fixture.hits.filter(h => h.route === 'launch-ack').length === 1, `hits ${hitLine(fixture.hits)} · the parent model launched the crewmates again after a model switch, so the switch must keep the turn and the launch receipts`)
  check(`${tag}: the two continues rode the switched models in order — opus, then fable back`, parentHits.filter(h => h.route === 'continue').map(h => h.model).join(',') === `${OPUS},${FABLE}`, `${parentHits.map(h => `${h.route}:${h.model}`).join(' ')} · the continue request after each /model switch must carry the switched model, so the switch did not reach the next request`)
  const seats = fixture.hits.filter(h => h.route === 'seat')
  check(`${tag}: both seats asked once and neither settled (their shell sleeps outlive the drive)`, seats.length === 2 && new Set(seats.map(h => h.seat)).size === 2 && !fixture.hits.some(h => h.route === 'seat-ack'), `seat hits ${seats.map(h => h.seat).join(',')} · each agent must ask once and keep its shell sleep running; a second ask or a seat-ack means the agent was relaunched or settled by the switch`)
  const pids = new Set(fixture.hits.map(h => h.pid).filter((p): p is number => typeof p === 'number'))
  check(`${tag}: ONE runner process across both switches — the seat switches in place, never a respawn`, pids.size === 1, `pids ${[...pids].join(',')} · more than one runner pid means the seat respawned on /model instead of switching in place`)
  const acks = fixture.hits.filter(h => h.route === 'inspect-ack')
  check(`${tag}: the registry answered the model's Inspect on both models: 2 task(s) · 2 running`, acks.length === 2 && acks.every(h => h.registry === '2 task(s) · 2 running'), `${acks.map(h => h.registry).join(' | ')} · the Inspect answer for mercury://agent must list both agents as running, see the summary line in src/integrations/resources/adapters/agent.ts`)
  check(`${tag}: no death notice rode either request (none was due — the agents lived)`, acks.every(h => h.notices === 0), `notices ${acks.map(h => h.notices).join(',')} · a killed or stopped task-notification reached the model after a switch although the agents lived`)
  check(`${tag}: the Inspect answer landed within ${INSPECT_BOUND_MS} ms at ${COLS}×${ROWS}`, acks.every(h => (h.inspectMs ?? Infinity) < INSPECT_BOUND_MS), `${acks.map(h => `${h.inspectMs}ms`).join(' ')} · the Inspect call took too long to answer after a switch, see src/integrations/resources/adapters/agent.ts`)
  for (const label of ['launched', 'after-opus', 'after-fable']) {
    const frame = marks[label] ?? ''
    check(`${tag}: the rail's crew rows read both agents running with their token figure at '${label}' (the word context returns where the 28-column row has room)`, (flat(frame).match(/◐ [a-z-…]+ · \d[\d.,]*k?(?: context)?(?= |$|│)/g) ?? []).length >= 2, `${flat(frame).slice(0, 200)} · the rail must show a running row with its token figure for both agents`)
  }
  for (const label of ['crew-launched', 'crew-opus', 'crew-fable']) {
    const frame = marks[label] ?? ''
    check(`${tag}: the Crew view at '${label}' — both rows running, the count label`, agentRow(frame, SEAT_ONE, /\brunning\b/) && agentRow(frame, SEAT_TWO, /\brunning\b/) && frame.includes('crew · 2 running') && frame.includes('Crewmates (2)'), `${flat(frame).slice(0, 300)} · the Crew view must list both agents as running with the count label crew · 2 running and the title Crewmates (2)`)
  }
  check(`${tag}: the transcript carries the registry's own words after each switch`, (marks['after-opus'] ?? '').includes('check 1: registry says 2 task(s) · 2 running') && (marks['after-fable'] ?? '').includes('check 2: registry says 2 task(s) · 2 running'), `after-opus ${flat(marks['after-opus'] ?? '').slice(0, 200)} · after-fable ${flat(marks['after-fable'] ?? '').slice(0, 200)} · the model reply after each switch must carry the registry summary line from Inspect`)
  if (failures > before && !KEEP) for (const [label, frame] of Object.entries(marks)) dump(`${tag} · ${label}`, frame, COLS)
  if (failures > before || KEEP) dump(`${tag} · final grid`, cap.text, COLS)
  if (KEEP) console.log(`[keep] ${tag} home ${home} cwd ${cwd}`)
  else {
    rmSync(home, { recursive: true, force: true })
    rmSync(cwd, { recursive: true, force: true })
  }
}

async function restartLeg(): Promise<void> {
  console.log('\n— restart · 80×22 —')
  const before = failures
  const { home, cwd } = seedWorld()
  const fixture = await startFixture(Number(process.env.SWITCH_PORT_RESTART ?? 0), home, { killAfterLaunchMs: 2_500 })
  const COLS = 80
  const ROWS = 22
  let cap: Capture
  try {
    cap = await capture(
      {
        cols: COLS,
        rows: ROWS,
        total: 500,
        cwd,
        argv: ['node', DIST, '--model', FABLE],
        sends: [
          ...bootSends(ASK),
          { data: `${CONTINUE}\r`, atTick: 999, awaitText: 'launched two in the background', requireAwait: true, minTick: 2, awaitSettleTicks: 45, mark: 'launched' },
          { data: '/crewmates', atTick: 999, awaitText: 'check 1:', requireAwait: true, minTick: 4, awaitSettleTicks: 6, mark: 'after-restart' },
          { data: '\r', afterPrevTicks: 4 },
          { data: '\x1b', atTick: 999, awaitText: 'Crewmates', requireAwait: true, minTick: 2, awaitSettleTicks: 3, mark: 'crew-restart' },
        ],
        stableTicks: 6,
      },
      driveEnv(home, fixture.base),
      240_000,
    )
  } finally {
    await fixture.close()
  }
  const tag = 'restart'
  const { marks } = cap
  if (KEEP) for (const [label, frame] of Object.entries(marks)) dump(`${tag} · ${label}`, frame, COLS)
  console.log(`  hits: ${hitLine(fixture.hits)} · killed pid ${fixture.killedPid ?? 'none'}`)
  check(`${tag}: every send became due`, cap.receipts === cap.sends, `${cap.receipts}/${cap.sends} · end ${cap.endReason} · a send never became due: read the frames dumped below for the text it awaited, then the send list in restartLeg of this script`)
  const seatHits = fixture.hits.filter(h => h.route === 'seat')
  const seatLine = seatHits.map(h => `${h.seat}:pid${h.pid}`).join(' ')
  check(`${tag}: the runner was killed while both agents ran`, fixture.killedPid !== null && seatHits.filter(h => h.pid === fixture.killedPid).length === 2, `seats ${seatLine} · killed ${fixture.killedPid} · the runner must be killed after both agents asked, so the kill timer fired too early or too late, or no runner pid was found in daemon/concourse-workers.json`)
  const ack = fixture.hits.find(h => h.route === 'inspect-ack')
  const continueHit = fixture.hits.find(h => h.route === 'continue')
  check(`${tag}: the daemon relaunched the runner — the continue rode a NEW pid`, continueHit !== undefined && continueHit.pid !== null && continueHit.pid !== fixture.killedPid, `continue pid ${continueHit?.pid} · killed ${fixture.killedPid} · the daemon must start a new runner for the continue after the kill, see src/daemon/concourse-workers/store.ts`)
  check(`${tag}: the fresh runner relaunched both agents from their transcripts — each seat's request reached the wire again on the new pid`, seatHits.filter(h => h.pid !== null && h.pid !== fixture.killedPid).length === 2, `seats ${seatLine} · the new runner must relaunch both agents from their transcripts, see src/daemon/runner/resumeHydration.ts and reconcileBackgroundLaunchesOnResume in src/engine/tasks/local-agent/launchReceipts.ts`)
  check(`${tag}: the model's next request carried NO death notice — the relaunched agents live`, ack !== undefined && ack.notices === 0, `notices ${ack?.notices} · the relaunched agents must not be reported as killed or stopped, see reconcileBackgroundLaunchesOnResume in src/engine/tasks/local-agent/launchReceipts.ts`)
  check(`${tag}: the registry answered the model: 2 task(s) · 2 running (the relaunched records, both live)`, ack?.registry === '2 task(s) · 2 running', `${ack?.registry} · the registry must list both relaunched agents as running, see the summary line in src/integrations/resources/adapters/agent.ts`)
  check(`${tag}: told the truth, the model launched nothing more`, fixture.hits.filter(h => h.route === 'launch').length === 1, `hits ${hitLine(fixture.hits)} · the model must see the agents as running after the restart and not launch again`)
  check(`${tag}: the Inspect answer landed within ${INSPECT_BOUND_MS} ms at ${COLS}×${ROWS}`, ack !== undefined && (ack.inspectMs ?? Infinity) < INSPECT_BOUND_MS, `${ack?.inspectMs}ms · the Inspect call took too long or never answered after the restart, see src/integrations/resources/adapters/agent.ts`)
  const crew = marks['crew-restart'] ?? ''
  const crewRows = crew.split('\n').filter(line => line.includes(SEAT_ONE) || line.includes(SEAT_TWO) || line.includes('sub-agents'))
  check(`${tag}: the Crew view reads both agents running again — never stopped, never the store's word`, agentRow(crew, SEAT_ONE, /\brunning\b/) && agentRow(crew, SEAT_TWO, /\brunning\b/) && !crewRows.some(line => /\b(killed|stopped)\b/.test(line)) && crew.includes('crew · 2 running') && crew.includes('Crewmates (2)'), `${crewRows.map(flat).join(' | ').slice(0, 300)} · after the restart the Crew view must read both agents running, never killed or stopped`)
  check(`${tag}: the registry's own rows read running, never the store's word`, /\(running · harbour/.test(flat(marks['after-restart'] ?? '')) && /\(running · lantern/.test(flat(marks['after-restart'] ?? '')) && !(marks['after-restart'] ?? '').includes('killed'), `${flat(marks['after-restart'] ?? '').slice(0, 300)} · the registry rows in the /crewmates view must read running for both agents after the restart`)
  const afterRestart = flat((marks['after-restart'] ?? '').replace(/^│ ?/gm, ''))
  check(`${tag}: the transcript carries the registry's words and the notice count`, afterRestart.includes('check 1: registry says 2 task(s) · 2 running') && afterRestart.includes('notices 0'), `${afterRestart.slice(0, 300)} · the model reply after the restart must carry the registry summary and notices 0`)
  const carryRow = 'runner restarted after a crash: 2 background crewmates relaunched, 0 delivered from their receipts, 0 stopped'
  const sessionText = sessionFiles(join(home, 'projects')).map(f => readFileSync(f, 'utf8')).join('\n')
  check(`${tag}: the session file holds the one row that says what the restart carried: ${carryRow}`, sessionText.includes(carryRow), `${sessionText.split('\n').filter(l => l.includes('runner restarted')).map(l => l.slice(0, 200)).join(' | ') || 'no restart row'} · the carry row is written by restartCarryRow in src/engine/tasks/local-agent/launchReceipts.ts and its counts come from the runner resume in src/daemon/runner/resumeHydration.ts`)
  if (failures > before && !KEEP) for (const [label, frame] of Object.entries(marks)) dump(`${tag} · ${label}`, frame, COLS)
  if (failures > before || KEEP) dump(`${tag} · final grid`, cap.text, COLS)
  if (KEEP) console.log(`[keep] ${tag} home ${home} cwd ${cwd}`)
  else {
    rmSync(home, { recursive: true, force: true })
    rmSync(cwd, { recursive: true, force: true })
  }
}

if (LEG === 'all' || LEG === 'switch') await switchLeg()
if (LEG === 'all' || LEG === 'restart') await restartLeg()

console.log(failures === 0 ? '\nprove-switch-agents-live: ALL LAWS HOLD' : `\nprove-switch-agents-live: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
