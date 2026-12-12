#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { controlSocketCensus, daemonControlRpc, daemonDir } from '../../src/daemon/control/controlSocket.ts'
import { readTranscript } from '../../src/daemon/phone-door/chat/records.ts'
import { otherEndIsNamedHere } from '../../src/daemon/phone-door/otherEnd.ts'
import { chatNameOf } from '../../src/daemon/phone-door/seam.ts'
import type { Chat } from '../../src/daemon/phone-door/wire/directory.ts'
import { queueLogRows } from '../../src/engine/tasks/local-agent/launchReceipts.ts'
import { skipProof } from '../lib/captureDriver.ts'
import { ask, startGateDaemon, stopGateDaemon, type GateDaemon } from '../lib/controlGateDaemon.ts'
import { alive, chatsOf, doorPhone, freePort, hangUpEveryPhone, listens, pairedCookie, type DoorPhone, type EntryFrame } from '../lib/doorPhone.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { standInTailscale } from '../lib/standInTailscale.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const HINT =
  'a line that waits lives in its runner’s queue (src/engine/command-queue/commandQueue.ts); a runner that takes a session back either carries the lines its log shows waiting or says they are lost (src/daemon/runner/resumeHydration.ts, restartCarry.ts, and undeliveredLines in src/engine/tasks/local-agent/launchReceipts.ts); the phone’s log reads that row in src/daemon/phone-door/chat/entries.ts'
const PROTO = 22
const WAIT_MS = 30_000
const NOWHERE = 'http://127.0.0.1:1'
const AT_REST = 'HOLD-THIS-SESSION-TO-REST'
const AT_RELEASE = 'A-LINE-AT-THE-PARK'
const WINDOW_RELEASE = 'WINDOW-AT-THE-PARK'
const FIRST_ASK = 'ASK-AND-STAND-UNTIL-THE-MACHINE-IS-LOST'
const LOST_WORDS = 'RUN-THIS-ONCE'
const AFTER_THE_CRASH = 'THE-LINE-AFTER-THE-CRASH'
const SECOND_ASK = 'ASK-AND-STAND-UNTIL-THE-RUNNER-DIES'
const CARRIED_WORDS = 'CARRIED-ACROSS-THE-CRASH'

type Reply = { ok?: boolean; error?: string; outcome?: string; detail?: string; result?: { removed?: boolean }; sessionId?: string; door?: { state: 'open' | 'closed'; setUp?: string; stopped?: string[]; unanswered?: string[] } }
type SessionRecord = { sessionId: string; workspaceId: string; pid?: number; phoneHold?: { at: number }; parkedAt?: number; parkIntent?: { pid: number; by: string }; parkReason?: string; lastDeliveryAt?: number; endedAt?: number; lastTurnSettledAt?: number }
type Watching = { readonly glass: DoorPhone; says(words: string, id: string): void }

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${HINT}`}`)
}

const j = (value: unknown): string => JSON.stringify(value)

if (!otherEndIsNamedHere()) skipProof('prove-slow-lost-line', 'the phone’s door stays closed on this system, because Mercury cannot yet tell here which program is on the other end of a connection; every row of this proof is read by a phone at an open door, and the closed door itself is held by prove-slow-phone-door')

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'lost-line-')))
const root = join(scratch, 'here')
const home = join(root, 'home')
process.env.MERCURY_DAEMON_DIR = join(home, 'daemon')
if (daemonDir() !== join(home, 'daemon')) throw new Error('the window must address only the fixture daemon')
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
  const repeats = Number(process.argv.find(arg => arg.startsWith('--silent-closes='))?.split('=')[1] ?? 1)
  if (!Number.isSafeInteger(repeats) || repeats < 1) throw new Error('--silent-closes needs a positive count')
  const closes = ['silent', ...Array.from({ length: repeats }, (_, n) => `silent-${n + 1}`), 'unanswered', 'unpair']
  const fixture = await startFixtureApi(
    [
      { kind: 'text', text: 'AT-REST', whenSaid: AT_REST },
      { kind: 'text', text: 'DELIVERED-AT-THE-PARK', whenSaid: AT_RELEASE },
      { kind: 'text', text: 'DELIVERED-FROM-THE-WINDOW', whenSaid: WINDOW_RELEASE },
      ...closes.map((word): ScriptedTurn => ({ kind: 'text', text: `ready-${word}`, whenSaid: `prepare-${word}` })),
      { kind: 'tool_use', name: 'Write', input: { file_path: join(work, 'asked-first.txt'), content: 'never\n' }, whenSaid: FIRST_ASK },
      { kind: 'text', text: 'RAN-IT-ONCE', whenSaid: LOST_WORDS },
      { kind: 'text', text: 'RAN-THE-LAST', whenSaid: AFTER_THE_CRASH },
      { kind: 'tool_use', name: 'Write', input: { file_path: join(work, 'asked-second.txt'), content: 'never\n' }, whenSaid: SECOND_ASK },
      { kind: 'text', text: 'RAN-THE-CARRIED', whenSaid: CARRIED_WORDS },
      ...Array.from({ length: 12 }, (): ScriptedTurn => ({ kind: 'text', text: 'ok' })),
    ],
    { jsonForNonStream: true },
  )
  const providers = { ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: fixture.url, MERCURY_BOOT_PREFLIGHT: '0', HTTPS_PROXY: NOWHERE, HTTP_PROXY: NOWHERE, NO_PROXY: '127.0.0.1,localhost', ...standInTailscale(scratch).env }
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
  const transcript = (): string => {
    const projects = join(home, 'projects')
    return (existsSync(projects) ? readdirSync(projects) : []).map(project => join(projects, project, `${session}.jsonl`)).find(path => existsSync(path)) ?? ''
  }
  const operationsOn = (line: string): string[] => queueLogRows(readFileSync(transcript(), 'utf8').split('\n')).flatMap(row => (row.uuid === line ? [row.operation] : []))
  const stepsOf = (id: string): unknown[] => readTranscript(transcript(), 0, Infinity).records.flatMap(({ row }) => row.type === 'ask' && row.requestId === id ? [row.step === 'left' ? [row.step, row.how, row.allow] : row.step] : [])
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
    const glass = doorPhone(origin, cookie)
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
  const asks = (glass: DoorPhone): EntryFrame[] => glass.entries().filter(frame => frame.entry.is === 'ask')
  const of = (glass: DoorPhone, id: string): { queued: EntryFrame[]; taken: EntryFrame[]; withdrawn: EntryFrame[] } => ({
    queued: glass.entries().filter(frame => frame.entry.is === 'queued' && frame.entry.prompt.id === id),
    taken: glass.entries().filter(frame => frame.entry.is === 'prompt' && frame.entry.prompt.id === id),
    withdrawn: glass.entries().filter(frame => frame.entry.is === 'withdrawn' && frame.entry.id === id),
  })
  const told = (glass: DoorPhone, words: string): Promise<EntryFrame | undefined> => glass.sent(frame => frame.entry.is === 'row' && frame.entry.row.type === 'text' && frame.entry.row.text === words)
  const count = (operations: readonly string[], ...named: string[]): number => operations.filter(operation => named.includes(operation)).length
  const shape = (glass: DoorPhone, from: number): string[] =>
    glass.entries().filter(frame => frame.n >= from).map(frame => `${frame.n} ${frame.entry.is === 'row' ? `${frame.entry.row.type}${'state' in frame.entry.row ? `:${frame.entry.row.state}` : ''}${'status' in frame.entry.row ? `:${frame.entry.row.status}` : ''}${frame.entry.row.type === 'text' ? `:${frame.entry.row.text}` : ''}` : frame.entry.is}`)

  console.log('§0 a line said as the phone lets an idle session go')
  daemon = await startGateDaemon(root, providers)
  const first = await said('Say ok.', randomUUID())
  session = first.sessionId ?? ''
  const begun = await untilAsync(() => record()?.lastTurnSettledAt !== undefined, WAIT_MS, 50)
  const opened = await verb({ op: 'phone-door', do: 'open', agreed: true })
  const cookie = await pairedCookie(origin, opened.door?.setUp ?? '', 'proof-phone')
  const before = await watching(cookie, 'life-1', session)
  before.says(AT_REST, randomUUID())
  const atRest = await told(before.glass, 'AT-REST')
  for (const from of ['phone', 'window']) {
    const heldPid = record()?.pid
    const atPark = randomUUID()
    let lastHeld = 0
    let sentWithin = Infinity
    let sent: Promise<Reply> | undefined
    let parkedAlive: SessionRecord | undefined
    const extended = controlSocketCensus.waitsExtended
    let suspended = false
    let exited = false
    try {
      if (from === 'window' && heldPid !== undefined) {
        const settled = await untilAsync(() => {
          const now = record()
          return now?.phoneHold !== undefined && now.pid === heldPid && (now.lastTurnSettledAt ?? 0) >= (now.lastDeliveryAt ?? Infinity)
        }, WAIT_MS, 10)
        if (!settled || !alive(heldPid)) throw new Error('the held runner did not settle before the window send')
        process.kill(heldPid, 'SIGSTOP')
        suspended = true
      }
      exited = await untilAsync(() => {
        const now = record()
        if (!now || heldPid === undefined) return false
        if (now.phoneHold !== undefined) lastHeld = Date.now()
        else if (lastHeld > 0 && !Number.isFinite(sentWithin)) {
          sentWithin = Date.now() - lastHeld
          if (from === 'phone') before.says(AT_RELEASE, atPark)
          else sent = daemonControlRpc({ op: 'sessionDispatch', clientMessageId: atPark, targetSessionId: session, workspaceDir: work, prompt: WINDOW_RELEASE, by: 'operator' }, { timeoutMs: 150 })
        }
        if (suspended && controlSocketCensus.waitsExtended > extended) {
          if (alive(heldPid)) process.kill(heldPid, 'SIGCONT')
          suspended = false
        }
        if (now.parkedAt !== undefined && now.pid !== undefined && alive(now.pid)) parkedAlive ??= now
        return Number.isFinite(sentWithin) && !alive(heldPid)
      }, WAIT_MS, 10)
    } finally {
      if (suspended && heldPid !== undefined && alive(heldPid)) process.kill(heldPid, 'SIGCONT')
    }
    const receipts = () => before.glass.frames.flatMap(frame => frame.kind === 'receipt' && frame.op === `say-${atPark}` ? [frame.receipt] : [])
    const delivered = await sent
    if (from === 'window') check('the window passes its first RPC deadline while the runner is leaving and hears the real delivery, never an unreachable daemon', controlSocketCensus.waitsExtended > extended && delivered?.ok === true, j({ extended, census: controlSocketCensus, delivered }))
    const accepted = from === 'window' ? delivered?.ok === true : await untilAsync(() => receipts().length > 0, 10_000, 25)
    const answered = accepted && (await told(before.glass, from === 'phone' ? 'DELIVERED-AT-THE-PARK' : 'DELIVERED-FROM-THE-WINDOW')) !== undefined
    check(
      `from the phone letting go to the runner exiting, no read finds the session parked over a live process (${from})`,
      atRest !== undefined && exited && parkedAlive === undefined,
      j({ atRest: atRest?.n, exited, parkedAt: parkedAlive?.parkedAt, livePid: parkedAlive?.pid }),
    )
    const received = receipts()
    const only = received[0]
    check(
      `a line sent once from the ${from} within 50 ms of the phone letting go is accepted once and answered in the same chat without a second send`,
      sentWithin <= 50 && answered && of(before.glass, atPark).taken.length === 1 && (from === 'window' || (received.length === 1 && only?.to === 'say' && only.result.accepted)),
      j({ sentWithin, delivered, receipts: receipts(), answered }),
    )
    if (!answered) break
  }

  console.log('§1 a line waits behind an ask that stands, and the daemon and the runner die where they stand')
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

  console.log('§1a the daemon returns, but nothing wakes the session')
  const orphan = stands?.entry.is === 'ask' ? stands.entry.id : ''
  const settlements = (glass: DoorPhone, id: string): EntryFrame[] => glass.entries().filter(frame => frame.entry.is === 'settled' && frame.entry.ask === id)
  const closedOnce = j(['raised', ['left', 'withdrawn', false]])
  daemon = await startGateDaemon(root, providers)
  const listening = await untilAsync(() => listens(port), WAIT_MS, 50)
  const { glass: quiet } = await watching(cookie, 'life-quiet', session)
  const withdrawn = await untilAsync(() => settlements(quiet, orphan).length > 0, 20_000, 50)
  const left = settlements(quiet, orphan)[0]
  const asleep = record()?.pid
  check(
    'the daemon alone records one withdrawal of the orphan ask; the phone sees a denial by turn end without any line waking the session',
    listening && withdrawn && (asleep === undefined || !alive(asleep)) && left?.entry.is === 'settled' && left.entry.by.kind === 'turn_end' && left.entry.answer.outcome === 'deny' && settlements(quiet, orphan).length === 1 && j(stepsOf(orphan)) === closedOnce,
    j({ listening, withdrawn, asleep, log: shape(quiet, stands?.n ?? 1), steps: stepsOf(orphan) }),
  )
  const park = await verb({ op: 'sessionControl', action: 'park', sessionId: session, by: 'operator' })
  const quietPid = plane().pid
  await verb({ op: 'shutdown' })
  const quietGone = await untilAsync(async () => !alive(quietPid) && !(await listens(port)), WAIT_MS, 50)
  quiet.hangUp()

  console.log('§2 the session is parked, then woken by a runner that does not carry the line')
  daemon = await startGateDaemon(root, providers)
  const doorBack = await untilAsync(() => listens(port), WAIT_MS, 50)
  const parked = await untilAsync(() => record()?.parkedAt !== undefined, WAIT_MS, 50)
  const { glass, says } = await watching(cookie, 'life-2', session)
  const reread = settlements(glass, orphan)
  const stillShown = of(glass, lost)
  const again = randomUUID()
  const saidAgain = await said(LOST_WORDS, again, session)
  const ranOnce = await told(glass, 'RAN-IT-ONCE')
  check(
    'a fresh door reads that withdrawal at the same number before a wake and the new runner never writes it again',
    quietGone && left !== undefined && j(reread) === j([left]) && ranOnce !== undefined && j(settlements(glass, orphan)) === j([left]) && j(stepsOf(orphan)) === closedOnce,
    j({ quietGone, left, reread, woke: ranOnce?.n, steps: stepsOf(orphan) }),
  )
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
    standsAgain?.entry.is === 'ask' && j(stepsOf(standsAgain.entry.id)) === closedOnce && settlements(glass, standsAgain.entry.id).length === 1 && carriedShown !== undefined && diedAsking && ranCarried !== undefined && ofTheCarried.queued.length === 1 && ofTheCarried.withdrawn.length === 0 && ofTheCarried.taken.length === 1 && ofTheCarried.queued[0]!.n < ofTheCarried.taken[0]!.n && count(operationsOn(carried), 'enqueue') === 1 && count(operationsOn(carried), 'dequeue', 'remove') === 1,
    j({ standsAgain: standsAgain?.n, carriedShown: carriedShown?.n, diedAsking, ranCarried: ranCarried?.n, queued: ofTheCarried.queued.map(frame => frame.n), taken: ofTheCarried.taken.map(frame => frame.n), withdrawn: ofTheCarried.withdrawn.map(frame => frame.n), operations: operationsOn(carried), log: shape(glass, carriedShown?.n ?? 1) }),
  )

  console.log('§5 the whole log, read again from its first entry')
  const { glass: reader } = await watching(cookie, 'life-3', session)
  const whole = await untilAsync(() => reader.entries().length === glass.entries().length, WAIT_MS, 25)
  check(
    'a phone that reads the log again from its first entry is sent what the first was sent, entry for entry: the lost line waiting once and ended once, never taken',
    whole && j(reader.entries()) === j(glass.entries()) && of(reader, lost).queued.length === 1 && of(reader, lost).withdrawn.length === 1 && of(reader, lost).taken.length === 0,
    j({ whole, read: reader.entries().length, first: glass.entries().length, ofTheLostLine: { queued: of(reader, lost).queued.length, withdrawn: of(reader, lost).withdrawn.length, taken: of(reader, lost).taken.length } }),
  )
  console.log('§6 with no window open the last phone lets go')
  hangUpEveryPhone()
  const previous = plane().pid
  await verb({ op: 'shutdown' })
  await untilAsync(async () => !alive(previous) && !(await listens(port)), WAIT_MS, 50)
  for (const action of closes) {
    const owner = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'ignore', 'ignore'] })
    const gone = once(owner, 'exit')
    let suspended: number | undefined
    try {
      daemon = await startGateDaemon(root, { ...providers, MERCURY_DAEMON_OWNER_PID: String(owner.pid) })
      const keeper = plane().pid
      const openedAgain = await verb({ op: 'phone-door', do: 'open', agreed: true })
      if (openedAgain.door?.state !== 'open') throw new Error(`the door did not reopen for ${action}`)
      const over = await watching(cookie, `last-${action}`, session)
      over.says(`prepare-${action}`, randomUUID())
      const ready = await told(over.glass, `ready-${action}`)
      if (!ready) throw new Error(`no reply before ${action}: ${j(shape(over.glass, 1).slice(-7))}`)
      const settled = await untilAsync(() => {
        const now = record()
        return now?.phoneHold !== undefined && (now.lastTurnSettledAt ?? 0) >= (now.lastDeliveryAt ?? Infinity)
      }, WAIT_MS, 10)
      const pid = record()?.pid
      if (pid === undefined || !alive(pid)) throw new Error('the last phone has no runner')
      if (action === 'unanswered') {
        process.kill(pid, 'SIGSTOP')
        suspended = pid
      }
      owner.kill()
      await gone
      const closing = verb(action === 'unpair' ? { op: 'phone-door', do: 'unpair', device: 'proof-phone' } : { op: 'phone-door', do: 'close' })
      const delayed = action.startsWith('silent-')
      if (delayed && await untilAsync(() => record()?.parkIntent?.pid === pid && alive(pid), WAIT_MS, 1)) {
        process.kill(pid, 'SIGSTOP')
        suspended = pid
      }
      const close = await closing
      const leftFirst = delayed && (suspended === undefined || await untilAsync(() => !alive(keeper) || !alive(pid), 750, 10))
      if (suspended !== undefined && alive(suspended)) process.kill(suspended, 'SIGCONT')
      suspended = undefined
      const left = await untilAsync(async () => !alive(keeper) && !alive(pid) && !(await listens(port)), WAIT_MS, 25)
      const final = record()
      const stopped = final?.parkedAt !== undefined && final.parkIntent === undefined
      const onceOnly = action === 'unpair' ? close.result?.removed === true : close.door?.state === 'closed' && !close.door.stopped?.length && (close.door.unanswered?.length ?? 0) === Number(action === 'unanswered')
      check(`last phone ${action}: a chat at rest parks in silence and a chat that cannot answer is named once`, ready !== undefined && settled && stopped && left && !leftFirst && onceOnly, j({ ready: ready?.n, settled, stopped, left, leftFirst, close, pid, parkedAt: final?.parkedAt, intent: final?.parkIntent, reason: final?.parkReason }))
      over.glass.hangUp()
    } finally {
      if (suspended !== undefined && alive(suspended)) process.kill(suspended, 'SIGCONT')
      if (owner.exitCode === null && owner.signalCode === null) owner.kill()
      await gone
    }
  }
  await fixture.close()
} finally {
  hangUpEveryPhone()
  if (daemon !== undefined) {
    const sock = existsSync(join(home, 'daemon', 'daemon.json')) ? (JSON.parse(readFileSync(join(home, 'daemon', 'daemon.json'), 'utf8')) as { controlSock: string }).controlSock : daemon.sock
    await stopGateDaemon({ ...daemon, sock })
  }
  removeScratch(scratch)
}

console.log(`\nprove-slow-lost-line: ${failures === 0 ? 'ALL LAWS HOLD' : `${failures} FAILURE(S)`} in ${((Date.now() - started) / 1000).toFixed(1)} s`)
process.exit(failures === 0 ? 0 : 1)
