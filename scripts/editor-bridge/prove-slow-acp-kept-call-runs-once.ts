#!/usr/bin/env bun
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { Writable } from 'node:stream'
import { client, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { spawnCuttable } from '../lib/cutRun.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { HANDOFF_ASK_MARK } from '../lib/fixtureApi.ts'
import { endProcessGroup, spawnInOwnGroup } from '../lib/processGroup.ts'
import { searchPath } from '../lib/platformPath.ts'
import { webReadable } from '../lib/webReadable.ts'

const distArg = process.argv.indexOf('--dist')
const DIST = resolve(distArg < 0 ? join(import.meta.dir, '../../dist/mercury.mjs') : process.argv[distArg + 1]!)
const nodeBin = Bun.which('node')
if (!existsSync(DIST) || nodeBin === null) {
  console.error(`✗ ${DIST} or node is missing — run \`bun run build.ts\` first`)
  process.exit(1)
}

const scratch = mkdtempSync(join(tmpdir(), 'kept-call-'))
let failures = 0
let checks = 0
const keptCallHint = 'a reply cut after its words or finished calls is kept, never withdrawn, and each call it finished runs once and is answered once; for the rows checks (sections A, B and E) look at how tool_result and retracted rows are projected in src/engine/rows/project.ts and at the cut after finished calls in src/models/roads/anthropic/streamCore.ts, for the editor checks (section C) at the ACP tool_call updates the editor receives, for the interrupted turn (section D) at the turn.end facts. '
function check(label: string, cond: boolean, detail = ''): void {
  checks++
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond ? ` — ${keptCallHint}${detail.slice(0, 900)}` : ''}`)
}
function section(title: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + title)
}
const j = (value: unknown): string => JSON.stringify(value) ?? ''

const servers: ChildProcess[] = []
const guard = setTimeout(() => {
  console.log('\n❌ TIMEOUT — the kept-call proof exceeded 300s')
  for (const server of servers) endProcessGroup(server)
  process.exit(1)
}, 300_000)
guard.unref?.()

const MODEL = 'claude-opus-4-8'
const sse = (event: string, data: unknown): string => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
const messageStart = (id: string, inputTokens = 25): string =>
  sse('message_start', { type: 'message_start', message: { id, type: 'message', role: 'assistant', model: MODEL, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: inputTokens, output_tokens: 1 } } })
const blockStart = (index: number, block: Record<string, unknown>): string => sse('content_block_start', { type: 'content_block_start', index, content_block: block })
const blockDelta = (index: number, delta: Record<string, unknown>): string => sse('content_block_delta', { type: 'content_block_delta', index, delta })
const blockStop = (index: number): string => sse('content_block_stop', { type: 'content_block_stop', index })
const textWhole = (index: number, text: string): string => blockStart(index, { type: 'text', text: '' }) + blockDelta(index, { type: 'text_delta', text }) + blockStop(index)
const toolWhole = (index: number, id: string, name: string, input: Record<string, unknown>): string =>
  blockStart(index, { type: 'tool_use', id, name, input: {} }) + blockDelta(index, { type: 'input_json_delta', partial_json: JSON.stringify(input) }) + blockStop(index)
const messageEnd = (stop: string, outputTokens = 12): string =>
  sse('message_delta', { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: outputTokens } }) + sse('message_stop', { type: 'message_stop' })

type Ask = { n: number; stream: boolean; last: string; tokens: number; res: ServerResponse }
type Provider = { url: string; asks: Ask[]; close: () => Promise<void> }
function say(ask: Ask, text: string): void {
  const outputTokens = Math.ceil(text.length / 4)
  if (!ask.stream) {
    ask.res.writeHead(200, { 'content-type': 'application/json' })
    ask.res.end(JSON.stringify({ id: `msg_said_${ask.n}`, type: 'message', role: 'assistant', model: MODEL, content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: ask.tokens, output_tokens: outputTokens } }))
    return
  }
  ask.res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
  ask.res.end(messageStart(`msg_said_${ask.n}`, ask.tokens) + textWhole(0, text) + messageEnd('end_turn', outputTokens))
}
function cut(ask: Ask, id: string, blocks: string, open: number): void {
  ask.res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
  ask.res.write(messageStart(id) + blocks + blockStart(open, { type: 'text', text: '' }))
  setTimeout(() => ask.res.destroy(), 300)
}
async function startProvider(reply: (ask: Ask) => void): Promise<Provider> {
  const provider: Provider = { url: '', asks: [], close: async () => {} }
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk as Buffer))
    req.on('end', () => {
      const url = req.url ?? ''
      const raw = Buffer.concat(chunks).toString('utf8')
      const tokens = Math.ceil(raw.length / 4)
      if (url.includes('/v1/messages/count_tokens')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ input_tokens: tokens }))
        return
      }
      if (!url.includes('/v1/messages')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{}')
        return
      }
      let body: { stream?: unknown; messages?: unknown[] } = {}
      try {
        body = JSON.parse(raw) as typeof body
      } catch {
        body = {}
      }
      const last = j(body.messages?.at(-1) ?? null)
      const asked: Ask = { n: provider.asks.length + 1, stream: body.stream === true, last, tokens, res }
      if (last.includes(HANDOFF_ASK_MARK)) {
        say({ ...asked, n: 0 }, 'The note for the next session.')
        return
      }
      provider.asks.push(asked)
      reply(asked)
    })
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', () => done()))
  provider.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  provider.close = () =>
    new Promise<void>(done => {
      server.closeAllConnections?.()
      server.close(() => done())
    })
  return provider
}

type Arena = { home: string; cwd: string; env: Record<string, string> }
function makeArena(name: string, apiUrl: string): Arena {
  const root = join(scratch, name)
  const home = join(root, 'home')
  const cwd = join(root, 'cwd')
  for (const dir of [home, cwd, join(root, 'tmp'), join(root, 'daemon')]) mkdirSync(dir, { recursive: true })
  seedFirstRun(home, [cwd])
  return {
    home,
    cwd,
    env: {
      HOME: home,
      PATH: searchPath('/usr/bin', '/bin', dirname(nodeBin!)),
      TERM: 'dumb',
      TMPDIR: join(root, 'tmp'),
      MERCURY_CONFIG_DIR: home,
      MERCURY_TMPDIR: join(root, 'tmp'),
      MERCURY_CREDENTIAL_STORE: 'file',
      ANTHROPIC_BASE_URL: apiUrl,
      ANTHROPIC_API_KEY: 'fixture-key-000',
      MERCURY_DAEMON_DIR: join(root, 'daemon'),
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_VERIFY_EVIDENCE: '0',
      MERCURY_CACHE_CLOCK: '0',
    },
  }
}
type Row = Record<string, unknown> & { type?: string; call_id?: string; message_id?: string; status?: string; output?: unknown; answer?: string; text?: string }
const rowsOf = (stdout: string): Row[] =>
  stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as Row)
function run(arena: Arena, args: string[]): Promise<{ exit: number | null; rows: Row[]; stderr: string }> {
  return new Promise(done => {
    const child = spawn(nodeBin!, [DIST, 'run', ...args, '--model', MODEL, '--format', 'rows'], { cwd: arena.cwd, env: arena.env })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => (stdout += String(chunk)))
    child.stderr.on('data', chunk => (stderr += String(chunk)))
    const killer = setTimeout(() => child.kill('SIGKILL'), 90_000)
    child.on('close', exit => {
      clearTimeout(killer)
      done({ exit, rows: rowsOf(stdout), stderr })
    })
  })
}
const recordOf = (arena: Arena): string => {
  const stack = [join(arena.home, 'projects')]
  let text = ''
  while (stack.length > 0) {
    const dir = stack.pop()!
    if (!existsSync(dir)) continue
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) stack.push(path)
      else if (entry.name.endsWith('.jsonl')) text += readFileSync(path, 'utf8')
    }
  }
  return text
}
const shape = (rows: Row[]): string[] =>
  rows.flatMap(row => {
    if (row.type === 'text') return [`text ${String(row.message_id)}`]
    if (row.type === 'tool_call') return [`call ${String(row.call_id)}`]
    if (row.type === 'tool_result') return [`result ${String(row.call_id)} ${String(row.status)} ${j(row.output ?? '')}`]
    if (row.type === 'retracted') return [`retracted ${String(row.message_id)}`]
    if (row.type === 'outcome') return [`outcome ${String(row.status)}`]
    return []
  })
const resultsFor = (rows: Row[], callId: string): Row[] => rows.filter(row => row.type === 'tool_result' && row.call_id === callId)

console.log('============================================================')
console.log(' a reply cut after finished calls is kept: each call runs once and is answered once')
console.log('============================================================')

try {
  const KEPT_TEXT = 'KEPT-TEXT before the first cut.'
  const CONTINUE_NOTE = 'The provider stream dropped mid-response'
  const AFTER = 'ANSWER AFTER THE CALLS.'
  const WRITTEN = 'WRITTEN-BY-THE-KEPT-CONTINUATION\n'
  const cutTwice = (prompt: string, second: () => string, open: number, after: (asked: Ask) => void) => {
    let cuts = 0
    return (asked: Ask): void => {
      if (asked.last.includes('toolu_cut')) return after(asked)
      if (!asked.last.includes(prompt) && !asked.last.includes(CONTINUE_NOTE)) return say(asked, `AUX-${asked.n}.`)
      if (asked.stream && cuts < 2) {
        cuts++
        return cuts === 1 ? cut(asked, 'msg_kept', textWhole(0, KEPT_TEXT), 1) : cut(asked, 'msg_cut', second(), open)
      }
      say(asked, 'AN ASK THE KEPT REPLIES NEVER NEEDED.')
    }
  }
  const cutScript = (seen: string, written: string) =>
    cutTwice('CUT-PROMPT', () => textWhole(0, 'CUT-REPLY-TEXT before the calls.') + toolWhole(1, 'toolu_cut_read', 'Read', { file_path: seen }) + toolWhole(2, 'toolu_cut_write', 'Write', { file_path: written, content: WRITTEN }), 3, asked => say(asked, AFTER))

  section('A — mercury run --format rows, whole rows: a reply cut after its words is kept and continued; the continuation, cut after settled text, a read and a write, is kept too, its two calls run once each, and the turn goes on')
  {
    let script: (asked: Ask) => void = () => {}
    const api = await startProvider(asked => script(asked))
    const arena = makeArena('whole', api.url)
    const seen = join(arena.cwd, 'seen.txt')
    const written = join(arena.cwd, 'written.txt')
    writeFileSync(seen, 'SEEN-FILE-CONTENT\n')
    script = cutScript(seen, written)
    try {
      const ran = await run(arena, ['CUT-PROMPT whole rows.', '--allowed-tools', 'Write'])
      const outcome = ran.rows.find(row => row.type === 'outcome')
      const calls = ran.rows.filter(row => row.type === 'tool_call').map(row => String(row.call_id))
      check('A: the turn kept the cut continuation and reached the answer that follows its calls', ran.exit === 0 && outcome?.status === 'completed' && outcome?.answer === AFTER, `exit ${ran.exit}; ${j(shape(ran.rows))}; ${ran.stderr.slice(-300)}`)
      check('A: the host was sent the cut continuation\'s words and its two calls', j(calls) === j(['toolu_cut_read', 'toolu_cut_write']) && ran.rows.some(row => row.type === 'text' && row.message_id === 'msg_cut'), j(shape(ran.rows)))
      const read = resultsFor(ran.rows, 'toolu_cut_read')
      check('A: toolu_cut_read is answered once with the file it read', read.length === 1 && read[0]!.status === 'ok' && j(read[0]!.output).includes('SEEN-FILE-CONTENT'), j(read.map(row => ({ status: row.status, output: row.output }))))
      const write = resultsFor(ran.rows, 'toolu_cut_write')
      check('A: toolu_cut_write is answered once, ok, and the file holds what it wrote', write.length === 1 && write[0]!.status === 'ok' && existsSync(written) && readFileSync(written, 'utf8') === WRITTEN, j(write.map(row => ({ status: row.status, output: row.output }))))
      check('A: every call row of the run has exactly one result row', calls.length > 0 && calls.every(callId => resultsFor(ran.rows, callId).length === 1), j(shape(ran.rows)))
      const order = shape(ran.rows)
      check('A: the answers stand before the reply that follows them', order.findIndex(line => line.startsWith('result toolu_cut_write')) !== -1 && order.findIndex(line => line.startsWith('result toolu_cut_write')) < order.findLastIndex(line => line.startsWith('text ')), j(order))
      check('A: no row withdraws either cut reply', !ran.rows.some(row => row.type === 'retracted'), j(order))
      const onDisk = recordOf(arena)
      const recorded = (callId: string): number => new Set(onDisk.split('\n').filter(line => line.includes(`"kind":"tool-result","callId":"${callId}"`)).map(line => (JSON.parse(line) as { recordId?: string }).recordId)).size
      check('A: the record holds the kept continuation and one result for each of its calls', onDisk.includes('CUT-REPLY-TEXT') && recorded('toolu_cut_read') === 1 && recorded('toolu_cut_write') === 1, `${onDisk.length} bytes; read ${recorded('toolu_cut_read')}, write ${recorded('toolu_cut_write')}`)
    } finally {
      await api.close()
    }
  }

  section('B — the same replies with --partial: the stream withdraws neither, and each call has its one result row')
  {
    let script: (asked: Ask) => void = () => {}
    const api = await startProvider(asked => script(asked))
    const arena = makeArena('partial', api.url)
    const seen = join(arena.cwd, 'seen.txt')
    writeFileSync(seen, 'SEEN-FILE-CONTENT\n')
    script = cutScript(seen, join(arena.cwd, 'written.txt'))
    try {
      const ran = await run(arena, ['CUT-PROMPT partial rows.', '--partial', '--allowed-tools', 'Write'])
      const outcome = ran.rows.find(row => row.type === 'outcome')
      check('B: the turn reached the answer that follows the calls', ran.exit === 0 && outcome?.status === 'completed' && outcome?.answer === AFTER, `exit ${ran.exit}; ${ran.stderr.slice(-300)}`)
      check('B: the stream carries both cut replies and withdraws neither', ran.rows.some(row => row.type === 'text' && row.message_id === 'msg_kept') && ran.rows.some(row => row.type === 'text' && row.message_id === 'msg_cut') && !ran.rows.some(row => row.type === 'retracted'), j(shape(ran.rows)))
      check('B: …and one result row, ok, for each call of the cut continuation', ['toolu_cut_read', 'toolu_cut_write'].every(callId => resultsFor(ran.rows, callId).length === 1 && resultsFor(ran.rows, callId)[0]!.status === 'ok'), j(shape(ran.rows)))
    } finally {
      await api.close()
    }
  }

  section('C — an editor over ACP watches a kept reply and its kept continuation, whose call runs, then a second whole turn')
  {
    const firstTurn = cutTwice('CUT-PROMPT-ONE', () => textWhole(0, 'CUT-REPLY-TEXT before the call.') + toolWhole(1, 'toolu_cut', 'Write', { file_path: join(arena.cwd, 'written.txt'), content: WRITTEN }), 2, asked => say(asked, AFTER))
    const api = await startProvider(asked => (asked.last.includes('CUT-PROMPT-TWO') ? say(asked, 'SECOND TURN REPLY.') : firstTurn(asked)))
    const arena = makeArena('editor', api.url)
    const server = spawnInOwnGroup(nodeBin!, [DIST, 'acp'], { cwd: arena.cwd, stdio: ['pipe', 'pipe', 'pipe'], env: arena.env })
    servers.push(server)
    server.stderr!.on('data', () => {})
    type Update = Record<string, unknown> & { sessionUpdate?: string; toolCallId?: string; status?: string; content?: { text?: string } }
    const updates: Update[] = []
    const connection = client({ name: 'kept-call-proof' })
      .onNotification('session/update', ctx => {
        updates.push(ctx.params.update as unknown as Update)
      })
      .onRequest('session/request_permission', () => ({ outcome: { outcome: 'selected' as const, optionId: 'allow' } }))
      .connect(ndJsonStream(Writable.toWeb(server.stdin!) as WritableStream<Uint8Array>, webReadable(server.stdout!)))
    const request = (method: string, params: unknown): Promise<Record<string, unknown>> => {
      let alarm: ReturnType<typeof setTimeout> | undefined
      return Promise.race([
        (connection.agent.request as (method: string, params: unknown) => Promise<unknown>)(method, params) as Promise<Record<string, unknown>>,
        new Promise<never>((_, refuse) => {
          alarm = setTimeout(() => refuse(new Error(`${method} did not settle`)), 90_000)
        }),
      ]).finally(() => clearTimeout(alarm))
    }
    try {
      await request('initialize', { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
      const sessionId = String((await request('session/new', { cwd: arena.cwd, mcpServers: [] })).sessionId)
      const first = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'CUT-PROMPT-ONE.' }] })
      const second = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'CUT-PROMPT-TWO.' }] })
      await new Promise(done => setTimeout(done, 400))
      const said = updates.filter(update => update.sessionUpdate === 'agent_message_chunk').map(update => String(update.content?.text ?? ''))
      const held = new Map<string, string>()
      for (const update of updates) {
        if (update.toolCallId === undefined || update.status === undefined) continue
        if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') held.set(update.toolCallId, String(update.status))
      }
      check('C: both turns ended, and the editor was shown the kept words, the cut words, the reply that follows the call and the second reply', first.stopReason === 'end_turn' && second.stopReason === 'end_turn' && said.join('|').includes(KEPT_TEXT) && said.join('|').includes('CUT-REPLY-TEXT') && said.join('|').includes(AFTER) && said.join('|').includes('SECOND TURN REPLY.'), j({ first: first.stopReason, second: second.stopReason, said }))
      check('C: the editor was shown the cut reply\'s call', updates.some(update => update.sessionUpdate === 'tool_call' && update.toolCallId === 'toolu_cut'), j(updates.filter(update => update.toolCallId !== undefined).map(update => [update.sessionUpdate, update.toolCallId, update.status])))
      check('C: …and that it ran: with the session idle the editor holds no call in progress, and the file holds what the call wrote', j([...held]) === j([['toolu_cut', 'completed']]) && existsSync(join(arena.cwd, 'written.txt')) && readFileSync(join(arena.cwd, 'written.txt'), 'utf8') === WRITTEN, j([...held]))
    } finally {
      connection.close()
      server.kill('SIGTERM')
      const until = Date.now() + 30_000
      while (server.exitCode === null && server.signalCode === null && Date.now() < until) await new Promise(done => setTimeout(done, 25))
      endProcessGroup(server)
      await api.close()
    }
  }

  section('D — a turn interrupted after a kept reply\'s call ran, with the next request out: its end names no tool as cut')
  {
    let retryOut: () => void = () => {}
    const retried = new Promise<void>(done => {
      retryOut = done
    })
    let heldRetry: ServerResponse | null = null
    const api = await startProvider(
      cutTwice('CUT-PROMPT', () => textWhole(0, 'CUT-REPLY-TEXT before the call.') + toolWhole(1, 'toolu_cut', 'Write', { file_path: join(arena.cwd, 'written.txt'), content: WRITTEN }), 2, asked => {
        heldRetry = asked.res
        retryOut()
      }),
    )
    const arena = makeArena('interrupted', api.url)
    const ends = join(scratch, 'interrupted', 'turn-ends.jsonl')
    writeFileSync(join(arena.home, 'settings.json'), JSON.stringify({ events: { hooks: { 'turn.end': [{ name: 'end facts', run: `cat >> '${ends}'` }] } } }))
    try {
      const run = spawnCuttable(nodeBin!, [DIST, 'run', 'CUT-PROMPT then interrupted.', '--model', MODEL, '--format', 'rows', '--allowed-tools', 'Write'], { cwd: arena.cwd, env: arena.env })
      const killer = setTimeout(() => run.cut('SIGKILL'), 90_000)
      await Promise.race([retried, run.done])
      await new Promise(done => setTimeout(done, 300))
      run.cut('SIGINT')
      const { code: exit, stdout } = await run.done
      clearTimeout(killer)
      ;(heldRetry as ServerResponse | null)?.destroy()
      const rows = rowsOf(stdout)
      const outcome = rows.find(row => row.type === 'outcome')
      const ended = existsSync(ends) ? readFileSync(ends, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as { status?: string; cut?: { reason?: string; tools?: string[] } }) : []
      check('D: the turn kept the cut reply, ran its call, asked again, and was interrupted with that request out', exit === 130 && outcome?.status === 'interrupted' && rows.some(row => row.type === 'tool_call' && row.call_id === 'toolu_cut') && resultsFor(rows, 'toolu_cut').length === 1 && resultsFor(rows, 'toolu_cut')[0]!.status === 'ok', `exit ${exit}; ${j(shape(rows))}`)
      check('D: its end fired once, interrupted, and names no tool as cut: the kept call had finished', ended.length === 1 && ended[0]!.status === 'interrupted' && j(ended[0]!.cut?.tools) === j([]), j(ended))
    } finally {
      await api.close()
    }
  }

  section('E — mercury run --partial: a reply cut after settled text, a read and a write is kept, its two calls run once each, and the turn continues')
  {
    let cutOnce = false
    const api = await startProvider(asked => {
      if (asked.last.includes('toolu_kept_')) return say(asked, 'CONTINUED AFTER THE CUT.')
      if (!asked.last.includes('CUT-PROMPT')) return say(asked, `AUX-${asked.n}.`)
      if (asked.stream && !cutOnce) {
        cutOnce = true
        return cut(asked, 'msg_kept', textWhole(0, KEPT_TEXT) + toolWhole(1, 'toolu_kept_read', 'Read', { file_path: seen }) + toolWhole(2, 'toolu_kept_write', 'Write', { file_path: written, content: 'WRITTEN-BY-THE-KEPT-REPLY\n' }), 3)
      }
      say(asked, 'A SECOND ASK THE KEPT REPLY NEVER NEEDED.')
    })
    const arena = makeArena('kept', api.url)
    const seen = join(arena.cwd, 'seen.txt')
    const written = join(arena.cwd, 'written.txt')
    writeFileSync(seen, 'SEEN-FILE-CONTENT\n')
    try {
      const ran = await run(arena, ['CUT-PROMPT kept calls.', '--partial', '--allowed-tools', 'Write'])
      const outcome = ran.rows.find(row => row.type === 'outcome')
      check('E: the turn kept the cut reply and reached the answer that continues it', ran.exit === 0 && outcome?.status === 'completed' && outcome?.answer === 'CONTINUED AFTER THE CUT.', `exit ${ran.exit}; ${j(shape(ran.rows))}; ${ran.stderr.slice(-300)}`)
      check('E: the stream never withdraws the kept reply', ran.rows.some(row => row.type === 'text' && row.message_id === 'msg_kept') && !ran.rows.some(row => row.type === 'retracted'), j(shape(ran.rows)))
      const read = resultsFor(ran.rows, 'toolu_kept_read')
      check('E: the kept Read is answered once with the file it read', read.length === 1 && read[0]!.status === 'ok' && j(read[0]!.output).includes('SEEN-FILE-CONTENT'), j(read.map(row => ({ status: row.status, output: row.output }))))
      const write = resultsFor(ran.rows, 'toolu_kept_write')
      check('E: the kept Write is answered once, ok, and the file holds what it wrote', write.length === 1 && write[0]!.status === 'ok' && existsSync(written) && readFileSync(written, 'utf8') === 'WRITTEN-BY-THE-KEPT-REPLY\n', j(write.map(row => ({ status: row.status, output: row.output }))))
    } finally {
      await api.close()
    }
  }
} finally {
  for (const server of servers) endProcessGroup(server)
  rmSync(scratch, { recursive: true, force: true })
}

console.log('\n============================================================')
console.log(failures === 0 ? ` ✅ KEPT CALLS RUN ONCE AND ARE ANSWERED ONCE (${checks} checks)` : ` ❌ ${failures} of ${checks} KEPT-CALL CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
