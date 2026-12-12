#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { otherEndIsNamedHere } from '../../src/daemon/phone-door/otherEnd.ts'
import { chatNameOf } from '../../src/daemon/phone-door/seam.ts'
import type { Chat } from '../../src/daemon/phone-door/wire/directory.ts'
import { wordsOf, type Entry } from '../../src/daemon/phone-door/wire/session.ts'
import { queueLogRows } from '../../src/engine/tasks/local-agent/launchReceipts.ts'
import { skipProof } from '../lib/captureDriver.ts'
import { ask, startGateDaemon, stopGateDaemon, type GateDaemon } from '../lib/controlGateDaemon.ts'
import { alive, chatsOf, doorPhone, freePort, hangUpEveryPhone, listens, pairedCookie, type DoorPhone, type EntryFrame } from '../lib/doorPhone.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi, type FixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { standInTailscale } from '../lib/standInTailscale.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const HINT =
  'a chat’s log numbers the rows of the session’s transcript in order (src/daemon/phone-door/chat/entries.ts), each ask at the row its runner writes as it raises it and as it leaves (src/daemon/runner/runnerAsks.ts); a chat’s log is one sequence, the same for every watcher and every build of it (DECISION 126)'
const PROTO = 22
const WAIT_MS = 30_000
const NOWHERE = 'http://127.0.0.1:1'
const ASKING = 'WRITE-THE-NOTE-AND-WAIT'
const LINES = ['THE-FIRST-LINE-BEHIND-IT', 'THE-SECOND-LINE-BEHIND-IT', 'THE-THIRD-LINE-BEHIND-IT']

type Reply = { ok?: boolean; error?: string; sessionId?: string; door?: { state: 'open' | 'closed'; setUp?: string } }
type Home = {
  readonly name: string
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

if (!otherEndIsNamedHere()) skipProof('prove-slow-chat-numbers', 'the phone’s door stays closed on this system, because Mercury cannot yet tell here which program is on the other end of a connection; every row of this proof is read by a phone at an open door, and the closed door itself is held by prove-slow-phone-door')

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'chat-numbers-')))
const app = join(scratch, 'app')
const homes: Home[] = []
const started = Date.now()
try {
  mkdirSync(app, { recursive: true })
  writeFileSync(join(app, 'index.html'), '<!doctype html><title>the app</title>')
  const homeOf = async (name: string): Promise<Home> => {
    const root = join(scratch, name)
    const home = join(root, 'home')
    const work = join(root, 'work')
    mkdirSync(work, { recursive: true })
    seedFirstRun(home, [work])
    const port = await freePort()
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ phone: { port, app } }))
    const fixture = await startFixtureApi(
      [
        { kind: 'text', text: 'ok', whenSaid: 'Say ok.' },
        { kind: 'tool_use', name: 'Write', input: { file_path: join(work, 'the-note.txt'), content: 'never\n' }, whenSaid: ASKING },
        ...Array.from({ length: 12 }, (): ScriptedTurn => ({ kind: 'text', text: 'ok' })),
      ],
      { jsonForNonStream: true },
    )
    const made: Home = { name, root, home, work, origin: `http://127.0.0.1:${port}`, port, fixture, daemon: undefined, session: '', cookie: '' }
    homes.push(made)
    return made
  }
  const providersOf = (at: Home): Record<string, string> => ({ ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: at.fixture.url, MERCURY_BOOT_PREFLIGHT: '0', HTTPS_PROXY: NOWHERE, HTTP_PROXY: NOWHERE, NO_PROXY: '127.0.0.1,localhost', ...standInTailscale(at.root).env })
  const plane = (at: Home): { pid: number; controlSock: string } => JSON.parse(readFileSync(join(at.home, 'daemon', 'daemon.json'), 'utf8')) as { pid: number; controlSock: string }
  const verb = (at: Home, frame: Record<string, unknown>): Promise<Reply> => ask(plane(at).controlSock, { proto: PROTO, auth: at.daemon!.key, ...frame }) as Promise<Reply>
  const operationsIn = (at: Home): Array<{ operation: string; uuid?: string }> => {
    const projects = join(at.home, 'projects')
    const file = (existsSync(projects) ? readdirSync(projects) : []).map(project => join(projects, project, `${at.session}.jsonl`)).find(path => existsSync(path))
    return file === undefined ? [] : queueLogRows(readFileSync(file, 'utf8').split('\n'))
  }
  const asksIn = (at: Home): unknown[] => {
    try {
      return (JSON.parse(readFileSync(join(at.home, 'daemon', 'session-asks', `${at.session}.json`), 'utf8')) as { asks: unknown[] }).asks
    } catch {
      return []
    }
  }
  const begin = async (at: Home): Promise<boolean> => {
    at.daemon = await startGateDaemon(at.root, providersOf(at))
    const first = await verb(at, { op: 'sessionDispatch', clientMessageId: randomUUID(), workspaceDir: at.work, prompt: 'Say ok.', by: 'operator' })
    at.session = first.sessionId ?? ''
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
    return untilAsync(() => asksIn(at).length === 1, WAIT_MS, 25)
  }
  const linesWait = async (at: Home, glass: DoorPhone, chat: Chat | undefined): Promise<boolean> => {
    const ids = LINES.map(() => randomUUID())
    LINES.forEach((words, at) => say(glass, chat, words, ids[at]!))
    return untilAsync(() => ids.every(id => operationsIn(at).some(row => row.uuid === id && row.operation === 'enqueue')), WAIT_MS, 25)
  }
  const settled = (glass: DoorPhone): Promise<boolean> => untilAsync(() => glass.entries().filter(frame => frame.entry.is === 'queued' && LINES.some(line => wordsOf(frame.entry.is === 'queued' ? frame.entry.prompt : frame.entry.is === 'prompt' ? frame.entry.prompt : { type: 'prompt', id: '', content: '', sent_at: '' }).endsWith(line))).length === LINES.length && glass.entries().some(frame => frame.entry.is === 'ask'), WAIT_MS, 25)

  console.log('§1 the same chat in two homes: one watched from its first line, one first watched after its lines')
  const watched = await homeOf('watched')
  const later = await homeOf('later')
  const begunWatched = await begin(watched)
  const fromTheStart = await phoneIn(watched, 'life-watched')
  const watchingFromTheStart = await watch(fromTheStart.glass, fromTheStart.chat)
  const askedWatched = await aTurnAsks(watched, fromTheStart.glass, fromTheStart.chat)
  const waitingWatched = await linesWait(watched, fromTheStart.glass, fromTheStart.chat)
  const allSeenWatched = await settled(fromTheStart.glass)
  const begunLater = await begin(later)
  const unwatched = await phoneIn(later, 'life-later')
  const askedLater = await aTurnAsks(later, unwatched.glass, unwatched.chat)
  const waitingLater = await linesWait(later, unwatched.glass, unwatched.chat)
  const neverWatched = unwatched.glass.entries().length === 0
  const watchingLater = await watch(unwatched.glass, unwatched.chat)
  const allSeenLater = await settled(unwatched.glass)
  const inTheWatchedHome = numbered(fromTheStart.glass)
  const inTheLaterHome = numbered(unwatched.glass)
  check(
    'the same chat has the same numbers for every entry whether a phone watched it from its first line or first watched it after its lines: the ask stands where it was raised, before the lines said after it',
    begunWatched && watchingFromTheStart && askedWatched && waitingWatched && allSeenWatched && begunLater && askedLater && waitingLater && neverWatched && watchingLater && allSeenLater && j(inTheWatchedHome) === j(inTheLaterHome),
    j({ begunWatched, watchingFromTheStart, askedWatched, waitingWatched, allSeenWatched, begunLater, askedLater, waitingLater, neverWatched, watchingLater, allSeenLater, inTheWatchedHome, inTheLaterHome }),
  )

  console.log('§2 the watched home’s daemon started again, the chat watched again from where the phone was')
  const held = fromTheStart.glass.entries()
  const heldTo = held.at(-1)?.n ?? 0
  const earlier = plane(watched).pid
  await verb(watched, { op: 'shutdown' })
  const gone = await untilAsync(async () => !alive(earlier) && !(await listens(watched.port)), WAIT_MS, 50)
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
  check(
    'nothing carries an ask across the daemon starting again: the ask that stood leaves, withdrawn, at the row its runner writes as it loses its daemon, and the chat says so after what the phone held',
    leftAfter.includes('settled turn_end deny') && !whole.slice(0, heldTo).some(frame => frame.entry.is === 'settled'),
    j({ leftAfter, asksFileAfter: asksIn(watched) }),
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
