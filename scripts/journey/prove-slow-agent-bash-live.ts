#!/usr/bin/env bun
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findOnPath, noteProofSkip, resolveCaptureDriver, skipProof, vshotBudgetMs } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { inputLine, outcomesInTurnOrder, parseFrame, promptOutcome, promptRow } from '../lib/rows.ts'
import { hostRunner } from '../lib/runnerHost.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { listedTools, reachesTool } from '../lib/toolReach.ts'

const ROOT = join(import.meta.dir, '..', '..')
const DIST = join(ROOT, 'dist', 'mercury.mjs')
const VSHOT = join(ROOT, 'scripts', 'ui', 'vshot.py')
if (!existsSync(DIST)) {
  skipProof('agent-bash-live', 'dist/mercury.mjs absent — build first (the gate prebuilds)')
}
const DRIVER = resolveCaptureDriver()

let failures = 0
const LEG_HINT = 'where to look: the evidence line above lists every request this leg made (route, dialect, model, tools); a wire check fails when the seat agent did not get Bash, a command was refused or not run, or the report did not reach the parent; the consent card is src/permissions/cards/bash/ShellPermissionRequest.tsx and the headless auto-denied note comes from src/engine/tool-dispatch/toolExecution.ts; rebuild dist with bun run build.ts after a source change, and rerun one leg with AB_LEG=<leg> and AB_KEEP=1'
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}${!cond ? ` — ${LEG_HINT}` : ''}`)
}
const KEEP = process.env.AB_KEEP === '1'

const ASK = 'agent-bash: launch the shell probe'
const FOLLOW_UP = 'agent-bash: what did the agent report?'
const SEAT_BRIEF = 'agent-bash-seat: run the shell probe in the working directory and report the sha'
const READ_ONLY_COMMAND = 'git rev-parse --short HEAD'
const PROBE_COMMIT = 'agent-bash-probe'
const WRITING_COMMAND = `git commit --allow-empty -q -m ${PROBE_COMMIT} && git rev-parse --short HEAD`
const CARD_WORDS = 'Do you want to proceed?'
const BLOCK_REASON = 'agent-bash: the fixture safety check blocks the probe commit'
const CARD_BLOCK_WORDS = "Flow's safety check blocked this"
const GPT_MODEL = 'gpt-5.6-sol'
const OLDER_GPT = 'gpt-5.2'
const FIXTURE_API_KEY = 'fixture-key-000'

type Dialect = 'anthropic' | 'openai'
type Route = 'classifier' | 'parent-search' | 'parent' | 'parent-ack' | 'seat-1' | 'seat-2' | 'seat-done' | 'side'
interface Hit {
  n: number
  route: Route
  dialect: Dialect
  streaming: boolean
  model: string
  tools: string[]
  results: string[]
  body: unknown
}
interface Fixture {
  base: string
  hits: Hit[]
  routeSeen(route: string, ceilingMs: number): Promise<boolean>
  close(): Promise<void>
}

const sse = (obj: unknown): string => `data: ${JSON.stringify(obj)}\n\n`

function textOf(content: unknown, blockType: string): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map(block => {
      const b = block as { type?: string; text?: string }
      return b?.type === blockType && typeof b.text === 'string' ? b.text : ''
    })
    .join('')
}

function userTextsOf(body: unknown, dialect: Dialect): string[] {
  const out: string[] = []
  if (dialect === 'anthropic') {
    for (const m of (body as { messages?: unknown[] })?.messages ?? []) {
      const msg = m as { role?: string; content?: unknown }
      if (msg.role !== 'user') continue
      const text = textOf(msg.content, 'text')
      if (text.trim() !== '') out.push(text)
    }
    return out
  }
  for (const item of (body as { input?: unknown[] })?.input ?? []) {
    const row = item as { type?: string; role?: string; content?: unknown }
    if (row.type !== 'message' || row.role !== 'user') continue
    const text = textOf(row.content, 'input_text')
    if (text.trim() !== '') out.push(text)
  }
  return out
}

function resultTextsOf(body: unknown, dialect: Dialect): string[] {
  const out: string[] = []
  if (dialect === 'anthropic') {
    const messages = (body as { messages?: unknown[] })?.messages ?? []
    const searches = new Set(messages.flatMap(m => {
      const content = (m as { content?: unknown }).content
      if (!Array.isArray(content)) return []
      return (content as Array<{ type?: string; name?: string; id?: string }>).flatMap(block => block.type === 'tool_use' && block.name === 'ToolSearch' && block.id ? [block.id] : [])
    }))
    for (const m of messages) {
      const msg = m as { role?: string; content?: unknown }
      if (msg.role !== 'user' || !Array.isArray(msg.content)) continue
      for (const block of msg.content as Array<{ type?: string; tool_use_id?: string; content?: unknown }>) {
        if (block.type === 'tool_result' && !searches.has(block.tool_use_id ?? '')) out.push(textOf(block.content, 'text'))
      }
    }
    return out
  }
  const input = (body as { input?: unknown[] })?.input ?? []
  const searches = new Set(input.flatMap(item => {
    const row = item as { type?: string; name?: string; call_id?: string }
    return row.type === 'function_call' && row.name === 'ToolSearch' && row.call_id ? [row.call_id] : []
  }))
  for (const item of input) {
    const row = item as { type?: string; call_id?: string; output?: unknown }
    if (row.type !== 'function_call_output' || searches.has(row.call_id ?? '')) continue
    out.push(typeof row.output === 'string' ? row.output : textOf(row.output, 'input_text'))
  }
  return out
}

function routeOf(body: unknown, dialect: Dialect): { route: Route; tools: string[]; results: string[] } {
  const tools = listedTools(body)
  const results = resultTextsOf(body, dialect)
  if (tools.includes('classify_result')) return { route: 'classifier', tools, results }
  if (tools.includes('Crewmate')) return { route: results.length === 0 ? 'parent' : 'parent-ack', tools, results }
  const texts = userTextsOf(body, dialect)
  if (texts.some(text => text.includes('agent-bash-seat:'))) {
    const route: Route = results.length === 0 ? 'seat-1' : results.length === 1 ? 'seat-2' : 'seat-done'
    return { route, tools, results }
  }
  if (texts.some(text => text.includes(ASK)) && tools.includes('ToolSearch')) return { route: 'parent-search', tools, results }
  return { route: 'side', tools, results }
}

type Block =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; name: string; input: Record<string, unknown> }

function anthropicJsonAnswer(n: number, model: string, blocks: Block[], usage: { input: number; output: number }): string {
  const stop = blocks.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn'
  const content = blocks.map((block, index) =>
    block.type === 'text' ? { type: 'text', text: block.text } : { type: 'tool_use', id: `toolu_ab_${n}_${index}`, name: block.name, input: block.input },
  )
  return JSON.stringify({
    id: `msg_ab_${n}`,
    type: 'message',
    role: 'assistant',
    model,
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: usage.input, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: usage.output },
  })
}

function anthropicAnswer(n: number, model: string, blocks: Block[], usage: { input: number; output: number }): string {
  const stop = blocks.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn'
  const parts: string[] = [
    `event: message_start\n${sse({ type: 'message_start', message: { id: `msg_ab_${n}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: usage.input, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 } } })}`,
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
        `event: content_block_start\n${sse({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: `toolu_ab_${n}_${index}`, name: block.name, input: {} } })}`,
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

function responsesAnswer(n: number, blocks: Block[], usage: { input: number; output: number }): string {
  const rid = `resp_ab_${n}`
  const parts: string[] = [sse({ type: 'response.created', response: { id: rid } })]
  blocks.forEach((block, index) => {
    if (block.type === 'text') {
      parts.push(
        sse({ type: 'response.output_text.delta', delta: block.text }),
        sse({ type: 'response.output_item.done', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: block.text }] } }),
      )
    } else {
      parts.push(
        sse({ type: 'response.output_item.done', item: { type: 'function_call', call_id: `call_ab_${n}_${index}`, name: block.name, arguments: JSON.stringify(block.input) } }),
      )
    }
  })
  parts.push(sse({ type: 'response.completed', response: { id: rid, usage: { input_tokens: usage.input, output_tokens: usage.output, input_tokens_details: { cached_tokens: 0 } } } }))
  return parts.join('')
}

const firstLine = (text: string | undefined): string => (text ?? '').trim().split('\n')[0]?.trim() ?? ''

function seatReport(results: string[]): string {
  const last = firstLine(results[results.length - 1])
  return /^[0-9a-f]{7,12}$/.test(last) ? `agent-bash-seat-done: sha=${last}` : `agent-bash-seat-done: not-a-sha (${(results[results.length - 1] ?? '').trim().replace(/\s+/g, ' ').slice(0, 200)})`
}

function parentReport(body: unknown): string {
  const serialized = JSON.stringify(body)
  const matches = [...serialized.matchAll(/agent-bash-seat-done: (sha=[0-9a-f]+|not-a-sha)/g)]
  const last = matches[matches.length - 1]
  if (!last) return 'agent-bash: launched; the report arrives with the next turn'
  return `agent-bash: reported ${last[1]}`
}

async function startFixture(port: number, opts: { background: boolean; classifierBlocks?: boolean }): Promise<Fixture> {
  const hits: Hit[] = []
  const waiters: Array<{ route: string; settle: (seen: boolean) => void }> = []
  const noteHit = (hit: Hit): void => {
    hits.push(hit)
    for (const waiter of waiters.splice(0)) {
      if (waiter.route === hit.route) waiter.settle(true)
      else waiters.push(waiter)
    }
  }
  const routeSeen = (route: string, ceilingMs: number): Promise<boolean> => {
    if (hits.some(h => h.route === route)) return Promise.resolve(true)
    return new Promise<boolean>(resolve => {
      const waiter = { route, settle: (seen: boolean) => { clearTimeout(ceiling); resolve(seen) } }
      const ceiling = setTimeout(() => {
        const at = waiters.indexOf(waiter)
        if (at !== -1) waiters.splice(at, 1)
        resolve(false)
      }, Math.max(1, ceilingMs))
      waiters.push(waiter)
    })
  }
  const gptModel = {
    id: GPT_MODEL,
    slug: GPT_MODEL,
    display_name: 'GPT-5.6 Sol',
    supported_reasoning_levels: ['low', 'medium', 'high'],
    default_reasoning_level: 'medium',
    visibility: 'public',
    supported_in_api: true,
    priority: 1,
    context_window: 400_000,
    input_modalities: ['text', 'image'],
  }
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c as Buffer))
    req.on('end', () => {
      const url = (req.url ?? '').split('?')[0] ?? ''
      if (req.method === 'GET' && url.includes('/openai/') && url.endsWith('/models')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        const models = [gptModel, { ...gptModel, id: OLDER_GPT, slug: OLDER_GPT, display_name: 'GPT-5.2' }]
        res.end(JSON.stringify({ object: 'list', data: models, models }))
        return
      }
      const dialect: Dialect | null = url.endsWith('/v1/messages') ? 'anthropic' : url.endsWith('/responses') ? 'openai' : null
      if (req.method !== 'POST' || dialect === null) {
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
      const { route, tools, results } = routeOf(body, dialect)
      const n = hits.length + 1
      noteHit({ n, route, dialect, streaming: (body as { stream?: unknown })?.stream === true, model, tools, results, body })
      let blocks: Block[]
      let usage = { input: 40, output: 8 }
      switch (route) {
        case 'classifier':
          blocks = [
            {
              type: 'tool_use',
              name: 'classify_result',
              input: opts.classifierBlocks === true
                ? { thinking: 'The command writes a commit to the working directory.', shouldBlock: true, reason: BLOCK_REASON }
                : { thinking: 'The action writes one file inside the working directory.', shouldBlock: false, reason: 'agent-bash: allowed by the fixture classifier' },
            },
          ]
          break
        case 'parent-search':
          blocks = [{ type: 'tool_use', name: 'ToolSearch', input: { query: 'select:Crewmate' } }]
          usage = { input: 1100, output: 40 }
          break
        case 'parent':
          blocks = [
            { type: 'text', text: 'agent-bash: launching the shell probe' },
            { type: 'tool_use', name: 'Crewmate', input: { description: 'agent-bash-seat', prompt: SEAT_BRIEF, crewmate_type: 'mercury-crew', ...(opts.background ? { run_in_background: true } : {}) } },
          ]
          usage = { input: 1200, output: 60 }
          break
        case 'parent-ack':
          blocks = [{ type: 'text', text: parentReport(body) }]
          usage = { input: 1500, output: 30 }
          break
        case 'seat-1':
          blocks = [{ type: 'tool_use', name: 'Bash', input: { command: READ_ONLY_COMMAND, description: 'the short sha' } }]
          usage = { input: 900, output: 40 }
          break
        case 'seat-2':
          blocks = [{ type: 'tool_use', name: 'Bash', input: { command: WRITING_COMMAND, description: 'the probe commit and its sha' } }]
          usage = { input: 950, output: 40 }
          break
        case 'seat-done':
          blocks = [{ type: 'text', text: seatReport(results) }]
          usage = { input: 1000, output: 30 }
          break
        default:
          blocks = [{ type: 'text', text: 'ok' }]
          usage = { input: 20, output: 2 }
      }
      const streaming = (body as { stream?: unknown })?.stream === true
      if (dialect === 'anthropic' && !streaming) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(anthropicJsonAnswer(n, model, blocks, usage))
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.end(dialect === 'anthropic' ? anthropicAnswer(n, model, blocks, usage) : responsesAnswer(n, blocks, usage))
    })
  })
  await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve))
  const address = server.address()
  const bound = typeof address === 'object' && address !== null ? address.port : port
  return {
    base: `http://127.0.0.1:${bound}`,
    hits,
    routeSeen,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  }
}

interface World {
  home: string
  cwd: string
  sha: string
}

function seedWorld(settings: Record<string, unknown>): World {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'agent-bash-home-')))
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'agent-bash-cwd-')))
  const git = (args: string[]): string => {
    const r = spawnSync('git', ['-C', cwd, '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', ...args], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
    return r.stdout.trim()
  }
  git(['init', '-q'])
  writeFileSync(join(cwd, 'README.md'), 'the shell probe repository\n')
  git(['add', 'README.md'])
  git(['commit', '-q', '-m', 'the probe commit'])
  const sha = git(['rev-parse', '--short', 'HEAD'])
  seedFirstRun(home, [cwd])
  const cfgPath = join(home, '.mercury.json')
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8')) as Record<string, unknown>
  writeFileSync(cfgPath, JSON.stringify({ ...cfg }, null, 2) + '\n')
  writeFileSync(join(home, 'settings.json'), JSON.stringify(settings, null, 2) + '\n')
  return { home, cwd, sha }
}

function driveEnv(home: string, fixtureBase: string, openai = false): Record<string, string> {
  return {
    MERCURY_CONFIG_DIR: home,
    MERCURY_DAEMON_DIR: join(home, 'daemon'),
    MERCURY_CREDENTIAL_STORE: 'file',
    GIT_AUTHOR_NAME: 'probe',
    GIT_AUTHOR_EMAIL: 'probe@example.invalid',
    GIT_COMMITTER_NAME: 'probe',
    GIT_COMMITTER_EMAIL: 'probe@example.invalid',
    ANTHROPIC_BASE_URL: fixtureBase,
    ANTHROPIC_API_KEY: FIXTURE_API_KEY,
    ...(openai ? { OPENAI_API_KEY: 'fixture-openai-key', MERCURY_OPENAI_API_BASE: `${fixtureBase}/openai/v1` } : { OPENAI_API_KEY: '' }),
    MERCURY_TERMINAL_TITLE: '0',
    MERCURY_OPERATOR: 'sam',
    MERCURY_CRITTER_IDLE: '0',
    MERCURY_CRITTER_GAZE: '0',
    MERCURY_CRITTER_SLEEP: '0',
    MERCURY_LIVE_CLOCK: '0',
    MERCURY_LIVE_GLYPHS: '0',
    MERCURY_TURN_RECEIPT: '0',
    MERCURY_OASIS_BG: '0',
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

const DENIAL_WORDS = ['has been denied', 'is denied by the rule', 'auto-denied', 'was denied', 'declined this tool call', 'tool_use_error', 'was rejected', 'blocked this action']
const isDenial = (text: string): boolean => DENIAL_WORDS.some(word => text.includes(word))

function evidence(fixture: Fixture, world: World): void {
  console.log(`  evidence · sha ${world.sha} · hits: ${fixture.hits.map(h => `${h.n}:${h.route}/${h.dialect}${h.streaming ? '' : '/json'}/${h.model}${h.tools.length ? `[${h.tools.includes('Bash') ? 'Bash' : 'no-Bash'}${h.tools.includes('Crewmate') ? '+Agent' : ''}]` : ''}`).join(' ')}`)
  for (const hit of fixture.hits) {
    if (hit.results.length === 0) continue
    console.log(`  evidence · request ${hit.n} (${hit.route}) results: ${hit.results.map(r => JSON.stringify(r.replace(/\s+/g, ' ').slice(0, 140))).join(' · ')}`)
  }
}

function headSha(cwd: string): string {
  return spawnSync('git', ['-C', cwd, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).stdout.trim()
}
function commitCount(cwd: string): string {
  return spawnSync('git', ['-C', cwd, 'rev-list', '--count', 'HEAD'], { encoding: 'utf8' }).stdout.trim()
}

function checkWire(label: string, fixture: Fixture, world: World): void {
  const seat1 = fixture.hits.find(h => h.route === 'seat-1')
  const seat2 = fixture.hits.find(h => h.route === 'seat-2')
  const seatDone = fixture.hits.find(h => h.route === 'seat-done')
  const parentAcks = fixture.hits.filter(h => h.route === 'parent-ack')
  const parentAck = parentAcks[parentAcks.length - 1]
  check(`${label}: the seat's request offers Bash and never the Crewmate tool, listed or named among the deferred tools`, seat1 !== undefined && seat1.tools.includes('Bash') && !reachesTool(seat1.body, 'Crewmate'), seat1 ? seat1.tools.join(',') : 'no seat request')
  check(`${label}: the read-only command ran with no ask — its result is the sha`, seat2 !== undefined && firstLine(seat2.results[0]) === world.sha, seat2 ? JSON.stringify(seat2.results[0]) : 'no second seat request')
  const after = headSha(world.cwd)
  check(`${label}: the writing command ran — the probe commit landed and its sha came back, no refusal`, seatDone !== undefined && after !== world.sha && commitCount(world.cwd) === '2' && firstLine(seatDone.results[1]) === after && !isDenial(seatDone.results[1] ?? ''), seatDone ? `${JSON.stringify(seatDone.results[1])} · head ${after} · commits ${commitCount(world.cwd)}` : 'no seat-done request')
  check(`${label}: the parent's request carried the seat's report`, parentAck !== undefined && JSON.stringify(parentAck.body).includes(`agent-bash-seat-done: sha=${after}`), parentAck ? JSON.stringify(parentAck.results.map(r => r.slice(0, 120))) : 'no parent-ack')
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

async function capture(cfg: Record<string, unknown>, env: Record<string, string>): Promise<Capture> {
  const dir = mkdtempSync(join(tmpdir(), 'agent-bash-cfg-'))
  const cfgPath = join(dir, 'cfg.json')
  const outPath = join(dir, 'grid.json')
  writeFileSync(cfgPath, JSON.stringify({ ...cfg, out: outPath }))
  const stderr: string[] = []
  await new Promise<void>((resolve, reject) => {
    const child = spawn(DRIVER.kind === 'posix-pty' ? DRIVER.python : 'python3', [VSHOT, cfgPath], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    const deadline = setTimeout(() => child.kill('SIGKILL'), vshotBudgetMs(240_000))
    child.stderr?.on('data', c => stderr.push(String(c)))
    child.on('error', reject)
    child.on('close', () => {
      clearTimeout(deadline)
      resolve()
    })
  })
  if (!existsSync(outPath)) throw new Error(`vshot wrote no grid: ${stderr.join('').slice(0, 400)} | the pty capture (scripts/ui/vshot.py) timed out or crashed; read its stderr here and check that dist/mercury.mjs starts`)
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

const COLS = 160
const ROWS = 44

const bootSends = (ask: string): Array<Record<string, unknown>> => [
  { data: '\r', atTick: 999, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, requireAwait: true, minTick: 10, awaitStableTicks: 6, awaitSettleTicks: 4 },
  { data: ask, atTick: 999, awaitText: '← back', requireAwait: true, minTick: 5, awaitSettleTicks: 4, mark: 'typed' },
  { data: '\r', afterPrevTicks: 4, mark: 'sent' },
]
const cardSend = (mark: string): Record<string, unknown> => ({ data: '\r', atTick: 999, awaitText: CARD_WORDS, requireAwait: true, minTick: 2, awaitSettleTicks: 3, mark })

function dump(label: string, frame: string | undefined): void {
  console.log(`\n── ${label} ──`)
  if (frame === undefined) {
    console.log('(no frame)')
    return
  }
  for (const row of frame.split('\n')) if (row.trim()) console.log(`│ ${row.slice(0, COLS)}`)
}

function dumpFrames(label: string, cap: Capture, failedHere: boolean): void {
  if (!failedHere && !KEEP) return
  for (const [mark, frame] of Object.entries(cap.marks)) dump(`${label} · ${mark}`, frame)
  dump(`${label} · final grid`, cap.text)
}

interface PtyLeg {
  name: string
  port: number
  background: boolean
  settings: Record<string, unknown>
  argv: string[]
  sends: Array<Record<string, unknown>>
  total: number
}

function openaiLeg(name: string, model: string): PtyLeg {
  return { name, port: 0, background: false, settings: { guardrails: { mode: 'default' } }, argv: ['--model', model], sends: [cardSend('card')], total: 450 }
}

const PTY_LEGS: Record<string, PtyLeg> = {
  'default-fg': {
    name: 'default-fg',
    port: 0,
    background: false,
    settings: { guardrails: { mode: 'default' } },
    argv: [],
    sends: [cardSend('card')],
    total: 450,
  },
  'default-bg': {
    name: 'default-bg',
    port: 0,
    background: true,
    settings: { guardrails: { mode: 'default' } },
    argv: [],
    sends: [
      cardSend('card'),
      { data: '/crewmates', afterPrevTicks: 6 },
      { data: '\r', afterPrevTicks: 4 },
      { data: '\x1b', atTick: 999, awaitText: 'crew · 0 running', requireAwait: true, minTick: 2, awaitSettleTicks: 3, awaitPattern: 'Crewmates \\(1\\)', mark: 'crew-landed' },
      { data: FOLLOW_UP, atTick: 999, awaitText: 'ype a prompt', requireAwait: true, minTick: 2, awaitSettleTicks: 3 },
      { data: '\r', afterPrevTicks: 4 },
    ],
    total: 550,
  },
  'flow-fg': {
    name: 'flow-fg',
    port: 0,
    background: false,
    settings: {},
    argv: ['--mode', 'flow'],
    sends: [],
    total: 450,
  },
  'flow-bg': {
    name: 'flow-bg',
    port: 0,
    background: true,
    settings: {},
    argv: ['--mode', 'flow'],
    sends: [
      { data: '/crewmates', atTick: 999, awaitText: 'agent-bash: launched', requireAwait: true, minTick: 2, awaitSettleTicks: 3, mark: 'launched' },
      { data: '\r', afterPrevTicks: 4 },
      { data: '\x1b', atTick: 999, awaitText: 'crew · 0 running', requireAwait: true, minTick: 2, awaitSettleTicks: 3, awaitPattern: 'Crewmates \\(1\\)', mark: 'crew-landed' },
      { data: FOLLOW_UP, atTick: 999, awaitText: 'ype a prompt', requireAwait: true, minTick: 2, awaitSettleTicks: 3 },
      { data: '\r', afterPrevTicks: 4 },
    ],
    total: 550,
  },
  'openai-fg': openaiLeg('openai-fg', GPT_MODEL),
  'openai-older-fg': openaiLeg('openai-older-fg', OLDER_GPT),
}

async function runPtyLeg(leg: PtyLeg): Promise<void> {
  console.log(`\n— leg ${leg.name} —`)
  const before = failures
  const fixture = await startFixture(Number(process.env[`AB_PORT_${leg.name.replace('-', '_').toUpperCase()}`] ?? String(leg.port)), { background: leg.background, classifierBlocks: leg.name === 'flow-bg' })
  const world = seedWorld(leg.settings)
  let cap: Capture | null = null
  try {
    cap = await capture(
      {
        cols: COLS,
        rows: ROWS,
        total: leg.total,
        cwd: world.cwd,
        argv: ['node', DIST, ...leg.argv],
        sends: [...bootSends(ASK), ...leg.sends],
        readyText: ['agent-bash: reported sha='],
        stableTicks: 6,
      },
      driveEnv(world.home, fixture.base, leg.name.startsWith('openai-')),
    )
  } finally {
    await fixture.close()
  }
  evidence(fixture, world)
  check(`${leg.name}: every send became due (the frames the sends waited on all painted)`, cap.receipts === cap.sends, `${cap.receipts}/${cap.sends} · end ${cap.endReason}`)
  checkWire(leg.name, fixture, world)
  check(`${leg.name}: the parent's final text painted with the probe commit's sha`, cap.text.includes(`agent-bash: reported sha=${headSha(world.cwd)}`))
  const classifierHits = fixture.hits.filter(h => h.route === 'classifier')
  if (leg.name === 'flow-fg' || leg.name === 'flow-bg') {
    check(`${leg.name}: no request left the session for the decision (every hit is a streaming turn of the session or its seat)`, classifierHits.length === 0 && fixture.hits.every(h => h.streaming), `${classifierHits.length} verdict call(s)`)
    check(`${leg.name}: no consent card painted — a commit is none of the five, so Flow ran it`, !cap.text.includes(CARD_WORDS) && !Object.values(cap.marks).some(frame => frame.includes(CARD_WORDS)), Object.keys(cap.marks).join(','))
    check(`${leg.name}: none of a verdict's words painted`, !cap.text.includes(CARD_BLOCK_WORDS) && !cap.text.includes(BLOCK_REASON))
  } else {
    check(`${leg.name}: the classifier was never called (not a flow session)`, classifierHits.length === 0, `${classifierHits.length} classifier call(s)`)
    const card = cap.marks['card'] ?? ''
    check(`${leg.name}: the consent card painted for the agent's writing command`, card.includes(CARD_WORDS) && card.includes('git commit --allow-empty'))
  }
  if (leg.name === 'default-bg' || leg.name === 'flow-bg') {
    const landed = cap.marks['crew-landed'] ?? ''
    check(`${leg.name}: the Crew view read the background agent landed`, landed.includes('crew · 0 running') && landed.includes('Crewmates (1)'))
  }
  if (leg.name.startsWith('openai-')) {
    const search = fixture.hits.find(h => h.route === 'parent-search')
    const parent = fixture.hits.find(h => h.route === 'parent')
    const seat = fixture.hits.find(h => h.route === 'seat-1')
    const model = leg.argv[1]
    if (model === OLDER_GPT) {
      check('openai-older-fg: the parent searches for deferred Crewmate before launching', search !== undefined && search.tools.includes('ToolSearch') && !search.tools.includes('Crewmate'), search?.tools.join(',') ?? 'no search request')
    } else {
      check('openai-fg: Crewmate is available without a lookup', search === undefined && parent?.tools.includes('Crewmate') === true, search?.tools.join(',') ?? 'no parent')
    }
    check(`${leg.name}: the seat rode the Responses dialect on the session model`, seat?.dialect === 'openai' && seat.model === model, seat ? `${seat.dialect}/${seat.model}` : 'no seat')
    check(`${leg.name}: the parent rode the Responses dialect too`, parent?.dialect === 'openai' && parent.model === model)
  }
  dumpFrames(`leg ${leg.name}`, cap, failures > before)
  keepOrDrop(world, leg.name)
}

interface HeadlessRun {
  frames: Array<Record<string, unknown>>
  controlRequests: Array<Record<string, unknown>>
  stderr: string
  exit: number | null
}

const nodeBin = findOnPath('node', process.env, process.platform)

function headlessEnv(world: World, fixtureBase: string): NodeJS.ProcessEnv {
  return {
    HOME: world.home,
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    TERM: 'dumb',
    ...driveEnv(world.home, fixtureBase, false),
    MERCURY_THINKING_BINDING: 'drop_block',
  }
}

async function runHosted(world: World, fixture: Fixture, args: string[], turns: Array<{ prompt: string; id: string; awaitRoute?: string }>): Promise<HeadlessRun> {
  const asks: Array<Record<string, unknown>> = []
  const host = hostRunner({ node: nodeBin!, dist: DIST, argv: args, cwd: world.cwd, home: world.cwd, env: headlessEnv(world, fixture.base) })
  host.onAsk(params => {
    asks.push(params as unknown as Record<string, unknown>)
    return { outcome: 'allow' }
  })
  const deadline = Date.now() + 120_000
  let exit: number | null = null
  try {
    await host.initialize()
    for (const turn of turns) {
      if (turn.awaitRoute) await fixture.routeSeen(turn.awaitRoute, deadline - Date.now())
      await host.prompt(turn.prompt, { id: turn.id })
      await host.waitFor("the prompt's turn settles", () => promptOutcome(host.rows, turn.id) !== undefined, Math.max(1_000, deadline - Date.now()))
    }
  } catch {
  } finally {
    exit = await host.stop(5_000)
  }
  return { frames: host.rows, controlRequests: asks, stderr: host.stderr(), exit }
}

function runHostless(world: World, fixture: Fixture, args: string[], turns: Array<{ prompt: string }>): Promise<HeadlessRun> {
  return new Promise(resolvePromise => {
    const child = spawn(nodeBin!, [DIST, ...args], { cwd: world.cwd, env: headlessEnv(world, fixture.base) })
    const frames: Array<Record<string, unknown>> = []
    let stdout = ''
    let stderr = ''
    let consumed = 0
    let sent = 0
    let ended = false
    const finish = (exit: number | null): void => {
      if (ended) return
      ended = true
      clearTimeout(killer)
      resolvePromise({ frames, controlRequests: [], stderr, exit })
    }
    const killer = setTimeout(() => child.kill('SIGKILL'), 120_000)
    const sendNext = (): void => {
      if (sent >= turns.length) {
        child.stdin.end()
        return
      }
      const turn = turns[sent]!
      sent++
      child.stdin.write(inputLine(promptRow(turn.prompt, { id: `ab-${sent}` })))
    }
    child.stdout.on('data', d => {
      stdout += String(d)
      const lines = stdout.split('\n')
      for (; consumed < lines.length - 1; consumed++) {
        const frame = parseFrame(lines[consumed]!)
        if (frame === null) continue
        frames.push(frame)
        if (frame.type === 'outcome') sendNext()
      }
    })
    child.stderr.on('data', d => (stderr += String(d)))
    child.on('close', exit => finish(exit))
    child.on('error', () => finish(null))
    sendNext()
  })
}

const resultTexts = (run: HeadlessRun): string[] => run.frames.filter(f => f.type === 'outcome').map(f => String((f as { answer?: unknown }).answer ?? ''))

async function runHeadlessStdio(): Promise<void> {
  console.log('\n— leg headless-stdio (background agent · the stdio prompt tool) —')
  const before = failures
  const fixture = await startFixture(Number(process.env.AB_PORT_HEADLESS_STDIO ?? '0'), { background: true })
  const world = seedWorld({ guardrails: { mode: 'default' } })
  const asked = randomUUID()
  const followedUp = randomUUID()
  let run: HeadlessRun
  try {
    run = await runHosted(
      world,
      fixture,
      ['--model', 'claude-opus-5'],
      [
        { prompt: ASK, id: asked },
        { prompt: FOLLOW_UP, id: followedUp, awaitRoute: 'seat-done' },
      ],
    )
  } finally {
    await fixture.close()
  }
  evidence(fixture, world)
  const asks = run.controlRequests
  console.log(`  evidence · control requests: ${asks.map(a => `${String(a.tool_name)}${a.agent_id ? ` agent_id=${String(a.agent_id).slice(0, 18)}…` : ' (no agent_id)'} ${JSON.stringify((a.input as { command?: string })?.command ?? '')}`).join(' · ') || 'none'}`)
  checkWire('headless-stdio', fixture, world)
  check("headless-stdio: the background agent's writing command asked through the door — one permission/request, Bash, carrying the agent's id", asks.length === 1 && asks[0]?.tool_name === 'Bash' && typeof asks[0]?.agent_id === 'string' && String((asks[0]?.input as { command?: string })?.command).includes(PROBE_COMMIT), `${asks.length} request(s)`)
  check("headless-stdio: each prompt's turn ended with its own outcome, the follow-up's reported the probe commit's sha, and no turn has two outcomes or one out of turn order", promptOutcome(run.frames, asked) !== undefined && String(promptOutcome(run.frames, followedUp)?.answer).includes(`agent-bash: reported sha=${headSha(world.cwd)}`) && outcomesInTurnOrder(run.frames), JSON.stringify(resultTexts(run)))
  if (failures > before || KEEP) console.log(`  stderr tail: ${run.stderr.slice(-600)}`)
  keepOrDrop(world, 'headless-stdio')
}

async function runHeadlessPlain(): Promise<void> {
  console.log('\n— leg headless-plain (foreground agent · no prompt tool) —')
  const before = failures
  const fixture = await startFixture(Number(process.env.AB_PORT_HEADLESS_PLAIN ?? '0'), { background: false })
  const world = seedWorld({ guardrails: { mode: 'default' } })
  let run: HeadlessRun
  try {
    run = await runHostless(world, fixture, ['run', '--input', 'rows', '--format', 'rows', '--model', 'claude-opus-5'], [{ prompt: ASK }])
  } finally {
    await fixture.close()
  }
  evidence(fixture, world)
  const seat1 = fixture.hits.find(h => h.route === 'seat-1')
  const seat2 = fixture.hits.find(h => h.route === 'seat-2')
  const seatDone = fixture.hits.find(h => h.route === 'seat-done')
  check("headless-plain: the seat's request offers Bash", seat1 !== undefined && seat1.tools.includes('Bash'))
  check('headless-plain: the read-only command ran — its result is the sha', seat2 !== undefined && firstLine(seat2.results[0]) === world.sha, seat2 ? JSON.stringify(seat2.results[0]) : 'no second seat request')
  check('headless-plain: the writing command was auto-denied with the headless note (the prompt-less posture, the same as the main thread)', seatDone !== undefined && (seatDone.results[1] ?? '').includes('auto-denied'), seatDone ? JSON.stringify((seatDone.results[1] ?? '').slice(0, 200)) : 'no seat-done request')
  check('headless-plain: no ask left the process (no host)', run.controlRequests.length === 0)
  const texts = resultTexts(run)
  check('headless-plain: the turn settled with the seat\'s honest report', texts.length === 1 && texts[0]!.includes('agent-bash: reported not-a-sha'), JSON.stringify(texts))
  if (failures > before || KEEP) console.log(`  stderr tail: ${run.stderr.slice(-600)}`)
  keepOrDrop(world, 'headless-plain')
}

const LEG = process.env.AB_LEG ?? 'all'
const ORDER = ['default-fg', 'default-bg', 'flow-fg', 'flow-bg', 'openai-fg', 'openai-older-fg', 'headless-stdio', 'headless-plain']
const wanted = LEG === 'all' ? ORDER : LEG.split(',').map(s => s.trim())
for (const name of wanted) {
  if (name === 'headless-stdio') await runHeadlessStdio()
  else if (name === 'headless-plain') await runHeadlessPlain()
  else if (PTY_LEGS[name] && DRIVER.kind !== 'posix-pty') noteProofSkip('agent-bash-live', `${name}: the terminal legs need the POSIX pty capture driver (scripts/ui/vshot.py); this host has ${DRIVER.kind === 'unavailable' ? `none (${DRIVER.reason}; ${DRIVER.remedy})` : DRIVER.kind}`)
  else if (PTY_LEGS[name]) await runPtyLeg(PTY_LEGS[name]!)
  else {
    console.log(`  [FAIL] unknown leg ${name} (legs: ${ORDER.join(', ')})`)
    failures++
  }
}

console.log(failures === 0 ? '\nprove-agent-bash-live: ALL LAWS HOLD' : `\nprove-agent-bash-live: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
