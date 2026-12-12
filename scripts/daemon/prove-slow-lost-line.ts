#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { chatNameOf } from '../../src/daemon/phone-door/seam.ts'
import type { Chat, Directory } from '../../src/daemon/phone-door/wire/directory.ts'
import { type MachineFrame, machineFrame } from '../../src/daemon/phone-door/wire/frames.ts'
import { PAIRING_PATH } from '../../src/daemon/phone-door/wire/pairing.ts'
import { readJson } from '../../src/daemon/phone-door/wire/shape.ts'
import { queueLogRows } from '../../src/engine/tasks/local-agent/launchReceipts.ts'
import { ask, startGateDaemon, stopGateDaemon, type GateDaemon } from '../lib/controlGateDaemon.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const HINT =
  'a line that waits lives in its runner’s queue (src/engine/command-queue/commandQueue.ts); a runner that takes a session back either carries the lines its log shows waiting or says they are lost (src/daemon/runner/resumeHydration.ts, restartCarry.ts, and undeliveredLines in src/engine/tasks/local-agent/launchReceipts.ts); the phone’s log reads that row in src/daemon/phone-door/chat/entries.ts'
const PROTO = 22
const WAIT_MS = 30_000
const NOWHERE = 'http://127.0.0.1:1'
const FIRST_ASK = 'ASK-AND-STAND-UNTIL-THE-MACHINE-IS-LOST'
const LOST_WORDS = 'RUN-THIS-ONCE'
const AFTER_THE_CRASH = 'THE-LINE-AFTER-THE-CRASH'
const SECOND_ASK = 'ASK-AND-STAND-UNTIL-THE-RUNNER-DIES'
const CARRIED_WORDS = 'CARRIED-ACROSS-THE-CRASH'
const AFTER_THE_REST = 'THE-LINE-AFTER-THE-REST'
const AFTER_THE_SECOND_CRASH = 'THE-LINE-AFTER-THE-SECOND-CRASH'

type Reply = { ok?: boolean; error?: string; outcome?: string; sessionId?: string; door?: { state: 'open' | 'closed'; setUp?: string } }
type SessionRecord = { sessionId: string; workspaceId: string; pid?: number; parkedAt?: number; endedAt?: number; lastTurnSettledAt?: number; phoneHold?: { pid: number } }
type EntryFrame = Extract<MachineFrame, { kind: 'entry' }>
type Phone = { readonly frames: MachineFrame[]; say(frame: Record<string, unknown>): void; entries(): EntryFrame[]; sent(holds: (frame: EntryFrame) => boolean): Promise<EntryFrame | undefined>; hangUp(): void }
type Watching = { readonly glass: Phone; says(words: string, id: string): void }

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${HINT}`}`)
}

function freePort(): Promise<number> {
  return new Promise(done => {
    const probe = net.createServer()
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo
      probe.close(() => done(port))
    })
  })
}

const listens = (port: number): Promise<boolean> =>
  new Promise(done => {
    const probe = net.connect(port, '127.0.0.1')
    probe.on('connect', () => {
      probe.destroy()
      done(true)
    })
    probe.on('error', () => done(false))
  })

const j = (value: unknown): string => JSON.stringify(value)

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const chatsOf = (directory: Directory | undefined): Chat[] => (directory?.profiles ?? []).flatMap(profile => profile.folders.flatMap(folder => folder.chats))

const phones: Phone[] = []

function phone(origin: string, cookie: string): Phone {
  const frames: MachineFrame[] = []
  const socket = new WebSocket(`${origin.replace(/^http/, 'ws')}/door`, { origin, headers: { Cookie: cookie } })
  const waiting: string[] = []
  socket.on('open', () => {
    for (const data of waiting.splice(0)) socket.send(data)
  })
  socket.on('message', data => {
    const read = readJson(machineFrame, data.toString(), 'frame')
    if (read.ok) frames.push(read.value)
  })
  socket.on('error', () => undefined)
  const entries = (): EntryFrame[] => frames.filter((frame): frame is EntryFrame => frame.kind === 'entry')
  const made: Phone = {
    frames,
    say(frame) {
      const data = JSON.stringify(frame)
      if (socket.readyState === WebSocket.OPEN) socket.send(data)
      else waiting.push(data)
    },
    entries,
    async sent(holds) {
      await untilAsync(() => entries().some(holds), WAIT_MS, 25)
      return entries().find(holds)
    },
    hangUp: () => socket.terminate(),
  }
  phones.push(made)
  return made
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'lost-line-')))
const root = join(scratch, 'here')
const home = join(root, 'home')
const work = join(root, 'work')
const app = join(scratch, 'app')
let daemon: GateDaemon | undefined
const started = Date.now()
try {
  const port = await freePort()
  const origin = `http://127.0.0.1:${port}`
  for (const folder of [work, app]) mkdirSync(folder, { recursive: true })
  writeFileSync(join(app, 'index.html'), '<!doctype html><title>the app</title>')
  seedFirstRun(home, [work])
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ phone: { port, app } }))
  const fixture = await startFixtureApi(
    [
      { kind: 'tool_use', name: 'Write', input: { file_path: join(work, 'asked-first.txt'), content: 'never\n' }, whenSaid: FIRST_ASK },
      { kind: 'text', text: 'RAN-IT-ONCE', whenSaid: LOST_WORDS },
      { kind: 'text', text: 'RAN-THE-LAST', whenSaid: AFTER_THE_CRASH },
      { kind: 'tool_use', name: 'Write', input: { file_path: join(work, 'asked-second.txt'), content: 'never\n' }, whenSaid: SECOND_ASK },
      { kind: 'text', text: 'RAN-THE-CARRIED', whenSaid: CARRIED_WORDS },
      { kind: 'text', text: 'RAN-AFTER-THE-REST', whenSaid: AFTER_THE_REST },
      { kind: 'text', text: 'RAN-THE-END', whenSaid: AFTER_THE_SECOND_CRASH },
      ...Array.from({ length: 12 }, (): ScriptedTurn => ({ kind: 'text', text: 'ok' })),
    ],
    { jsonForNonStream: true },
  )
  const providers = { ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: fixture.url, MERCURY_BOOT_PREFLIGHT: '0', HTTPS_PROXY: NOWHERE, HTTP_PROXY: NOWHERE, NO_PROXY: '127.0.0.1,localhost' }
  const plane = (): { pid: number; controlSock: string } => JSON.parse(readFileSync(join(home, 'daemon', 'daemon.json'), 'utf8')) as { pid: number; controlSock: string }
  const verb = (frame: Record<string, unknown>): Promise<Reply> => ask(plane().controlSock, { proto: PROTO, auth: daemon!.key, ...frame }) as Promise<Reply>
  const record = (): SessionRecord | undefined => {
    try {
      return Object.values((JSON.parse(readFileSync(join(home, 'daemon', 'concourse-workers.json'), 'utf8')) as { workers: Record<string, SessionRecord> }).workers).find(rec => rec.endedAt === undefined && rec.workspaceId.endsWith('work'))
    } catch {
      return undefined
    }
  }
  let session = ''
  const operationsOn = (line: string): string[] => {
    const projects = join(home, 'projects')
    const file = (existsSync(projects) ? readdirSync(projects) : []).map(project => join(projects, project, `${session}.jsonl`)).find(path => existsSync(path))
    return file === undefined ? [] : queueLogRows(readFileSync(file, 'utf8').split('\n')).flatMap(row => (row.uuid === line ? [row.operation] : []))
  }
  const said = (words: string, id: string, session?: string): Promise<Reply> => verb({ op: 'sessionDispatch', clientMessageId: id, workspaceDir: work, prompt: words, by: 'operator', ...(session === undefined ? {} : { targetSessionId: session }) })
  const runnerDiesAndReturns = async (): Promise<boolean> => {
    const before = record()?.pid
    if (before === undefined || !alive(before)) return false
    process.kill(before, 'SIGKILL')
    return untilAsync(() => {
      const now = record()?.pid
      return now !== undefined && now !== before && alive(now)
    }, WAIT_MS, 50)
  }
  const watching = async (cookie: string, life: string, session: string): Promise<Watching> => {
    const glass = phone(origin, cookie)
    glass.say({ kind: 'hello', wire: 1, device: 'proof-phone', life })
    let chat: Chat | undefined
    await untilAsync(() => {
      chat = glass.frames.flatMap(frame => (frame.kind === 'directory' ? chatsOf(frame.directory) : [])).find(listed => chatNameOf(listed.id)?.session === session)
      return chat !== undefined
    }, WAIT_MS, 25)
    if (chat !== undefined) glass.say({ kind: 'watch', chat: chat.id, after: 0 })
    await untilAsync(() => glass.frames.some(frame => frame.kind === 'watching'), WAIT_MS, 25)
    return { glass, says: (words, id) => glass.say({ kind: 'say', op: `say-${id}`, chat: chat?.id, prompt: { type: 'prompt', id, content: words, sent_at: new Date().toISOString() } }) }
  }
  const asks = (glass: Phone): EntryFrame[] => glass.entries().filter(frame => frame.entry.is === 'ask')
  const of = (glass: Phone, id: string): { queued: EntryFrame[]; taken: EntryFrame[]; withdrawn: EntryFrame[] } => ({
    queued: glass.entries().filter(frame => frame.entry.is === 'queued' && frame.entry.prompt.id === id),
    taken: glass.entries().filter(frame => frame.entry.is === 'prompt' && frame.entry.prompt.id === id),
    withdrawn: glass.entries().filter(frame => frame.entry.is === 'withdrawn' && frame.entry.id === id),
  })
  const told = (glass: Phone, words: string): Promise<EntryFrame | undefined> => glass.sent(frame => frame.entry.is === 'row' && frame.entry.row.type === 'text' && frame.entry.row.text === words)
  const count = (operations: readonly string[], ...named: string[]): number => operations.filter(operation => named.includes(operation)).length
  const shape = (glass: Phone, from: number): string[] =>
    glass.entries().filter(frame => frame.n >= from).map(frame => `${frame.n} ${frame.entry.is === 'row' ? `${frame.entry.row.type}${'state' in frame.entry.row ? `:${frame.entry.row.state}` : ''}${'status' in frame.entry.row ? `:${frame.entry.row.status}` : ''}${frame.entry.row.type === 'text' ? `:${frame.entry.row.text}` : ''}` : frame.entry.is}`)

  console.log('§1 a line waits behind an ask that stands, and the daemon and the runner die where they stand')
  daemon = await startGateDaemon(root, providers)
  const first = await said('Say ok.', randomUUID())
  session = first.sessionId ?? ''
  const begun = await untilAsync(() => record()?.lastTurnSettledAt !== undefined, WAIT_MS, 50)
  const opened = await verb({ op: 'phone-door', do: 'open' })
  const code = new URLSearchParams(new URL(opened.door?.setUp ?? origin).hash.slice(1)).get('pair')
  const paired = await fetch(origin + PAIRING_PATH, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ device: 'proof-phone', code }) })
  const cookie = (paired.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
  const before = await watching(cookie, 'life-1', session)
  before.says(FIRST_ASK, randomUUID())
  const stands = await before.glass.sent(frame => frame.entry.is === 'ask')
  const lost = randomUUID()
  before.says(LOST_WORDS, lost)
  const shownWaiting = await before.glass.sent(frame => frame.entry.is === 'queued' && frame.entry.prompt.id === lost)
  const firstDaemon = plane().pid
  const firstRunner = record()?.pid ?? 0
  process.kill(firstDaemon, 'SIGKILL')
  if (firstRunner !== 0) process.kill(firstRunner, 'SIGKILL')
  const died = firstRunner !== 0 && (await untilAsync(async () => !alive(firstDaemon) && !alive(firstRunner) && !(await listens(port)), WAIT_MS, 50))
  before.glass.hangUp()
  check(
    'a line said while an ask stands waits, and a watching phone is sent it as waiting; the daemon and the runner killed where they stand, the session’s log holds the line as never taken',
    first.ok === true && begun && stands !== undefined && shownWaiting !== undefined && died && j(operationsOn(lost)) === j(['enqueue']),
    j({ first: first.ok, begun, stands: stands?.n, shownWaiting: shownWaiting?.n, died, operations: operationsOn(lost) }),
  )

  console.log('§2 the session is parked, then woken by a runner that does not carry the line')
  daemon = await startGateDaemon(root, providers)
  const doorBack = await untilAsync(() => listens(port), WAIT_MS, 50)
  const park = await verb({ op: 'sessionControl', action: 'park', sessionId: session, by: 'operator' })
  const parked = await untilAsync(() => record()?.parkedAt !== undefined, WAIT_MS, 50)
  const { glass, says } = await watching(cookie, 'life-2', session)
  const stillShown = of(glass, lost)
  const again = randomUUID()
  const saidAgain = await said(LOST_WORDS, again, session)
  const ranOnce = await told(glass, 'RAN-IT-ONCE')
  const ended = of(glass, lost).withdrawn
  const takenAgain = of(glass, again).taken[0]
  check(
    'parked with its runner dead, the session still shows the line waiting; woken by a runner that does not carry it, the session’s log says once that the line is lost and the phone is told once that it has ended, before the line typed again is taken',
    doorBack && park.outcome === 'applied' && parked && stillShown.queued.length === 1 && stillShown.withdrawn.length === 0 && stillShown.taken.length === 0 && saidAgain.ok === true && ranOnce !== undefined && ended.length === 1 && ended[0]!.entry.is === 'withdrawn' && ended[0]!.entry.why === 'ended' && takenAgain !== undefined && ended[0]!.n < takenAgain.n && j(operationsOn(lost)) === j(['enqueue', 'pop']),
    j({ doorBack, park, parked, shown: { queued: stillShown.queued.length, withdrawn: stillShown.withdrawn.length, taken: stillShown.taken.length }, saidAgain: saidAgain.ok, ranOnce: ranOnce?.n, ended: ended.map(frame => [frame.n, frame.entry]), takenAgain: takenAgain?.n, operations: operationsOn(lost) }),
  )

  console.log('§3 a later restart that carries what waits')
  const returned = await runnerDiesAndReturns()
  const saidLast = await said(AFTER_THE_CRASH, randomUUID(), session)
  const ranLast = await told(glass, 'RAN-THE-LAST')
  check(
    'the runner killed and started again after a crash, the lost line is not brought back: it is never taken, and the words typed again ran once',
    returned && saidLast.ok === true && ranLast !== undefined && of(glass, lost).taken.length === 0 && of(glass, again).taken.length === 1 && j(operationsOn(lost)) === j(['enqueue', 'pop']),
    j({ returned, saidLast: saidLast.ok, ranLast: ranLast?.n, taken: of(glass, lost).taken.map(frame => frame.n), theLineTypedAgainTaken: of(glass, again).taken.map(frame => frame.n), operations: operationsOn(lost), log: shape(glass, ranOnce?.n ?? 1) }),
  )

  console.log('§4 a line that waits when its runner dies is carried')
  const asksBefore = asks(glass).length
  says(SECOND_ASK, randomUUID())
  const standsAgain = (await untilAsync(() => asks(glass).length > asksBefore, WAIT_MS, 25)) ? asks(glass).at(-1) : undefined
  const carried = randomUUID()
  says(CARRIED_WORDS, carried)
  const carriedShown = await glass.sent(frame => frame.entry.is === 'queued' && frame.entry.prompt.id === carried)
  const diedAsking = await runnerDiesAndReturns()
  const ranCarried = await told(glass, 'RAN-THE-CARRIED')
  const ofTheCarried = of(glass, carried)
  check(
    'a line that waits when its runner dies is carried by the runner started after the crash: the phone is shown it waiting once, is never told it ended, and is sent it as taken when the runner is back; the session’s log holds it enqueued once and taken once',
    standsAgain !== undefined && carriedShown !== undefined && diedAsking && ranCarried !== undefined && ofTheCarried.queued.length === 1 && ofTheCarried.withdrawn.length === 0 && ofTheCarried.taken.length === 1 && ofTheCarried.queued[0]!.n < ofTheCarried.taken[0]!.n && count(operationsOn(carried), 'enqueue') === 1 && count(operationsOn(carried), 'dequeue', 'remove') === 1,
    j({ standsAgain: standsAgain?.n, carriedShown: carriedShown?.n, diedAsking, ranCarried: ranCarried?.n, queued: ofTheCarried.queued.map(frame => frame.n), taken: ofTheCarried.taken.map(frame => frame.n), withdrawn: ofTheCarried.withdrawn.map(frame => frame.n), operations: operationsOn(carried), log: shape(glass, carriedShown?.n ?? 1) }),
  )

  const letGo = await untilAsync(() => record()?.phoneHold === undefined && record()?.parkedAt !== undefined, WAIT_MS, 50)
  const saidAfterRest = await said(AFTER_THE_REST, randomUUID(), session)
  const ranAfterRest = await told(glass, 'RAN-AFTER-THE-REST')
  const diedAgain = await runnerDiesAndReturns()
  const saidEnd = await said(AFTER_THE_SECOND_CRASH, randomUUID(), session)
  const ranEnd = await told(glass, 'RAN-THE-END')
  check(
    'let go by the phone and woken again, the runner killed once more after a crash: the carried line, taken once, is not carried again; the log holds it enqueued once and taken once, and the phone is sent it taken once',
    letGo && saidAfterRest.ok === true && ranAfterRest !== undefined && diedAgain && saidEnd.ok === true && ranEnd !== undefined && count(operationsOn(carried), 'enqueue') === 1 && count(operationsOn(carried), 'dequeue', 'remove') === 1 && of(glass, carried).taken.length === 1 && of(glass, carried).withdrawn.length === 0,
    j({ letGo, saidAfterRest: saidAfterRest.ok, ranAfterRest: ranAfterRest?.n, diedAgain, saidEnd: saidEnd.ok, ranEnd: ranEnd?.n, operations: operationsOn(carried), taken: of(glass, carried).taken.map(frame => frame.n), log: shape(glass, ranCarried?.n ?? carriedShown?.n ?? 1) }),
  )

  console.log('§5 the whole log, read again from its first entry')
  const { glass: reader } = await watching(cookie, 'life-3', session)
  const whole = await untilAsync(() => reader.entries().length === glass.entries().length, WAIT_MS, 25)
  check(
    'a phone that reads the log again from its first entry is sent what the first was sent, entry for entry: the lost line waiting once and ended once, never taken',
    whole && j(reader.entries()) === j(glass.entries()) && of(reader, lost).queued.length === 1 && of(reader, lost).withdrawn.length === 1 && of(reader, lost).taken.length === 0,
    j({ whole, read: reader.entries().length, first: glass.entries().length, ofTheLostLine: { queued: of(reader, lost).queued.length, withdrawn: of(reader, lost).withdrawn.length, taken: of(reader, lost).taken.length } }),
  )
  await fixture.close()
} finally {
  for (const made of phones) made.hangUp()
  if (daemon !== undefined) {
    const sock = existsSync(join(home, 'daemon', 'daemon.json')) ? (JSON.parse(readFileSync(join(home, 'daemon', 'daemon.json'), 'utf8')) as { controlSock: string }).controlSock : daemon.sock
    await stopGateDaemon({ ...daemon, sock })
  }
  removeScratch(scratch)
}

console.log(`\nprove-slow-lost-line: ${failures === 0 ? 'ALL LAWS HOLD' : `${failures} FAILURE(S)`} in ${((Date.now() - started) / 1000).toFixed(1)} s`)
process.exit(failures === 0 ? 0 : 1)
