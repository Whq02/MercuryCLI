#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { readTranscript } from '../../src/daemon/phone-door/chat/records.ts'
import { chatNameOf } from '../../src/daemon/phone-door/seam.ts'
import type { Chat } from '../../src/daemon/phone-door/wire/directory.ts'
import { wordsOf, type Entry } from '../../src/daemon/phone-door/wire/session.ts'
import { queueLogRows } from '../../src/engine/tasks/local-agent/launchReceipts.ts'
import { ask, startGateDaemon, stopGateDaemon, type GateDaemon } from '../lib/controlGateDaemon.ts'
import { alive, chatsOf, doorPhone, freePort, hangUpEveryPhone, listens, pairedCookie, type DoorPhone, type EntryFrame, writePhoneApp } from '../lib/doorPhone.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi, type FixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { standInTailscale } from '../lib/standInTailscale.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const HINT =
  'a chat’s log numbers the rows of the session’s transcript in order (src/daemon/phone-door/chat/entries.ts); a runner records each ask as it rises and leaves (src/daemon/runner/runnerAsks.ts), and its daemon withdraws any it left standing at shutdown (src/daemon/run/sweep.ts); a chat’s log is one sequence, the same for every watcher and every build of it (DECISION 126)'
const PROTO = 22
const WAIT_MS = 30_000
const NOWHERE = 'http://127.0.0.1:1'
const ASKING = 'WRITE-THE-NOTE-AND-WAIT'
const CHILD_TASK = 'THE-CHILD-WRITES-THE-NOTE'
const LINES = ['THE-FIRST-LINE-BEHIND-IT', 'THE-SECOND-LINE-BEHIND-IT', 'THE-THIRD-LINE-BEHIND-IT']

type Reply = { ok?: boolean; error?: string; sessionId?: string; door?: { state: 'open' | 'closed'; setUp?: string } }
type Home = {
  readonly child: boolean
  readonly root: string
  readonly home: string
  readonly work: string
  readonly origin: string
  readonly port: number
  readonly fixture: FixtureApi
  daemon: GateDaemon | undefined
  session: string
  cookie: string
}

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1800)} — ${HINT}`}`)
}
const j = (value: unknown): string => JSON.stringify(value)

const told = (entry: Entry): string => {
  switch (entry.is) {
    case 'queued':
    case 'prompt':
      return `${entry.is} ${wordsOf(entry.prompt).replace(/\s+/g, ' ').slice(-40)}`
    case 'row': {
      const row = entry.row
      return `row ${row.type}${'state' in row ? ` ${row.state}` : ''}${'status' in row ? ` ${row.status}` : ''}${row.type === 'text' ? ` ${row.text}` : ''}${row.type === 'tool_call' ? ` ${row.tool}` : ''}`
    }
    case 'ask':
      return `ask ${entry.request.kind === 'tool' ? entry.request.tool_name : entry.request.kind}`
    case 'settled':
      return `settled ${entry.by.kind} ${entry.answer.outcome}`
    case 'withdrawn':
      return `withdrawn ${entry.why}`
  }
}
const numbered = (glass: DoorPhone): string[] => glass.entries().map(frame => `${frame.n} ${told(frame.entry)}`)

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'chat-numbers-')))
const app = join(scratch, 'app')
const homes: Home[] = []
const started = Date.now()
try {
  mkdirSync(app, { recursive: true })
  writePhoneApp(app)
  const homeOf = async (name: string, child: boolean, early = false): Promise<Home> => {
    const root = join(scratch, name)
    const home = join(root, 'home')
    const work = join(root, 'work')
    mkdirSync(work, { recursive: true })
    seedFirstRun(home, [work])
    if (early) writeFileSync(join(root, 'read.txt'), 'an early read\n')
    const port = await freePort()
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ phone: { port, app }, ...(child ? { permissions: { allow: ['Crewmate'] } } : {}) }))
    const fixture = await startFixtureApi(
      [
        { kind: 'text', text: 'ok', whenSaid: 'Say ok.' },
        ...(child ? [{ kind: 'tool_use' as const, name: 'Crewmate', id: 'launch-child', input: { description: 'write the note', prompt: CHILD_TASK, crewmate_type: 'mercury-crew', run_in_background: false }, whenSaid: ASKING }] : []),
        early
          ? { kind: 'stream', blocks: [], tools: [{ id: 'toolu_early', name: 'Read', input: { file_path: join(root, 'read.txt') } }], gapMs: 350, whenSaid: CHILD_TASK }
          : { kind: 'tool_use', name: 'Write', id: 'toolu_note', input: { file_path: join(work, 'the-note.txt'), content: 'never\n' }, whenSaid: child ? CHILD_TASK : ASKING },
        ...Array.from({ length: 12 }, (): ScriptedTurn => ({ kind: 'text', text: 'ok' })),
      ],
      { jsonForNonStream: true },
    )
    const made: Home = { child, root, home, work, origin: `http://127.0.0.1:${port}`, port, fixture, daemon: undefined, session: '', cookie: '' }
    homes.push(made)
    return made
  }
  const providersOf = (at: Home): Record<string, string> => ({ ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: at.fixture.url, MERCURY_BOOT_PREFLIGHT: '0', HTTPS_PROXY: NOWHERE, HTTP_PROXY: NOWHERE, NO_PROXY: '127.0.0.1,localhost', ...standInTailscale(at.root).env })
  const plane = (at: Home): { pid: number; controlSock: string } => JSON.parse(readFileSync(join(at.home, 'daemon', 'daemon.json'), 'utf8')) as { pid: number; controlSock: string }
  const verb = (at: Home, frame: Record<string, unknown>): Promise<Reply> => ask(plane(at).controlSock, { proto: PROTO, auth: at.daemon!.key, ...frame }) as Promise<Reply>
  const transcript = (at: Home): string => {
    const projects = join(at.home, 'projects')
    return (existsSync(projects) ? readdirSync(projects) : []).map(project => join(projects, project, `${at.session}.jsonl`)).find(path => existsSync(path)) ?? ''
  }
  const operationsIn = (at: Home): Array<{ operation: string; uuid?: string }> => queueLogRows(readFileSync(transcript(at), 'utf8').split('\n'))
  type OpenAsk = { agentId?: string; requestId: string; toolName: string; toolUseId: string; named?: boolean; askedAt: number }
  const asksIn = (at: Home): OpenAsk[] => {
    try {
      return (JSON.parse(readFileSync(join(at.home, 'daemon', 'session-asks', `${at.session}.json`), 'utf8')) as { asks: OpenAsk[] }).asks
    } catch {
      return []
    }
  }
  const begin = async (at: Home): Promise<boolean> => {
    at.daemon = await startGateDaemon(at.root, providersOf(at))
    const first = await verb(at, { op: 'sessionDispatch', clientMessageId: randomUUID(), workspaceDir: at.work, prompt: 'Say ok.', by: 'operator' })
    at.session = first.sessionId ?? ''
    if (at.child) await verb(at, { op: 'sessionControl', action: 'focus', sessionId: at.session, by: `operator:${process.pid}` })
    const opened = await verb(at, { op: 'phone-door', do: 'open', agreed: true })
    at.cookie = await pairedCookie(at.origin, opened.door?.setUp ?? '', 'proof-phone')
    return first.ok === true && at.session !== '' && opened.door?.state === 'open'
  }
  const phoneIn = async (at: Home, life: string): Promise<{ glass: DoorPhone; chat: Chat | undefined }> => {
    const glass = doorPhone(at.origin, at.cookie)
    glass.say({ kind: 'hello', wire: 1, device: 'proof-phone', life })
    let chat: Chat | undefined
    await untilAsync(() => {
      chat = glass.frames.flatMap(frame => (frame.kind === 'directory' ? chatsOf(frame.directory) : [])).find(listed => chatNameOf(listed.id)?.session === at.session)
      return chat !== undefined
    }, WAIT_MS, 25)
    return { glass, chat }
  }
  const watch = async (glass: DoorPhone, chat: Chat | undefined, after = 0): Promise<boolean> => {
    const before = glass.frames.filter(frame => frame.kind === 'watching').length
    if (chat !== undefined) glass.say({ kind: 'watch', chat: chat.id, after })
    return untilAsync(() => glass.frames.filter(frame => frame.kind === 'watching').length > before, WAIT_MS, 25)
  }
  const say = (glass: DoorPhone, chat: Chat | undefined, words: string, id: string): void =>
    glass.say({ kind: 'say', op: `say-${id}`, chat: chat?.id, prompt: { type: 'prompt', id, content: words, sent_at: new Date().toISOString() } })
  const aTurnAsks = async (at: Home, glass: DoorPhone, chat: Chat | undefined): Promise<boolean> => {
    say(glass, chat, ASKING, randomUUID())
    return untilAsync(() => asksIn(at).length === 1 || glass.entries().some(f => f.entry.is === 'row' && f.entry.row.type === 'tool_result'), WAIT_MS, 25)
  }
  const linesWait = async (at: Home, glass: DoorPhone, chat: Chat | undefined): Promise<boolean> => {
    const ids = LINES.map(() => randomUUID())
    for (const [index, words] of LINES.entries()) {
      say(glass, chat, words, ids[index]!)
      if (at.child && !await untilAsync(() => readTranscript(transcript(at), 0, Infinity).records.filter(({ row }) => row.type === 'turn-end').length >= index + 2, WAIT_MS, 25)) return false
    }
    return untilAsync(() => ids.every(id => operationsIn(at).some(row => row.uuid === id && row.operation === 'enqueue')), WAIT_MS, 25)
  }
  const settled = (glass: DoorPhone, child: boolean): Promise<boolean> => untilAsync(() => {
    const entries = glass.entries().map(frame => frame.entry)
    const queued = entries.flatMap(entry => entry.is === 'queued' ? [wordsOf(entry.prompt)] : [])
    return LINES.every(line => queued.some(words => words.endsWith(line))) && entries.some(entry => entry.is === 'ask') && (!child || entries.filter(entry => entry.is === 'row' && entry.row.type === 'outcome').length >= LINES.length + 1)
  }, WAIT_MS, 25)

  for (const source of ['main', 'child']) {
    const child = source === 'child'
    console.log('§1 the same chat in two homes: one watched from its first line, one first watched after its lines')
    const watched = await homeOf(`${source}-watched`, child)
    const later = await homeOf(`${source}-later`, child)
    const begunWatched = await begin(watched)
    const fromTheStart = await phoneIn(watched, 'life-watched')
    const watchingFromTheStart = await watch(fromTheStart.glass, fromTheStart.chat)
    const askedWatched = await aTurnAsks(watched, fromTheStart.glass, fromTheStart.chat)
    const firstAsk = asksIn(watched)[0]
    if (!askedWatched || firstAsk?.toolName !== 'Write' || child !== (firstAsk.agentId !== undefined)) throw new Error(`expected a Write from ${source}: ${j({ firstAsk, live: numbered(fromTheStart.glass), results: fromTheStart.glass.entries().flatMap(f => f.entry.is === 'row' && f.entry.row.type === 'tool_result' ? [f.entry.row.output] : []) })}`)
    const seen = await fromTheStart.glass.sent(frame => frame.entry.is === 'ask' && frame.entry.id === firstAsk.requestId)
    const waitingWatched = await linesWait(watched, fromTheStart.glass, fromTheStart.chat)
    const allSeenWatched = await settled(fromTheStart.glass, child)
    const begunLater = await begin(later)
    const unwatched = await phoneIn(later, 'life-later')
    const askedLater = await aTurnAsks(later, unwatched.glass, unwatched.chat)
    const lateAsk = asksIn(later)[0]
    const waitingLater = await linesWait(later, unwatched.glass, unwatched.chat)
    const neverWatched = unwatched.glass.entries().length === 0
    const watchingLater = await watch(unwatched.glass, unwatched.chat)
    const allSeenLater = await settled(unwatched.glass, child)
    const inTheWatchedHome = numbered(fromTheStart.glass)
    const inTheLaterHome = numbered(unwatched.glass)
    console.log(`${source}: watched ${seen?.n}, later ${unwatched.glass.entries().find(frame => frame.entry.is === 'ask')?.n}`)
    check(
      'the same chat has the same numbers for every entry whether a phone watched it from its first line or first watched it after its lines: the ask stands where it was raised, before the lines said after it',
      seen?.entry.is === 'ask' && seen.entry.request.kind === 'tool' && seen.entry.request.agent_id === firstAsk.agentId && child === (lateAsk?.agentId !== undefined) && firstAsk.named === true && lateAsk?.named === true && begunWatched && watchingFromTheStart && askedWatched && waitingWatched && allSeenWatched && begunLater && askedLater && waitingLater && neverWatched && watchingLater && allSeenLater && j(inTheWatchedHome) === j(inTheLaterHome),
      j({ begunWatched, watchingFromTheStart, askedWatched, waitingWatched, allSeenWatched, begunLater, askedLater, waitingLater, neverWatched, watchingLater, allSeenLater, inTheWatchedHome, inTheLaterHome }),
    )

    console.log('§2 the watched home’s daemon started again, the chat watched again from where the phone was')
    const held = fromTheStart.glass.entries()
    const heldTo = held.at(-1)?.n ?? 0
    const earlier = plane(watched).pid
    await verb(watched, { op: 'shutdown' })
    const gone = await untilAsync(async () => !alive(earlier) && !(await listens(watched.port)), WAIT_MS, 50)
    const departures = readTranscript(transcript(watched), 0, Infinity).records.filter(({ row }) => row.type === 'ask' && row.step === 'left' && row.requestId === firstAsk.requestId)
    fromTheStart.glass.hangUp()
    watched.daemon = await startGateDaemon(watched.root, providersOf(watched))
    const back = await untilAsync(() => listens(watched.port), WAIT_MS, 50)
    const resumed = await phoneIn(watched, 'life-watched-again')
    const resuming = await watch(resumed.glass, resumed.chat, heldTo)
    const anew = await phoneIn(watched, 'life-watched-anew')
    const fromOne = await watch(anew.glass, anew.chat)
    const after = resumed.glass.entries()
    const whole = anew.glass.entries()
    check(
      'a phone that held the chat to entry N before the daemon was started again, watching again from N, is sent N + 1 onward and nothing it held; and the chat read again from 1 is, to N, what that phone held',
      gone && back && resuming && fromOne && heldTo > 0 && after.every((frame, at) => frame.n === heldTo + 1 + at) && j(whole.slice(0, heldTo)) === j(held) && whole.length === heldTo + after.length && j(whole.slice(heldTo)) === j(after),
      j({ gone, back, resuming, fromOne, heldTo, after: after.map(frame => `${frame.n} ${told(frame.entry)}`), held: held.map(frame => `${frame.n} ${told(frame.entry)}`), whole: whole.map(frame => `${frame.n} ${told(frame.entry)}`) }),
    )
    const leftAfter = whole.slice(heldTo).map(frame => told(frame.entry))
    const answers = whole.slice(heldTo).filter(frame => frame.entry.is === 'settled' && frame.entry.ask === firstAsk.requestId)
    const asksFileAfter = asksIn(watched)
    check(
      'nothing carries an ask across the daemon starting again: the withdrawal is recorded once before restart and the chat says so once after what the phone held',
      departures.length === 1 && departures[0]?.row.how === 'withdrawn' && departures[0].row.allow === false && answers.length === 1 && told(answers[0]!.entry) === 'settled turn_end deny' && !whole.slice(0, heldTo).some(frame => frame.entry.is === 'settled') && asksFileAfter.length === 0,
      j({ leftAfter, asksFileAfter, departuresBeforeRestart: departures.map(({ row }) => row) }),
    )
  }

  console.log('§3 the child asks during the stream, before its reply has settled')
  const early = await homeOf('early', true, true)
  await begin(early)
  const { glass, chat } = await phoneIn(early, 'life-early')
  await watch(glass, chat)
  await aTurnAsks(early, glass, chat)
  const open = asksIn(early)[0]
  if (open?.agentId === undefined || open.toolName !== 'Read') throw new Error(`the early Read did not ask: ${j({ open, log: numbered(glass), results: glass.entries().flatMap(f => f.entry.is === 'row' && f.entry.row.type === 'tool_result' ? [f.entry.row.output] : []) })}`)
  const file = join(dirname(transcript(early)), early.session, 'subagents', `agent-${open.agentId}.jsonl`)
  const recorded = (): boolean => existsSync(file) && readFileSync(file, 'utf8').includes(open.toolUseId)
  const beforeWrite = !recorded() && !readFileSync(transcript(early), 'utf8').includes(open.requestId)
  const landed = await untilAsync(recorded, WAIT_MS, 5)
  const onDisk = landed ? Math.ceil(statSync(file).mtimeMs - open.askedAt) : -1
  const entry = await glass.sent(row => row.entry.is === 'ask' && row.entry.id === open.requestId)
  const seenAfter = Date.now() - open.askedAt
  console.log(`early Read: ${onDisk} ms from ask to child write, seen by phone within ${seenAfter} ms`)
  glass.hangUp()
  const reconnected = await phoneIn(early, 'life-after-read')
  const followed = entry !== undefined && await watch(reconnected.glass, reconnected.chat, entry.n)
  const notRepeated = !reconnected.glass.entries().some(row => row.entry.is === 'ask' && row.entry.id === open.requestId)
  if (followed) reconnected.glass.say({ kind: 'answer', op: 'answer-early', chat: reconnected.chat?.id, ask: open.requestId, answer: { outcome: 'allow' } })
  const receipts = () => reconnected.glass.frames.flatMap(frame => frame.kind === 'receipt' && frame.op === 'answer-early' ? [frame.receipt] : [])
  await untilAsync(() => receipts().length > 0, WAIT_MS, 25)
  const answer = receipts()[0]
  const answered = answer?.to === 'answer' && answer.taken
  const departure = answered ? await reconnected.glass.sent(row => row.entry.is === 'settled' && row.entry.ask === open.requestId) : undefined
  check(
    'an early ask shown with its input is still answerable after the same paired phone reconnects after N, without repeating the entry',
    beforeWrite && landed && open.named === true && entry?.entry.is === 'ask' && entry.entry.request.kind === 'tool' && entry.entry.request.agent_id === open.agentId && entry.entry.request.input.file_path === join(early.root, 'read.txt') && followed && notRepeated && answered && departure?.entry.is === 'settled' && departure.entry.by.kind === 'phone' && departure.entry.by.device === 'proof-phone' && departure.entry.answer.outcome === 'allow',
    j({ beforeWrite, landed, followed, notRepeated, answer, log: numbered(reconnected.glass) }),
  )
} finally {
  hangUpEveryPhone()
  for (const at of homes) {
    if (at.daemon !== undefined) {
      const sock = existsSync(join(at.home, 'daemon', 'daemon.json')) ? (JSON.parse(readFileSync(join(at.home, 'daemon', 'daemon.json'), 'utf8')) as { controlSock: string }).controlSock : at.daemon.sock
      await stopGateDaemon({ ...at.daemon, sock })
    }
    await at.fixture.close()
  }
  removeScratch(scratch)
}

console.log(`\nprove-slow-chat-numbers: ${failures === 0 ? 'ALL LAWS HOLD' : `${failures} FAILURE(S)`} in ${((Date.now() - started) / 1000).toFixed(1)} s`)
process.exit(failures === 0 ? 0 : 1)
