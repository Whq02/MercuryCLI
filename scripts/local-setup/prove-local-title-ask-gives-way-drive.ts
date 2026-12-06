#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { paintsBootFaceReady } from '../lib/bootFace.ts'
import { posixPtyDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { recordPty } from '../lib/ptyRecorder.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const argAfter = (flag: string): string | undefined => {
  const at = process.argv.indexOf(flag)
  return at < 0 ? undefined : process.argv[at + 1]
}
const DIST = resolve(argAfter('--dist') ?? join(ROOT, 'dist', 'mercury.mjs'))
const FRAMES = argAfter('--frames')
const MODEL = 'one-slot-fixture-2b'
const WINDOW = 32_768
const HOLD_MS = 22_000
const READ_TURN = 'SLOT-ONE read notes.txt then reply with one word'
const QUICK_TURN = 'SLOT-QUICK reply with one word'
const ONE_REPLY = 'ONE-DONE'
const SECOND_TURN = 'SLOT-TWO count slowly to a thousand'
const SECOND_WORD = 'TWO-COUNTING'
const TITLE_SYSTEM = 'Write a concise title for this coding session'
const HANDOFF_ASK = 'The session is ending'
const COMPOSER = '? for shortcuts'
const COLS = 120
const ROWS = 40
const WHERE = 'the title ask is minted in src/screen/concourse-model/sessionTitleMint.ts; /exit leaves through src/commands/exit/ExitHandoff.tsx'

let failures = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail} — ${WHERE}` : ''}`)
  if (!cond) failures++
}

const driver = posixPtyDriverOrSkip('prove-local-title-ask-gives-way-drive')
const node = nodeBinPath()

type Ask = { n: number; purpose: string; opened: number; started?: number; closed?: number; how?: 'answered' | 'socket closed'; chunks: number }
type Wire = { messages?: Array<{ role?: string; content?: unknown }> }
const textOf = (content: unknown): string => (typeof content === 'string' ? content : Array.isArray(content) ? content.map(part => String((part as { text?: unknown }).text ?? '')).join('') : '')

function oneSlotServer(work: string, now: () => number) {
  const asks: Ask[] = []
  const waiting: Array<{ ask: Ask; start: () => void }> = []
  let holder: Ask | null = null
  const leave = (ask: Ask): void => {
    const queued = waiting.findIndex(entry => entry.ask === ask)
    if (queued >= 0) waiting.splice(queued, 1)
    if (holder !== ask) return
    holder = null
    const next = waiting.shift()
    if (next === undefined) return
    holder = next.ask
    next.start()
  }
  const purposeOf = (body: Wire): string => {
    const messages = body.messages ?? []
    if (textOf(messages[0]?.content).startsWith(TITLE_SYSTEM)) return 'session title'
    const lastReply = messages.map(message => message.role).lastIndexOf('assistant')
    const fresh = messages.slice(lastReply + 1).map(message => textOf(message.content)).join('\n')
    const said = messages.filter(message => message.role === 'user').map(message => textOf(message.content)).join('\n')
    if (fresh.includes(HANDOFF_ASK)) return 'handoff note'
    if (fresh.includes('SLOT-TWO')) return 'turn two'
    if (fresh.includes('SLOT-ONE')) return 'turn one'
    if (fresh.includes('SLOT-QUICK')) return 'quick turn'
    if (messages.at(-1)?.role === 'tool' && said.includes('SLOT-ONE') && !said.includes('SLOT-TWO')) return 'turn one, after its read'
    return `other: ${fresh.replace(/\s+/g, ' ').slice(0, 60)}`
  }
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk as Buffer))
    req.on('end', () => {
      const path = (req.url ?? '').split('?')[0]
      const json = (status: number, value: unknown): void => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify(value))
      }
      if (req.method === 'GET' && path === '/health') return json(200, { status: 'ok' })
      if (req.method === 'GET' && (path === '/v1/models' || path === '/models')) return json(200, { object: 'list', data: [{ id: MODEL, object: 'model', owned_by: 'llamacpp', meta: { n_ctx: WINDOW, n_ctx_train: 262144, n_params: 2_000_000_000, size: 1_280_000_000 } }] })
      if (req.method === 'GET' && path === '/props') return json(200, { default_generation_settings: { n_ctx: WINDOW }, total_slots: 1, modalities: { vision: false }, chat_template_caps: { supports_tools: true, supports_tool_calls: true } })
      if (req.method === 'GET' && path === '/slots') return json(200, [{ id: 0, n_ctx: WINDOW, is_processing: holder !== null }])
      if (req.method !== 'POST' || path !== '/v1/chat/completions') return json(404, { error: { message: 'File Not Found', type: 'not_found_error', code: 404 } })
      const ask: Ask = { n: asks.length + 1, purpose: purposeOf(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Wire), opened: now(), chunks: 0 }
      asks.push(ask)
      res.on('close', () => {
        if (ask.closed === undefined) {
          ask.closed = now()
          ask.how = 'socket closed'
        }
        leave(ask)
      })
      const base = { created: 1_794_000_000, id: `chatcmpl-slot-${ask.n}`, model: MODEL, system_fingerprint: 'b12977-fixture', object: 'chat.completion.chunk' }
      const event = (value: Record<string, unknown>): void => {
        ask.chunks++
        res.write(`data: ${JSON.stringify({ ...value, ...base })}\n\n`)
      }
      const finish = (reason: 'stop' | 'tool_calls'): void => {
        event({ choices: [{ finish_reason: reason, index: 0, delta: {} }] })
        event({ choices: [], usage: { completion_tokens: 12, prompt_tokens: 900, total_tokens: 912, prompt_tokens_details: { cached_tokens: 0 } } })
        ask.closed = now()
        ask.how = 'answered'
        res.end('data: [DONE]\n\n')
      }
      const say = (words: string, thought?: string): void => {
        if (thought !== undefined) event({ choices: [{ finish_reason: null, index: 0, delta: { reasoning_content: thought } }] })
        event({ choices: [{ finish_reason: null, index: 0, delta: { content: words } }] })
        finish('stop')
      }
      const stream = (delta: (i: number) => Record<string, unknown>, untilMs: number, then: () => void): void => {
        let i = 0
        const beat = setInterval(() => {
          if (ask.closed !== undefined || res.destroyed) return clearInterval(beat)
          if (now() >= untilMs) {
            clearInterval(beat)
            return then()
          }
          event({ choices: [{ finish_reason: null, index: 0, delta: delta(i++) }] })
        }, 100)
      }
      const serve = (): void => {
        ask.started = now()
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        event({ choices: [{ finish_reason: null, index: 0, delta: { role: 'assistant', content: null } }] })
        if (ask.purpose === 'turn one') {
          event({ choices: [{ finish_reason: null, index: 0, delta: { reasoning_content: 'The notes come first.' } }] })
          event({ choices: [{ finish_reason: null, index: 0, delta: { content: 'Reading the notes.' } }] })
          event({ choices: [{ finish_reason: null, index: 0, delta: { tool_calls: [{ index: 0, id: `call_slot_${ask.n}`, type: 'function', function: { name: 'Read', arguments: JSON.stringify({ file_path: join(work, 'notes.txt') }) } }] } }] })
          return finish('tool_calls')
        }
        if (ask.purpose === 'turn one, after its read') return stream(() => ({ reasoning_content: 'Weighing the notes. ' }), now() + HOLD_MS, () => say(ONE_REPLY))
        if (ask.purpose === 'quick turn') return say(ONE_REPLY, 'One word it is.')
        if (ask.purpose === 'turn two') return stream(i => ({ content: `${i === 0 ? '' : ' '}${SECOND_WORD}-${i}` }), Number.POSITIVE_INFINITY, () => {})
        if (ask.purpose === 'session title') return stream(() => ({ reasoning_content: 'Still weighing the words. ' }), Number.POSITIVE_INFINITY, () => {})
        return say('A short note for the next session.')
      }
      if (holder === null) {
        holder = ask
        serve()
      } else waiting.push({ ask, start: serve })
    })
  })
  return { server, asks, holder: (): Ask | null => holder }
}

const line = (ask: Ask): string => `request ${ask.n} (${ask.purpose}, opened ${ask.opened} ms)`

async function session(name: string, plan: (s: {
  send: (bytes: string) => number
  shows: (test: (text: string) => boolean, ms: number) => Promise<boolean>
  keep: (label: string) => void
  asks: Ask[]
  holder: () => Ask | null
  now: () => number
  exited: () => number | undefined
}) => Promise<void>): Promise<void> {
  const t0 = performance.now()
  const now = (): number => Math.round(performance.now() - t0)
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'local-title-ask-')))
  const home = join(root, 'home')
  const work = join(root, 'work')
  const daemon = join(root, 'daemon')
  for (const dir of [home, work, daemon]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(work, 'notes.txt'), 'the notes of the one-slot fixture\n')
  seedFirstRun(home, [work])
  const fixture = oneSlotServer(work, now)
  await new Promise<void>(done => fixture.server.listen(0, '127.0.0.1', done))
  const serverRoot = `http://127.0.0.1:${(fixture.server.address() as { port: number }).port}`
  console.log(`\n── ${name} ──`)
  const pty = recordPty({
    argv: [node, DIST, '--model', `local/${MODEL}`],
    cwd: work,
    env: {
      HOME: root,
      TMPDIR: tmpdir(),
      PATH: `/usr/bin:/bin:${dirname(node)}`,
      TERM: 'xterm-256color',
      MERCURY_CONFIG_DIR: home,
      MERCURY_DAEMON_DIR: daemon,
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_LOCAL_PROBE_TARGETS: `llamacpp=${serverRoot}`,
      MERCURY_TERMINAL_TITLE: '0',
      MERCURY_OPERATOR: 'sam',
    },
    cols: COLS,
    rows: ROWS,
    path: join(root, 'pty.bin'),
  })
  let exitedAt: number | undefined
  void pty.exited.then(() => {
    exitedAt = now()
  })
  let drawn = -1
  let last = ''
  const frame = (): string => {
    const chunks = pty.records.filter(row => row.direction === 'output').map(row => row.bytes)
    if (chunks.length === drawn) return last
    drawn = chunks.length
    const tee = join(root, 'frame.tee')
    writeFileSync(tee, Buffer.concat(chunks.map((bytes, index) => {
      const head = Buffer.alloc(8)
      head.writeUInt32BE(index)
      head.writeUInt32BE(bytes.length, 4)
      return Buffer.concat([head, bytes])
    })))
    const read = spawnSync(driver.python, [join(ROOT, 'scripts', 'ui', 'replay-tee-grid.py'), tee, String(COLS), String(ROWS), join(root, 'frame.json')], { encoding: 'utf8' })
    if (read.status !== 0) throw new Error(`scripts/ui/replay-tee-grid.py could not replay the terminal bytes (exit ${read.status}): ${read.stderr.trim()}`)
    last = read.stdout
    return last
  }
  const shows = (test: (text: string) => boolean, ms: number): Promise<boolean> => untilAsync(() => test(frame()), vshotBudgetMs(ms), 100)
  const keep = (label: string): void => {
    if (FRAMES === undefined) return
    mkdirSync(FRAMES, { recursive: true })
    writeFileSync(join(FRAMES, `${name.split(':')[0]}-${label}.txt`), `${now()} ms\n${frame()}`)
  }
  const before = failures
  try {
    const booted = await shows(paintsBootFaceReady, 60_000)
    if (booted) pty.send('\r')
    const composing = booted && (await shows(text => text.includes(COMPOSER), 60_000))
    check(`${name}: the session opens on local/${MODEL}`, composing, booted ? 'the composer never came up' : 'the boot face never painted')
    if (composing) await plan({ send: bytes => pty.send(bytes), shows, keep, asks: fixture.asks, holder: fixture.holder, now, exited: () => exitedAt })
  } catch (error) {
    check(`${name}: the drive ran to its end`, false, String(error))
  } finally {
    if (failures > before) console.log(`\n  the last frame (${COLS}x${ROWS}):\n${frame().split('\n').map(row => `  | ${row}`).join('\n')}`)
    console.log('\n  the requests the one-slot server saw:')
    for (const ask of fixture.asks) console.log(`  | ${ask.n} · ${ask.purpose} · opened ${ask.opened} ms · slot ${ask.started === undefined ? 'never' : `${ask.started} ms`} · ${ask.how === undefined ? 'still open' : `${ask.how} ${ask.closed} ms`} · ${ask.chunks} chunks`)
    if (exitedAt === undefined) await pty.close().catch(() => undefined)
    fixture.server.closeAllConnections?.()
    fixture.server.close()
    removeScratch(root)
  }
}

async function typed(s: Parameters<Parameters<typeof session>[1]>[0], words: string): Promise<number> {
  s.send(words)
  await s.shows(text => text.includes(words), 10_000)
  s.send('\r')
  return s.now()
}

async function leaves(s: Parameters<Parameters<typeof session>[1]>[0], name: string): Promise<void> {
  s.send('/exit')
  await s.shows(text => text.includes('/exit'), 10_000)
  const at = s.now()
  s.send('\r')
  const exited = await untilAsync(() => s.exited() !== undefined, vshotBudgetMs(30_000), 100)
  s.keep('exit')
  const title = s.asks.find(ask => ask.purpose === 'session title')
  const note = s.asks.find(ask => ask.purpose === 'handoff note')
  check(
    `${name}: /exit returns within 30 s, its handoff note served by the server`,
    exited && note?.how === 'answered',
    exited ? `the session ended without the note being served (${note === undefined ? 'never asked' : line(note)})` : `the session is still up ${s.now() - at} ms after /exit; the server's slot is held by ${s.holder() === null ? 'nothing' : line(s.holder()!)}${note !== undefined && note.started === undefined ? `, and the handoff note (${line(note)}) waits behind it` : ''}`,
  )
  if (title !== undefined) check(`${name}: the title ask holds no socket open past /exit`, title.closed !== undefined && title.closed <= (s.exited() ?? s.now()), `${line(title)} is still open`)
}

console.log('============================================================')
console.log(' a local model served with one slot: the title ask gives the server back to the session')
console.log('============================================================')
console.log(`  build under proof: ${DIST}`)

await session('A: a turn, Esc and /exit', async s => {
  const oneSentAt = await typed(s, READ_TURN)
  const answered = await s.shows(text => text.includes(ONE_REPLY) && text.includes(COMPOSER), HOLD_MS + 60_000)
  s.keep('turn-one')
  const oneEnd = s.asks.filter(ask => ask.purpose.startsWith('turn one')).reduce((end, ask) => Math.max(end, ask.closed ?? s.now()), 0)
  check(`turn one reads notes.txt and is answered (${ONE_REPLY}) after holding the server ${HOLD_MS / 1000} s`, answered && s.asks.some(ask => ask.purpose === 'turn one, after its read' && ask.how === 'answered'))
  const midTurn = s.asks.filter(ask => ask.purpose === 'session title' && ask.opened > oneSentAt && ask.opened < oneEnd)
  check(
    'no title ask reaches the server while turn one is in flight (its hold spans the title mint\'s 20 s beat)',
    midTurn.length === 0,
    midTurn.map(ask => `${line(ask)}, ${ask.opened - oneSentAt} ms after turn one's Enter: it waited for the slot and took it ${ask.started === undefined ? 'never' : `at ${ask.started} ms`}`).join('; '),
  )
  const titled = await untilAsync(() => s.holder()?.purpose === 'session title', vshotBudgetMs(30_000), 100)
  check('once turn one ends, the title ask reaches the server and holds its one slot, as a 2B thinking on did', titled, `the slot is held by ${s.holder() === null ? 'nothing' : line(s.holder()!)}`)
  s.keep('title-holds-the-slot')
  const twoSentAt = await typed(s, SECOND_TURN)
  const title = s.asks.find(ask => ask.purpose === 'session title')
  const streaming = await untilAsync(() => s.asks.some(ask => ask.purpose === 'turn two' && ask.started !== undefined && ask.chunks > 5), vshotBudgetMs(15_000), 100)
  const onScreen = streaming && (await s.shows(text => text.includes(`${SECOND_WORD}-`), 10_000))
  s.keep('turn-two-mid-stream')
  const two = s.asks.find(ask => ask.purpose === 'turn two')
  if (title !== undefined) check('turn two\'s Enter closes the title ask within a second', title.closed !== undefined && title.closed - twoSentAt <= 1_000, title.closed === undefined ? `${line(title)} is still open ${s.now() - twoSentAt} ms after the Enter, ${title.chunks} chunks streamed` : `it closed ${title.closed - twoSentAt} ms after the Enter`)
  check(
    'turn two takes the server\'s one slot and streams (mid-stream on the screen)',
    streaming && onScreen,
    two === undefined ? 'turn two never reached the server' : two.started === undefined ? `turn two waits for the slot from ${two.opened - twoSentAt} ms after its Enter, held by ${s.holder() === null ? 'nothing' : line(s.holder()!)}` : `turn two streamed ${two.chunks} chunks; the screen did not show them`,
  )
  const open = s.asks.filter(ask => ask.closed === undefined)
  s.send('\x1b')
  const esc = s.now()
  await untilAsync(() => open.every(ask => ask.closed !== undefined), 1_000, 20)
  await new Promise(done => setTimeout(done, 1_500))
  s.keep('after-esc')
  const late = open.filter(ask => ask.closed === undefined || ask.closed - esc > 1_000)
  check(
    `Esc mid-stream closes every request the session holds open to the server within a second (${open.map(ask => `request ${ask.n}`).join(', ') || 'none'} open at the Esc), so the server stops generating and its one slot is free`,
    open.length > 0 && late.length === 0,
    open.length === 0 ? 'nothing was open at the Esc: turn two was not mid-stream' : late.map(ask => `${line(ask)} ${ask.closed === undefined ? `still open ${s.now() - esc} ms after the Esc, ${ask.chunks} chunks streamed` : `closed ${ask.closed - esc} ms after the Esc`}`).join('; '),
  )
  await leaves(s, 'A')
})

await session('B: /exit while the title ask holds the server', async s => {
  await typed(s, QUICK_TURN)
  const answered = await s.shows(text => text.includes(ONE_REPLY) && text.includes(COMPOSER), 60_000)
  check(`the quick turn is answered (${ONE_REPLY})`, answered)
  const titled = await untilAsync(() => s.holder()?.purpose === 'session title', vshotBudgetMs(30_000), 100)
  check('the title ask reaches the server and holds its one slot', titled, `the slot is held by ${s.holder() === null ? 'nothing' : line(s.holder()!)}`)
  s.keep('title-holds-the-slot')
  await leaves(s, 'B')
})

if (failures > 0) {
  console.error(`\nprove-local-title-ask-gives-way-drive: ${failures} FAILURE(S)`)
  process.exit(1)
}
console.log('\nprove-local-title-ask-gives-way-drive: all green')
process.exit(0)
