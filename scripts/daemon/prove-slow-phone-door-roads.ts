#!/usr/bin/env bun
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, constants, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { predecessorSockPath } from '../../src/daemon/control/controlSocket.ts'
import { nodeForBuild } from '../../src/daemon/control/daemonBuild.ts'
import { chatNameOf } from '../../src/daemon/phone-door/seam.ts'
import type { Chat, Directory } from '../../src/daemon/phone-door/wire/directory.ts'
import type { MachineFrame } from '../../src/daemon/phone-door/wire/frames.ts'
import { PAIRING_PATH } from '../../src/daemon/phone-door/wire/pairing.ts'
import { wordsOf } from '../../src/daemon/phone-door/wire/session.ts'
import { captureDriverOrExit } from '../lib/captureDriver.ts'
import { ask, askFromChild, DIST, NODE, startGateDaemon, stopGateDaemon, type GateDaemon } from '../lib/controlGateDaemon.ts'
import { largestNoisePng, pictureBlock, picturesAsked } from '../lib/doorMedia.ts'
import { alive, chatsOf, doorPhone, type DoorPhone, freePort, hangUpEveryPhone, listens, writePhoneApp } from '../lib/doorPhone.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { windowHolder, type WindowHolder } from '../lib/heldWindow.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { standInTailscale } from '../lib/standInTailscale.ts'
import { untilAsync } from '../lib/untilAsync.ts'
import { personEnv } from '../lib/windowDrive.ts'

const HINT =
  'the phone’s door on every system Mercury runs on: the daemon keeps it in src/daemon/run/phoneDoor.ts; each connection is judged by src/daemon/phone-door/fence.ts over the process otherEnd.ts names (lsof on macOS, /proc on Linux, tcpPeer of the native pack on Windows); pairing and the Tailscale road are src/daemon/phone-door/away; a chat’s acts and receipts are src/daemon/phone-door/chat/acts.ts; the family’s one door passes between daemons through the record in <first home>/phone-door; another profile’s daemon takes what the keeper passes on for the phone in src/daemon/control/controlGate.ts only when src/daemon/phone-door/keeperDispatch.ts verifiedKeeper names the keeper, which src/platform/processes/operatorCaller.ts finds inside the window that started it (its process job on Windows); after a handover, a chat an earlier daemon of the keeper’s own home still holds is the one src/daemon/control/handover.ts names that daemon the host of, and that daemon takes the phone’s line in src/daemon/control/controlGate.ts'
const PROTO = 22
const WAIT_MS = 30_000
const NOWHERE = 'http://127.0.0.1:1'
const SAY_OK = 'Say ok.'
const KNOCK = 'KNOCK-THE-DOOR'
const LINE_ONE = 'A line said into the first profile.'
const ANSWER_ONE = 'ANSWER-FOR-THE-FIRST-PROFILE'
const LINE_TWO = 'A line said into the second profile.'
const ANSWER_TWO = 'ANSWER-FOR-THE-SECOND-PROFILE'
const BEGUN = 'A chat begun from the phone.'
const ANSWER_BEGUN = 'ANSWER-FOR-THE-CHAT-BEGUN'
const AFTER = 'A line said after the door moved.'
const ANSWER_AFTER = 'ANSWER-AFTER-THE-DOOR-MOVED'
const IN_THE_WINDOW = 'A line typed in the window that starts the keeper.'
const ANSWER_IN_THE_WINDOW = 'ANSWER-IN-THE-WINDOW'
const ONCE_BACK = 'A line said into the first profile once its daemon is back.'
const ANSWER_ONCE_BACK = 'ANSWER-ONCE-THE-FIRST-PROFILE-IS-BACK'
const BEGUN_ONCE_BACK = 'A chat begun in the first profile once its daemon is back.'
const ANSWER_BEGUN_ONCE_BACK = 'ANSWER-FOR-THE-CHAT-BEGUN-ONCE-BACK'
const ASKS_TO_WRITE = 'A line that asks to write a file the phone refuses.'
const NOT_WRITTEN = 'NOT-WRITTEN-AS-THE-PHONE-SAID'
const CHECK_CHILD = 'Check a command running in the window’s session.'
const AT_WORK = 'A line that keeps a chat of the keeper’s daemon at work across its handover.'
const WORK_RELEASED = 'THE-WORK-ACROSS-THE-HANDOVER-IS-RELEASED'
const ANSWER_AT_WORK = 'ANSWER-ONCE-THE-WORK-IS-RELEASED'
const TO_THE_HELD = 'A line said through the successor into the chat the earlier daemon holds.'
const ANSWER_HELD = 'ANSWER-FROM-THE-CHAT-THE-EARLIER-DAEMON-HOLDS'
const TO_THE_SIBLING = 'A line said through the successor into the first profile.'
const ANSWER_SIBLING = 'ANSWER-FROM-THE-FIRST-PROFILE-THROUGH-THE-SUCCESSOR'
const NOT_THE_KEEPER = 'A line sent to the earlier daemon by a process that is not the door’s keeper.'
const PHONE_COMMAND = pathToFileURL(join(import.meta.dir, '..', '..', 'src', 'commands', 'phone', 'phone.tsx')).href

type Kept = { on?: boolean; port?: number | null; host?: { home: string; pid: number } | null }
type Reply = { ok?: boolean; code?: string; error?: string; sessionId?: string; result?: unknown; door?: { state: 'open' | 'closed'; address?: string; reach?: string; setUp?: string; leftBehind?: string[] } }
type Answered = { status: number; body: string }
type Receipt = Extract<MachineFrame, { kind: 'receipt' }>['receipt']

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1800)} — ${HINT}`}`)
}
const j = (value: unknown): string => JSON.stringify(value)

function stageUpdate(home: string) {
  const built = dirname(realpathSync(DIST))
  const runtime = join(home, 'runtime')
  const current = join(runtime, 'current')
  const bundle = join(current, 'mercury.mjs')
  const install = (name: string) => {
    const dir = join(runtime, 'builds', name)
    cpSync(built, dir, { recursive: true, mode: constants.COPYFILE_FICLONE })
    const path = join(dir, 'manifest.json')
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as { buildTree: string; bundleSha256: string }
    if (name === 'next') {
      manifest.buildTree = 'b2b2b2b2b2b2' + manifest.buildTree.slice(12)
      writeFileSync(path, j(manifest))
    }
    writeFileSync(join(dir, 'runtime-manifest.json'), j({ schema: 1, dirty: false, sourceTree: manifest.buildTree, bundleSha256: manifest.bundleSha256 }))
    writeFileSync(join(dir, 'mercury'), '#!/bin/sh\nexec "$(dirname "$0")/../runtime/current/vendor/node/bin/node" "$(dirname "$0")/../runtime/current/mercury.mjs" "$@"\n', { mode: 0o755 })
    return { node: nodeForBuild(dir), script: join(dir, 'mercury.mjs') }
  }
  const earlier = install('earlier')
  const next = install('next')
  mkdirSync(join(home, 'bin'), { recursive: true })
  symlinkSync(join('builds', 'earlier'), current)
  symlinkSync(join('..', 'runtime', 'current', 'mercury'), join(home, 'bin', 'mercury'))
  return { earlier, next, bundle, advance() {
    symlinkSync(join('builds', 'next'), `${current}.new`)
    renameSync(`${current}.new`, current)
  } }
}

const payloadNode = nodeForBuild(dirname(realpathSync(DIST)), NODE)
const python = process.platform === 'win32' ? '' : captureDriverOrExit().python
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'door-roads-')))
const first = join(scratch, 'm')
const homeOf = (id: number): string => (id === 1 ? first : `${first}${id}`)
const rootOf = (id: number): string => join(scratch, `root-${id}`)
const workOf = (id: number): string => join(rootOf(id), 'work')
const forked = join(rootOf(1), 'forked')
const recordPath = join(first, 'phone-door', 'door.json')
const app = join(scratch, 'app')
const knocker = join(scratch, 'knock.cjs')
const knocked = join(scratch, 'knocked.json')
const checkedChild = join(scratch, 'inside.json')
const refusedFile = join(scratch, 'refused-by-the-phone.txt')
const atWork = join(scratch, 'at-work.cjs')
const tailscale = standInTailscale(scratch)
const serveHost = new URL(tailscale.address).host
const daemons = new Map<number, GateDaemon>()
const strangers: net.Server[] = []
const inFlight: net.Socket[] = []
const holders: WindowHolder[] = []
const started = Date.now()

const slashed = (path: string): string => path.replaceAll('\\', '/')
const knocks = (...words: string[]): string => [NODE, knocker, ...words].map(word => `'${slashed(word)}'`).join(' ')
const readOr = <T>(path: string, absent: T): T => {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return absent
  }
}
const kept = (): Kept | null => (existsSync(recordPath) ? (JSON.parse(readFileSync(recordPath, 'utf8')) as Kept) : null)
const pidOf = (id: number): number => (JSON.parse(readFileSync(join(homeOf(id), 'daemon', 'daemon.json'), 'utf8')) as { pid: number }).pid
const keeperOf = (): number | undefined => [...daemons.keys()].find(id => kept()?.host?.pid === pidOf(id))
const holdersOf = (words: string): string[] =>
  [1, 2].flatMap(id => {
    const projects = join(homeOf(id), 'projects')
    return (existsSync(projects) ? readdirSync(projects, { withFileTypes: true }) : [])
      .filter(entry => entry.isDirectory())
      .flatMap(entry => readdirSync(join(projects, entry.name)).filter(name => name.endsWith('.jsonl') && readFileSync(join(projects, entry.name, name), 'utf8').includes(words)).map(name => `${id}:${name.slice(0, -'.jsonl'.length)}`))
  })
const heldFor = (session: string) =>
  Object.values(readOr<{ workers?: Record<string, { sessionId?: string; endedAt?: number; phoneHold?: { pid: number; letGo?: string } }> }>(join(first, 'daemon', 'concourse-workers.json'), {}).workers ?? {}).find(rec => rec.sessionId === session && rec.endedAt === undefined)?.phoneHold
const asksIn = (session: string): number => readOr<{ asks?: unknown[] }>(join(first, 'daemon', 'session-asks', `${session}.json`), {}).asks?.length ?? 0
const verb = (id: number, frame: Record<string, unknown>): Promise<Reply> => {
  const daemon = daemons.get(id)!
  return ask(daemon.sock, { proto: PROTO, auth: daemon.key, ...frame }) as Promise<Reply>
}
const door = (id: number, what: 'open' | 'close' | 'state' | 'pair'): Promise<Reply> => verb(id, { op: 'phone-door', do: what, ...(what === 'open' ? { agreed: true } : {}) })
const line = (id: number, prompt: string, targetSessionId?: string, workspaceDir = workOf(id)): Promise<Reply> => verb(id, { op: 'sessionDispatch', clientMessageId: randomUUID(), workspaceDir, prompt, by: 'operator', ...(targetSessionId === undefined ? {} : { targetSessionId }) })
const typed = (id: number, word: string): string => {
  const ran = spawnSync(process.execPath, ['-e', `const phone = await import(${j(PHONE_COMMAND)}); console.log(String(await phone.phoneAnswer(${j(word)})))`], {
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('MERCURY_'))), HOME: rootOf(id), MERCURY_CONFIG_DIR: homeOf(id), ...tailscale.env },
    encoding: 'utf8',
    timeout: 60_000,
  })
  return ran.status === 0 ? ran.stdout.trim() : `exit ${ran.status}: ${ran.stderr.slice(-600)}`
}

let port = 0
const local = (): string => `http://127.0.0.1:${port}`
const answered = async (asked: Promise<Response>): Promise<Answered> => {
  try {
    const answer = await asked
    return { status: answer.status, body: await answer.text() }
  } catch (error) {
    return { status: 0, body: String(error) }
  }
}
const onLocal = (init: RequestInit = {}): Promise<Answered> => answered(fetch(local() + PAIRING_PATH, { ...init, keepalive: false, headers: { Connection: 'close', ...(init.headers ?? {}) } }))
const onServe = (init: RequestInit = {}): Promise<Answered> =>
  answered(fetch(local() + PAIRING_PATH, { ...init, keepalive: false, headers: { Host: serveHost, Origin: tailscale.address, Connection: 'close', 'Content-Type': 'application/json', ...(init.headers ?? {}) } }))

const pocket = (life: string): DoorPhone => {
  const glass = doorPhone(local(), '', tailscale.address)
  glass.say({ kind: 'hello', wire: 1, device: 'pocket-phone', life })
  return glass
}
const directoryOf = (glass: DoorPhone): Directory | undefined => glass.frames.findLast((frame): frame is Extract<MachineFrame, { kind: 'directory' }> => frame.kind === 'directory')?.directory
const chatIn = async (glass: DoorPhone, profile: number, session: string): Promise<Chat | undefined> => {
  const found = (): Chat | undefined => chatsOf(directoryOf(glass)).find(chat => chatNameOf(chat.id)?.profile === profile && chatNameOf(chat.id)?.session === session)
  await untilAsync(() => found() !== undefined, WAIT_MS, 25)
  return found()
}
const receiptOf = async (glass: DoorPhone, op: string): Promise<Receipt | undefined> => {
  const found = (): Receipt | undefined => glass.frames.find((frame): frame is Extract<MachineFrame, { kind: 'receipt' }> => frame.kind === 'receipt' && frame.op === op)?.receipt
  await untilAsync(() => found() !== undefined, WAIT_MS, 25)
  return found()
}
const timed = async (glass: DoorPhone, frame: { op: string } & Record<string, unknown>): Promise<{ receipt?: Receipt; ms: number }> => {
  const from = glass.frames.length
  const at = performance.now()
  glass.say(frame)
  const index = (): number => glass.frames.findIndex((heard, n) => n >= from && heard.kind === 'receipt' && heard.op === frame.op)
  await untilAsync(() => index() >= 0, WAIT_MS, 25)
  const position = index()
  const found = glass.frames[position]
  return found?.kind === 'receipt' ? { receipt: found.receipt, ms: Math.round(glass.heardAt[position]! - at) } : { ms: Number.NaN }
}
const promptOf = (content: string | Array<{ type: 'text'; text: string } | ReturnType<typeof pictureBlock>>, id: string = randomUUID()) => ({ type: 'prompt', id, content, sent_at: new Date().toISOString() })
const says = (glass: DoorPhone, chat: Chat | undefined, words: string, id: string = randomUUID(), op = `say-${id}`): string => {
  glass.say({ kind: 'say', op, chat: chat?.id, prompt: promptOf(words, id) })
  return op
}
const told = (glass: DoorPhone, text: string): Promise<unknown> => glass.sent(frame => frame.entry.is === 'row' && frame.entry.row.type === 'text' && frame.entry.row.text.includes(text))
const promptsOf = (glass: DoorPhone, words: string): number => glass.entries().filter(frame => frame.entry.is === 'prompt' && wordsOf(frame.entry.prompt).endsWith(words)).length

try {
  const observe = net.createServer()
  strangers.push(observe)
  await new Promise<void>(ready => observe.listen(0, '127.0.0.1', () => ready()))
  const observedPort = (observe.address() as net.AddressInfo).port
  const work = net.createServer(socket => {
    socket.on('error', () => undefined)
    inFlight.push(socket)
  })
  strangers.push(work)
  await new Promise<void>(ready => work.listen(0, '127.0.0.1', () => ready()))
  writeFileSync(atWork, `require('node:net').connect(${(work.address() as net.AddressInfo).port}, '127.0.0.1').once('close', () => console.log(${j(WORK_RELEASED)})).on('error', () => undefined)\n`)
  port = await freePort()
  writePhoneApp(app)
  writeFileSync(
    knocker,
    `const fs = require('node:fs'), http = require('node:http')
const [out] = process.argv.slice(2)
const read = options => new Promise(done => {
  const asked = http.request({ host: '127.0.0.1', port: ${port}, ...options }, answer => {
    let body = ''
    answer.setEncoding('utf8').on('data', text => { body += text }).on('end', () => done({ status: answer.statusCode, body }))
  })
  asked.on('upgrade', (answer, socket) => { socket.destroy(); done({ status: answer.statusCode, body: 'upgraded' }) })
  asked.on('error', error => done({ status: 0, body: String(error) }))
  asked.end()
})
;(async () => {
  const list = await read({ path: ${j(PAIRING_PATH)} })
  const socket = await read({ path: '/door', headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'ZG9vci1rbm9jay1rbm9jaw==', Origin: 'http://127.0.0.1:${port}' } })
  if (process.argv[3]) await new Promise(done => require('node:net').connect(${observedPort}, '127.0.0.1').once('close', done).on('error', done))
  fs.writeFileSync(out, JSON.stringify({ pid: process.pid, list, socket }))
  console.log('KNOCKED')
})()
`,
  )
  mkdirSync(forked, { recursive: true })
  for (const words of [['init', '-q'], ['-c', 'user.name=proof', '-c', 'user.email=proof@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'first']]) spawnSync('git', words, { cwd: forked })
  for (const id of [1, 2]) {
    mkdirSync(workOf(id), { recursive: true })
    seedFirstRun(homeOf(id), id === 1 ? [workOf(id), forked] : [workOf(id)])
    writeFileSync(join(homeOf(id), 'settings.json'), j({ guardrails: { allow: ['Bash'] }, phone: { port, app } }))
  }
  writeFileSync(join(first, 'profiles.json'), j({ profiles: [{ id: 2 }] }))
  const fixture = await startFixtureApi(
    [
      { kind: 'tool_use', name: 'Bash', input: { command: [NODE, atWork].map(word => `'${slashed(word)}'`).join(' '), description: 'keep working across the handover', timeout: 120_000 }, whenSaid: AT_WORK },
      { kind: 'text', text: ANSWER_HELD, whenSaid: TO_THE_HELD },
      { kind: 'text', text: ANSWER_AT_WORK, whenBody: WORK_RELEASED },
      { kind: 'text', text: ANSWER_SIBLING, whenSaid: TO_THE_SIBLING },
      { kind: 'text', text: 'ok', whenSaid: SAY_OK },
      { kind: 'tool_use', name: 'Bash', input: { command: knocks(knocked), description: 'knock', timeout: 60_000 }, whenSaid: KNOCK },
      { kind: 'text', text: 'done', whenBody: 'KNOCKED' },
      { kind: 'text', text: ANSWER_ONE, whenSaid: LINE_ONE },
      { kind: 'text', text: ANSWER_TWO, whenSaid: LINE_TWO },
      { kind: 'text', text: ANSWER_BEGUN, whenBody: BEGUN },
      { kind: 'text', text: ANSWER_AFTER, whenSaid: AFTER },
      { kind: 'text', text: ANSWER_IN_THE_WINDOW, whenBody: IN_THE_WINDOW },
      { kind: 'text', text: ANSWER_ONCE_BACK, whenSaid: ONCE_BACK },
      { kind: 'text', text: ANSWER_BEGUN_ONCE_BACK, whenBody: BEGUN_ONCE_BACK },
      { kind: 'tool_use', name: 'Write', input: { file_path: refusedFile, content: 'never\n' }, whenSaid: ASKS_TO_WRITE },
      { kind: 'text', text: NOT_WRITTEN, whenSaid: ASKS_TO_WRITE },
      { kind: 'tool_use', name: 'Bash', input: { command: knocks(checkedChild, 'observe'), description: 'check the session child', timeout: 60_000 }, whenSaid: CHECK_CHILD },
      { kind: 'text', text: 'done', whenBody: 'KNOCKED' },
      ...Array.from({ length: 24 }, (): ScriptedTurn => ({ kind: 'text', text: 'ok' })),
    ],
    { jsonForNonStream: true },
  )
  const env = { ...tailscale.env, ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: fixture.url, HTTPS_PROXY: NOWHERE, HTTP_PROXY: NOWHERE, NO_PROXY: '127.0.0.1,localhost', MERCURY_BOOT_PREFLIGHT: '0' }
  const start = async (id: number, extra: Record<string, string> = {}, node = payloadNode, bundle = DIST): Promise<void> => void daemons.set(id, await startGateDaemon(rootOf(id), { ...env, ...extra }, homeOf(id), node, bundle))
  const stop = async (id: number): Promise<void> => {
    const made = daemons.get(id)
    daemons.delete(id)
    if (made !== undefined) await stopGateDaemon(made)
  }
  const attached = (id: number): GateDaemon => {
    const dir = join(homeOf(id), 'daemon')
    return { home: homeOf(id), cwd: workOf(id), env, key: existsSync(join(dir, 'control.key')) ? readFileSync(join(dir, 'control.key'), 'utf8').trim() : '', sock: readOr<{ controlSock?: string }>(join(dir, 'daemon.json'), {}).controlSock ?? '' }
  }
  const windowEnv = (): NodeJS.ProcessEnv => personEnv(homeOf(2), { HOME: rootOf(2), USERPROFILE: rootOf(2), ...env })
  if (process.platform === 'win32') {
    const { resolveTerminalProfile } = await import('../../src/screen/renderer/terminal-session/terminalProfile.ts')
    const config = join(homeOf(2), '.mercury.json')
    writeFileSync(config, j({ ...readOr<Record<string, unknown>>(config, {}), terminalChecksContinued: { [resolveTerminalProfile({ env: windowEnv(), platform: 'win32', isTTY: true, syncOutput: false, modernWindowsHost: false }).kind]: true } }))
  }

  console.log('§1 the door is turned on in profile 1, with a stand-in for Tailscale')
  await start(1)
  const begun = await line(1, SAY_OK)
  const sessionOne = begun.sessionId ?? ''
  const opened = await door(1, 'open')
  const published = existsSync(tailscale.proxy) ? (JSON.parse(readFileSync(tailscale.proxy, 'utf8')) as { TCP?: Record<string, { TCPForward?: string; TerminateTLS?: string }> }).TCP?.['443'] : undefined
  check(
    'the daemon opens the door on its port of this computer, asks Tailscale to forward its private address there with TLS ended by Tailscale, and names itself in the family’s record as the door’s keeper',
    begun.ok === true && opened.door?.state === 'open' && opened.door.address === local() && opened.door.reach === tailscale.address && (await listens(port)) && published?.TCPForward === `127.0.0.1:${port}` && published.TerminateTLS === serveHost && kept()?.on === true && kept()?.host?.pid === pidOf(1),
    j({ begun, opened, published, kept: kept(), asked: tailscale.asked() }),
  )

  console.log('§2 who is on the other end of a connection')
  const outside = await onLocal()
  check('this proof, a process outside every Mercury session, is taken at the local address and asked to pair', outside.status === 401 && outside.body.includes('"pair"'), j(outside))
  const knock = await line(1, KNOCK, sessionOne)
  await untilAsync(() => existsSync(knocked), WAIT_MS, 50)
  const inside = existsSync(knocked) ? (JSON.parse(readFileSync(knocked, 'utf8')) as { list: Answered; socket: Answered }) : undefined
  console.log(`  the door answered the session’s own shell: ${inside?.list.body.trim() ?? 'nothing'}`)
  check(
    'a command the session itself runs asks for the list and is refused as a process that cannot be the operator, with what to do instead',
    knock.ok === true && inside?.list.status === 403 && inside.list.body.includes('acts for the operator') && inside.list.body.includes('Open the door’s address in a browser of your own or on your phone'),
    j({ knock, inside }),
  )
  check('the same command asks for the socket with the door’s own origin and is refused the same way', inside?.socket.status === 403 && inside.socket.body.includes('acts for the operator'), j(inside))

  console.log('§3 pairing')
  tailscale.present('one')
  const code = new URLSearchParams(new URL(opened.door?.setUp ?? local()).hash.slice(1)).get('pair') ?? ''
  const unknown = await onServe()
  const wrong = await onServe({ method: 'POST', body: j({ device: 'pocket-phone', code: 'WRONGCODE000' }) })
  const paired = await onServe({ method: 'POST', body: j({ device: 'pocket-phone', code }) })
  const again = await onServe()
  check(
    'a device Tailscale names on the private address is asked for the code, a wrong code pairs nothing, the code pairs it once, and from then on it is let in with no code and no cookie',
    code !== '' && unknown.status === 401 && wrong.status === 401 && paired.status === 204 && again.status === 200 && again.body.includes('pocket-phone'),
    j({ code: code !== '', unknown, wrong, paired, again, whois: tailscale.peers() }),
  )
  const spent = await onServe({ method: 'POST', body: j({ device: 'another-phone', code }) })
  tailscale.present('guest')
  const guest = await onServe()
  tailscale.present('one')
  check('the code is spent, and a device of another Tailscale account is told the address is for the owner’s devices', spent.status !== 204 && guest.status === 403 && guest.body.includes('same Tailscale account'), j({ spent, guest }))
  const listedPhones = ((await verb(1, { op: 'phone-door', do: 'act', name: 'phones', params: {} })).result as { phones?: Array<{ name: string; by: string }> } | undefined)?.phones ?? []
  check('the operator’s list holds the one phone, by its Tailscale name', listedPhones.length === 1 && listedPhones[0]!.name === 'phone-one' && listedPhones[0]!.by === 'tailscale', j(listedPhones))

  console.log('§4 what the door serves at a path')
  const phonesFile = join(first, 'phone-door', 'away', 'phones.json')
  const at = (path: string): Promise<Answered> => answered(fetch(local() + path, { keepalive: false, headers: { Connection: 'close' } }))
  tailscale.present('none')
  const page = await at('/install.html')
  const climbs = ['/..%2Faway%2Fphones.json', '/..%5Caway%5Cphones.json', `/${encodeURIComponent(phonesFile)}`, '/NUL', '/CON.html']
  const climbed: Answered[] = []
  for (const path of climbs) climbed.push(await at(path))
  tailscale.present('one')
  check(
    'the set-up page is served at the local address, and no path leaves the app’s folder for the file that holds the paired phones: not with .., not with the other slash, not as a whole path, nor is a device’s name a file of the app',
    existsSync(phonesFile) && page.status === 200 && page.body.includes('setup') && climbed.every(answer => answer.status === 404 && !answer.body.includes('pocket-phone')),
    j({ kept: existsSync(phonesFile), page, climbed: climbed.map((answer, index) => ({ path: climbs[index], ...answer, body: answer.body.slice(0, 160) })) }),
  )

  console.log('§5 a chat through the door, and what each act is answered')
  const glass = pocket('life-1')
  const chatOne = await chatIn(glass, 1, sessionOne)
  if (chatOne !== undefined) glass.say({ kind: 'watch', chat: chatOne.id, after: 0 })
  const lineId = randomUUID()
  const firstSay = await receiptOf(glass, says(glass, chatOne, LINE_ONE, lineId))
  const heardOne = (await told(glass, ANSWER_ONE)) !== undefined
  check(
    'the phone is welcomed and sent the list, a line it says into a chat is answered as accepted, and the chat’s log brings the line and the reply',
    glass.frames.some(frame => frame.kind === 'welcome') && chatOne !== undefined && firstSay?.to === 'say' && firstSay.result.accepted === true && heardOne && promptsOf(glass, LINE_ONE) === 1,
    j({ kinds: glass.frames.map(frame => frame.kind), firstSay, heardOne }),
  )
  const secondSay = await receiptOf(glass, says(glass, chatOne, LINE_ONE, lineId, 'say-again'))
  check('the same line sent again is answered as a duplicate and is not said twice', secondSay?.to === 'say' && secondSay.result.accepted === false && promptsOf(glass, LINE_ONE) === 1, j({ secondSay, prompts: promptsOf(glass, LINE_ONE) }))
  const firstThere = await line(1, SAY_OK, undefined, forked)
  const chatThere = await chatIn(glass, 1, firstThere.sessionId ?? '')
  const folder = directoryOf(glass)?.profiles.find(profile => profile.id === '1')?.folders.find(listed => listed.chats.some(chat => chat.id === chatThere?.id))
  glass.say({ kind: 'start', op: 'start-1', profile: '1', folder: folder?.id, prompt: promptOf(BEGUN) })
  const startReceipt = await receiptOf(glass, 'start-1')
  const begunChat = startReceipt?.to === 'start' ? startReceipt.chat : undefined
  const begunListed = await untilAsync(() => chatsOf(directoryOf(glass)).some(chat => chat.id === begunChat), WAIT_MS, 25)
  if (begunChat !== undefined) glass.say({ kind: 'watch', chat: begunChat, after: 0 })
  const heardBegun = (await told(glass, ANSWER_BEGUN)) !== undefined
  check('a chat begun from the phone in a folder that holds one already is answered with the chat it became, the list holds it, and its reply is read', firstThere.ok === true && folder !== undefined && begunChat !== undefined && begunChat !== chatThere?.id && begunListed && heardBegun, j({ firstThere: firstThere.ok, folder: folder?.id, startReceipt, begunListed, heardBegun, log: glass.entries().filter(frame => frame.chat === begunChat).map(frame => (frame.entry.is === 'row' ? `${frame.n} row ${frame.entry.row.type}${frame.entry.row.type === 'text' ? ` ${frame.entry.row.text}` : ''}` : `${frame.n} ${frame.entry.is}`)) }))

  console.log('§6 a second profile behind the same door')
  await start(2)
  const begunTwo = await line(2, SAY_OK)
  const sessionTwo = begunTwo.sessionId ?? ''
  const chatTwo = await chatIn(glass, 2, sessionTwo)
  const stoodBy = await door(2, 'state')
  check(
    'profile 2’s daemon starts beside the keeper and leaves it the door, and the phone’s list holds both profiles with their chats',
    begunTwo.ok === true && chatTwo !== undefined && keeperOf() === 1 && stoodBy.ok === false && (stoodBy.error ?? '').includes('kept by profile 1’s Mercury daemon') && (directoryOf(glass)?.profiles.map(profile => profile.id).join() ?? '') === '1,2',
    j({ begunTwo, stoodBy, kept: kept(), profiles: directoryOf(glass)?.profiles.map(profile => profile.id) }),
  )
  if (chatTwo !== undefined) glass.say({ kind: 'watch', chat: chatTwo.id, after: 0 })
  const sayTwo = await receiptOf(glass, says(glass, chatTwo, LINE_TWO))
  const heardTwo = (await told(glass, ANSWER_TWO)) !== undefined
  check('a line said into a chat of profile 2 is accepted through profile 1’s door and answered by profile 2’s session', sayTwo?.to === 'say' && sayTwo.result.accepted === true && heardTwo, j({ sayTwo, heardTwo }))
  const typedInTwo = typed(2, '')
  check('/phone typed in a window of profile 2 says where the one door stands', typedInTwo.startsWith(`The phone’s door is on: Tailscale publishes ${tailscale.address}`) && typedInTwo.includes('Paired: phone-one'), typedInTwo)

  console.log('§7 the daemon that keeps the door ends, and the phone comes back')
  const headBefore = glass.entries().filter(frame => frame.chat === chatTwo?.id).reduce((most, frame) => Math.max(most, frame.n), 0)
  const publishedBefore = tailscale.asked().filter(call => call.startsWith('serve --bg')).length
  const before = pidOf(1)
  await stop(1)
  const moved = await untilAsync(async () => !alive(before) && keeperOf() === 2 && (await listens(port)), WAIT_MS, 25)
  check('the daemon of profile 2 takes the door by itself, on the same port, and names itself in the record', moved, j({ kept: kept(), listens: await listens(port) }))
  const back = await onServe()
  check(
    'the phone is let in again with no code, and Tailscale is asked to publish nothing more',
    back.status === 200 && back.body.includes('pocket-phone') && tailscale.asked().filter(call => call.startsWith('serve --bg')).length === publishedBefore,
    j({ back, asked: tailscale.asked() }),
  )
  const returned = pocket('life-2')
  const chatTwoAgain = await chatIn(returned, 2, sessionTwo)
  const chatOneAgain = await chatIn(returned, 1, sessionOne)
  if (chatTwoAgain !== undefined) returned.say({ kind: 'watch', chat: chatTwoAgain.id, after: headBefore })
  const sayAfter = await receiptOf(returned, says(returned, chatTwoAgain, AFTER))
  const heardAfter = (await told(returned, ANSWER_AFTER)) !== undefined
  const reread = returned.entries().filter(frame => frame.chat === chatTwoAgain?.id && frame.n <= headBefore).length
  check(
    'on a new connection the list still holds both profiles’ chats under the names they had, and the chat it watched goes on after the last line it had been sent, with none sent twice',
    chatTwoAgain?.id === chatTwo?.id && chatOneAgain?.id === chatOne?.id && sayAfter?.to === 'say' && sayAfter.result.accepted === true && heardAfter && headBefore > 0 && reread === 0,
    j({ ids: [chatTwo?.id, chatTwoAgain?.id, chatOne?.id, chatOneAgain?.id], sayAfter, heardAfter, headBefore, reread }),
  )
  const sayToTheStopped = await receiptOf(returned, says(returned, chatOneAgain, 'A line for a profile whose daemon is not running.'))
  check(
    'a line for a chat of profile 1, whose daemon no longer runs, is answered as not delivered, in words that name the profile',
    sayToTheStopped?.to === 'not_delivered' && sayToTheStopped.words.includes('Profile 1'),
    j(sayToTheStopped),
  )

  console.log('§7b a window of profile 2 starts the daemon that keeps the door, profile 1’s daemon starts again beside it, and the phone acts in profile 1')
  await stop(2)
  const update = process.platform === 'win32' || payloadNode === NODE ? null : stageUpdate(first)
  const windows = windowHolder({ home: homeOf(2), command: update ? [update.earlier.node, update.bundle] : [payloadNode, DIST], python, env: windowEnv })
  holders.push(windows)
  const keeperWindow = await windows.open(workOf(2), IN_THE_WINDOW)
  const launched = () => readOr<{ pid?: number; ownerPid?: number | null }>(join(homeOf(2), 'daemon', 'daemon.json'), {})
  const keeps = keeperWindow !== null && (await untilAsync(async () => launched().ownerPid === keeperWindow.pid && kept()?.host?.pid === launched().pid && (await listens(port)), WAIT_MS, 25))
  const windowSession = keeps && (await untilAsync(() => holdersOf(ANSWER_IN_THE_WINDOW).length > 0, WAIT_MS, 25)) ? holdersOf(ANSWER_IN_THE_WINDOW).find(holder => holder.startsWith('2:'))?.slice(2) : undefined
  if (!keeps || !keeperWindow) throw new Error(`the window did not take the door: ${j({ window: keeperWindow?.pid, daemon: launched(), host: kept()?.host })}`)
  daemons.set(2, attached(2))
  if (process.platform === 'win32') {
    const { sessionJobsHolding, sessionOfJob } = await import('../../src/platform/processes/sessionJob.ts')
    const jobs = sessionJobsHolding(pidOf(2), undefined, [homeOf(2)])
    check('the keeper runs in the live window’s Windows process job', 'names' in jobs && jobs.names.some(name => sessionOfJob(name) === keeperWindow.pid), 'reason' in jobs ? jobs.reason : j({ jobs: jobs.names.length }))
  }
  const keeperReads = join(scratch, 'keeper-reads')
  const measure = join(scratch, 'count-keeper.cjs')
  if (process.platform === 'win32') {
    const query = `ProcessId=${pidOf(2)}").CommandLine`
    writeFileSync(measure, `require('node:diagnostics_channel').subscribe('child_process', ({ process: child }) => {
  child.once('spawn', () => {
    const command = child.spawnargs.at(-1) ?? ''
    const kind = command.endsWith(${j(query)}) ? 'k' : command.includes('Get-CimInstance') && command.includes('ParentProcessId=${keeperWindow.pid}') ? 'm' : ''
    if (kind) require('node:fs').appendFileSync(${j(keeperReads)} + process.pid, kind)
  })
})
`)
  }
  const counting: Record<string, string> = process.platform === 'win32' ? { NODE_OPTIONS: `--import=${pathToFileURL(measure).href}` } : {}
  update?.advance()
  await start(1, counting, update?.next.node, update?.next.script)
  check(
    'a window of profile 2, opened while no daemon of the family runs, starts profile 2’s daemon, which names that window as its owner, takes the door by itself and answers the window’s line; profile 1’s daemon then starts again beside it and leaves it the door',
    keeps && windowSession !== undefined && kept()?.host?.pid === launched().pid,
    j({ window: keeperWindow?.pid ?? null, daemon: launched(), kept: kept(), windowSession: windowSession ?? null }),
  )
  const phone = pocket('life-3')
  const chatBack = await chatIn(phone, 1, sessionOne)
  if (chatBack !== undefined) phone.say({ kind: 'watch', chat: chatBack.id, after: 0 })
  const lineBack = { kind: 'say', op: `say-${randomUUID()}`, chat: chatBack?.id, prompt: promptOf(ONCE_BACK) }
  const saidBack = await timed(phone, lineBack)
  const heardBack = saidBack.receipt?.to === 'say' && saidBack.receipt.result.accepted && (await told(phone, ANSWER_ONCE_BACK)) !== undefined
  if (update) {
    const recorded = (id: number) => readOr<{ script?: string }>(join(homeOf(id), 'daemon', 'daemon.json'), {}).script
    check('after runtime/current moves, the keeper a window launched through it still delivers a paired line exactly once to a profile on the next build',
      realpathSync(update.bundle) === update.next.script && recorded(2) === update.earlier.script && recorded(1) === update.next.script && keeperOf() === 2 && saidBack.receipt?.to === 'say' && saidBack.receipt.result.accepted === true && heardBack && promptsOf(phone, ONCE_BACK) === 1,
      j({ saidBack, heardBack, copies: promptsOf(phone, ONCE_BACK), keeper: recorded(2), receiver: recorded(1) }))
  }
  check(
    `the first line the phone says to profile 1 once its daemon is back reaches it through the keeper that window started: accepted ${saidBack.ms} ms after it was sent, taken once and only in that chat’s transcript in profile 1, and its answer reaches the phone`,
    heardBack && promptsOf(phone, ONCE_BACK) === 1 && j(holdersOf(ONCE_BACK)) === j([`1:${sessionOne}`]),
    j({ saidBack, heardBack, holders: holdersOf(ONCE_BACK) }),
  )
  const saidAgain = await timed(phone, lineBack)
  check(
    `the same line sent again, identical, is answered as said before ${saidAgain.ms} ms after it was sent, and is taken no second time`,
    saidAgain.receipt?.to === 'say' && saidAgain.receipt.result.accepted === false && saidAgain.receipt.result.reason === 'duplicate' && promptsOf(phone, ONCE_BACK) === 1 && j(holdersOf(ONCE_BACK)) === j([`1:${sessionOne}`]),
    j({ saidAgain, prompts: promptsOf(phone, ONCE_BACK), holders: holdersOf(ONCE_BACK) }),
  )
  const forkedFolder = directoryOf(phone)?.profiles.find(profile => profile.id === '1')?.folders.find(listed => listed.chats.some(chat => chat.id === chatThere?.id))?.id
  const beginBack = { kind: 'start', op: `start-${randomUUID()}`, profile: '1', folder: forkedFolder, prompt: promptOf(BEGUN_ONCE_BACK) }
  const begunBack = await timed(phone, beginBack)
  const chatBegunBack = begunBack.receipt?.to === 'start' ? begunBack.receipt.chat : undefined
  if (chatBegunBack !== undefined) phone.say({ kind: 'watch', chat: chatBegunBack, after: 0 })
  const heardBegunBack = chatBegunBack !== undefined && (await told(phone, ANSWER_BEGUN_ONCE_BACK)) !== undefined
  const begunAgain = await timed(phone, beginBack)
  const nameBack = chatBegunBack === undefined ? null : chatNameOf(chatBegunBack)
  check(
    `a chat the phone begins in profile 1’s folder that holds chats already is begun there once: named ${begunBack.ms} ms after it was sent, its first line taken once and only in its own transcript, and its answer read; sent again identical, it names the same chat ${begunAgain.ms} ms after, and no second chat is begun`,
    nameBack?.profile === 1 && heardBegunBack && promptsOf(phone, BEGUN_ONCE_BACK) === 1 && begunAgain.receipt?.to === 'start' && begunAgain.receipt.chat === chatBegunBack && j(holdersOf(BEGUN_ONCE_BACK)) === j([`1:${nameBack.session}`]),
    j({ folder: forkedFolder ?? null, begunBack, begunAgain, holders: holdersOf(BEGUN_ONCE_BACK) }),
  )
  const watchedThrough = phone.entries().filter(frame => frame.chat === chatBack?.id).at(-1)?.n ?? 0
  if (chatBack !== undefined) phone.say({ kind: 'watch', chat: chatBack.id, after: watchedThrough })
  const asking = { kind: 'say', op: `say-${randomUUID()}`, chat: chatBack?.id, prompt: promptOf(ASKS_TO_WRITE) }
  const askedBack = await timed(phone, asking)
  const askFrame = askedBack.receipt?.to === 'say' && askedBack.receipt.result.accepted ? await phone.sent(frame => frame.chat === chatBack?.id && frame.n > watchedThrough && frame.entry.is === 'ask') : undefined
  const standing = askFrame?.entry.is === 'ask' ? askFrame.entry : undefined
  const waits = standing !== undefined && (await untilAsync(() => asksIn(sessionOne) === 1 && heldFor(sessionOne)?.pid === pidOf(1), WAIT_MS, 25))
  check(
    `a line that makes that chat ask to write a file is accepted ${askedBack.ms} ms after it was sent, and the ask reaches the phone and waits for it: profile 1’s daemon holds the chat for the phone, the ask stands, and nothing is written`,
    standing?.request.kind === 'tool' && standing.request.tool_name === 'Write' && standing.request.input.file_path === refusedFile && waits && heldFor(sessionOne)?.letGo === undefined && !existsSync(refusedFile),
    j({ askedBack, ask: standing?.request ?? null, hold: heldFor(sessionOne) ?? null, asks: asksIn(sessionOne) }),
  )
  const waiting = { kind: 'say', op: `say-${randomUUID()}`, chat: chatBack?.id, prompt: promptOf('A line to take back while the chat waits for the phone.') }
  const live = waits ? await timed(phone, waiting) : undefined
  const queued = live?.receipt?.to === 'say' && live.receipt.result.accepted && (await untilAsync(() => phone.entries().some(frame => frame.chat === chatBack?.id && frame.entry.is === 'queued' && frame.entry.prompt.id === waiting.prompt.id), WAIT_MS, 25))
  const takenBack = queued ? await timed(phone, { kind: 'withdraw', op: `withdraw-${randomUUID()}`, chat: chatBack?.id, id: waiting.prompt.id }) : undefined
  check(
    `while the ask stands a line to the live runner queues (${live?.ms ?? 'no receipt'} ms) and the phone takes it back (${takenBack?.ms ?? 'no receipt'} ms)`,
    queued && takenBack?.receipt?.to === 'withdraw' && takenBack.receipt.result.withdrawn && takenBack.receipt.result.text === waiting.prompt.content && asksIn(sessionOne) === 1 && !existsSync(refusedFile),
    j({ live, queued, takenBack, asks: asksIn(sessionOne) }),
  )
  const denied = standing === undefined ? undefined : await timed(phone, { kind: 'answer', op: `answer-${randomUUID()}`, chat: chatBack?.id, ask: standing.id, answer: { outcome: 'deny' } })
  const wentOn = denied?.receipt?.to === 'answer' && denied.receipt.taken && (await told(phone, NOT_WRITTEN)) !== undefined
  const settledBy = phone.entries().flatMap(frame => (frame.entry.is === 'settled' && frame.entry.ask === standing?.id ? [frame.entry.by] : []))
  const byThisPhone = settledBy[0]
  check(
    `the phone denies it, and the answer is taken (${denied ? `${denied.ms} ms` : 'no ask received'}): the ask is settled once and by this phone, the turn goes on, and nothing is written`,
    wentOn && settledBy.length === 1 && byThisPhone?.kind === 'phone' && byThisPhone.device === 'pocket-phone' && !existsSync(refusedFile),
    j({ denied: denied ?? null, settledBy, wentOn }),
  )
  if (process.platform === 'win32') {
    const path = keeperReads + pidOf(1)
    const seen = existsSync(path) ? readFileSync(path, 'utf8') : ''
    const reads = [...seen].filter(kind => kind === 'k').length
    const queries = [...seen].filter(kind => kind === 'm').length
    check(`the receiving daemon asked Windows for the keeper’s own command line once across those sends and actions (reads: ${reads})`, reads === 1)
    check(`while the window that started the keeper is on record its job needs no process-list query (queries: ${queries})`, queries === 0 && alive(keeperWindow.pid))
  }
  process.env.MERCURY_CONFIG_DIR = first
  const { holdersOfOtherEnd } = await import('../../src/daemon/phone-door/otherEnd.ts')
  const { gateControlRequest } = await import('../../src/daemon/control/controlGate.ts')
  let refusedPid: number | undefined
  observe.on('connection', socket => {
    socket.on('error', () => undefined)
    const controlKey = randomUUID()
    void holdersOfOtherEnd(observedPort, socket.remotePort ?? 0).then(async found => {
      if (!('holders' in found) || found.holders.length !== 1) return
      const gate = { startedAt: Date.now(), controlKey, runnerOf: () => undefined, serviceOf: () => undefined, gatedHostOf: () => null, holdsSession: () => false }
      const act = { proto: PROTO, auth: controlKey, op: 'sessionDispatch', by: 'operator:phone:pocket-phone', workspaceDir: '', targetSessionId: sessionOne, clientMessageId: randomUUID(), prompt: CHECK_CHILD, sentAt: new Date().toISOString() }
      const verdict = await gateControlRequest(gate, found.holders[0]!, act.op, act)
      if (!verdict.admit && verdict.code === 'EOPERATOR' && verdict.error.includes('cannot be the operator')) refusedPid = found.holders[0]!.pid
    }).catch(() => undefined).finally(() => socket.end())
  })
  const child = windowSession === undefined ? undefined : await line(2, CHECK_CHILD, windowSession)
  if (child?.ok === true) await untilAsync(() => existsSync(checkedChild), WAIT_MS, 50)
  const result = readOr<{ pid: number; list: Answered; socket: Answered } | null>(checkedChild, null)
  check(
    'a command inside that window’s session is refused at the phone door and the control gate refuses its process a phone action with EOPERATOR',
    result?.list.status === 403 && result.list.body.includes('acts for the operator') && result.socket.status === 403 && refusedPid === result.pid && alive(keeperWindow.pid),
    j({ child, result, refusedPid }),
  )
  if (update && windowSession !== undefined) {
    console.log('§7c the keeper’s daemon hands over to the deployed build while the window’s chat is at work: the successor keeps the door, and the phone reaches that chat and profile 1 through it')
    await stop(1)
    const atWorkLine = await line(2, AT_WORK, windowSession)
    const atWorkNow = atWorkLine.ok === true && (await untilAsync(() => inFlight.length === 1, WAIT_MS, 25))
    const earlier = pidOf(2)
    const earlierKey = daemons.get(2)!.key
    const plane = attached(2).sock
    const windowOfTheSuccessor = join(homeOf(2), 'sessions', `${process.pid}.json`)
    const successorLog = join(rootOf(2), 'successor.log')
    let servedThere = false
    if (atWorkNow) {
      mkdirSync(dirname(windowOfTheSuccessor), { recursive: true })
      writeFileSync(windowOfTheSuccessor, j({ pid: process.pid, sessionId: randomUUID(), cwd: workOf(2), startedAt: Date.now(), kind: 'interactive' }), { mode: 0o600 })
      const log = openSync(successorLog, 'a')
      const successor = spawn(update.next.node, [update.bundle, 'daemon', 'run', workOf(2)], { cwd: workOf(2), env: { ...windowEnv(), MERCURY_DAEMON_HANDOVER_FROM: String(earlier), MERCURY_DAEMON_OWNER_PID: String(keeperWindow.pid) }, stdio: ['ignore', log, log], detached: true })
      closeSync(log)
      successor.unref()
      const tookOver = await untilAsync(() => pidOf(2) === successor.pid && kept()?.host?.pid === successor.pid, WAIT_MS, 25)
      daemons.set(2, attached(2))
      servedThere = tookOver && (await untilAsync(async () => (await door(2, 'state')).door?.state === 'open', WAIT_MS, 50))
    }
    check(
      'with the window’s chat of profile 2 at work on the keeper’s daemon, a successor of the deployed build that a window of that home starts takes the plane and opens the door, while the earlier daemon lives on with that chat still at work',
      atWorkNow && servedThere && (await listens(port)) && alive(earlier) && holdersOf(ANSWER_AT_WORK).length === 0,
      j({ atWorkLine, inFlight: inFlight.length, plane: readOr(join(homeOf(2), 'daemon', 'daemon.json'), {}), kept: kept(), earlierAlive: alive(earlier), log: existsSync(successorLog) ? readFileSync(successorLog, 'utf8').slice(-600) : null }),
    )
    if (servedThere) {
      await start(1, counting, update.next.node, update.next.script)
      const through = pocket('life-4')
      const heldChat = await chatIn(through, 2, windowSession)
      if (heldChat !== undefined) through.say({ kind: 'watch', chat: heldChat.id, after: 0 })
      for (const socket of inFlight) socket.end()
      const workDone = await untilAsync(() => j(holdersOf(ANSWER_AT_WORK)) === j([`2:${windowSession}`]), WAIT_MS, 25)
      const takes = through.frames.find((frame): frame is Extract<MachineFrame, { kind: 'welcome' }> => frame.kind === 'welcome')?.features?.images
      const heldPicture = takes === undefined ? undefined : largestNoisePng(takes.bytes, takes.side, 7)
      const heldLine = promptOf(heldPicture === undefined ? TO_THE_HELD : [{ type: 'text', text: TO_THE_HELD }, pictureBlock(heldPicture)])
      const toTheHeld = heldChat !== undefined && workDone ? await timed(through, { kind: 'say', op: `say-${randomUUID()}`, chat: heldChat.id, prompt: heldLine }) : undefined
      const heardHeld = toTheHeld?.receipt?.to === 'say' && toTheHeld.receipt.result.accepted && (await told(through, ANSWER_HELD)) !== undefined
      const heldTaken = through.entries().filter(frame => frame.chat === heldChat?.id && frame.entry.is === 'prompt' && frame.entry.prompt.id === heldLine.id).length
      const heldAsked = picturesAsked(fixture.messageRequests()).filter(seen => seen.sha === heldPicture?.sha)
      const siblingChat = directoryOf(through) === undefined ? undefined : await chatIn(through, 1, sessionOne)
      if (siblingChat !== undefined) through.say({ kind: 'watch', chat: siblingChat.id, after: 0 })
      const toTheSibling = siblingChat === undefined ? undefined : await timed(through, { kind: 'say', op: `say-${randomUUID()}`, chat: siblingChat.id, prompt: promptOf(TO_THE_SIBLING) })
      const heardSibling = toTheSibling?.receipt?.to === 'say' && toTheSibling.receipt.result.accepted && (await told(through, ANSWER_SIBLING)) !== undefined
      const answersHeld = through.entries().filter(frame => frame.chat === heldChat?.id && frame.entry.is === 'row' && frame.entry.row.type === 'text' && frame.entry.row.text.includes(ANSWER_HELD)).length
      check(
        `once the window’s chat ends its work on the earlier daemon, a line with the largest picture this computer takes (${heldPicture?.bytes ?? 'none named'} bytes), said into it through the successor, is accepted ${toTheHeld?.ms ?? 'with no receipt'} ms after it was sent, taken once and only in that chat’s transcript, asked of the model with the picture’s own bytes, and answered once`,
        workDone && heardHeld && heldTaken === 1 && answersHeld === 1 && j(holdersOf(TO_THE_HELD)) === j([`2:${windowSession}`]) && heldPicture !== undefined && heldAsked.length > 0 && heldAsked.every(seen => seen.bytes === heldPicture.bytes && heldAsked.filter(other => other.request === seen.request).length === 1),
        j({ heldChat: heldChat?.id ?? null, workDone, toTheHeld, heardHeld, taken: heldTaken, answers: answersHeld, holders: holdersOf(TO_THE_HELD), picture: heldPicture?.bytes ?? null, asked: heldAsked, earlierAlive: alive(earlier) }),
      )
      check(
        `a line the phone says through the successor into profile 1’s chat is accepted ${toTheSibling?.ms ?? 'with no receipt'} ms after it was sent, taken once and only there, and answered`,
        heardSibling && promptsOf(through, TO_THE_SIBLING) === 1 && j(holdersOf(TO_THE_SIBLING)) === j([`1:${sessionOne}`]),
        j({ siblingChat: siblingChat?.id ?? null, toTheSibling, heardSibling, holders: holdersOf(TO_THE_SIBLING) }),
      )
      const [notTheKeeper] = askFromChild(predecessorSockPath(earlier, plane), [{ proto: PROTO, auth: earlierKey, op: 'sessionDispatch', by: 'operator:phone:pocket-phone', workspaceDir: '', targetSessionId: windowSession, clientMessageId: randomUUID(), prompt: NOT_THE_KEEPER, sentAt: new Date().toISOString() }])
      check(
        'a process under that window that is not the door’s keeper sends the phone’s line for the held chat straight to the earlier daemon, is refused as one that cannot be the operator, and the line reaches no chat',
        notTheKeeper?.code === 'EOPERATOR' && (notTheKeeper.error ?? '').includes('cannot be the operator') && holdersOf(NOT_THE_KEEPER).length === 0,
        j({ notTheKeeper, holders: holdersOf(NOT_THE_KEEPER) }),
      )
    }
    for (const socket of inFlight) socket.end()
    if (existsSync(windowOfTheSuccessor)) unlinkSync(windowOfTheSuccessor)
    if (pidOf(2) !== earlier) await ask(predecessorSockPath(earlier, plane), { op: 'shutdown', proto: PROTO, auth: earlierKey })
  }
  await stop(1)

  console.log('§8 the door is turned off')
  const closed = await door(2, 'close')
  check(
    'the keeper closes the door, takes its private address down, and the record says off: nothing listens, and the phone’s connection is ended',
    closed.door?.state === 'closed' && !(await listens(port)) && !existsSync(tailscale.proxy) && kept()?.on === false && tailscale.asked().includes('serve --tls-terminated-tcp=443 off'),
    j({ closed, kept: kept(), asked: tailscale.asked() }),
  )

  console.log('§9 another program on the door’s port')
  const stranger = net.createServer(socket => socket.destroy())
  strangers.push(stranger)
  await new Promise<void>(listening => stranger.listen(port, '127.0.0.1', () => listening()))
  const refusedOn = await door(2, 'open')
  check('with another program on its port the door is not opened, and the daemon says the port is taken', refusedOn.ok === false && (refusedOn.error ?? '').includes(`Port ${port} on this computer is taken by another program`), j(refusedOn))
  const stoodOn = `${recordPath}.staged`
  writeFileSync(stoodOn, j({ ...(JSON.parse(readFileSync(recordPath, 'utf8')) as Record<string, unknown>), on: true, host: null }))
  renameSync(stoodOn, recordPath)
  const besideAStranger = await door(2, 'close')
  check(
    '/phone off beside that program turns the door off in its record and names what still listens there as a program that is not Mercury’s',
    besideAStranger.ok === false && besideAStranger.error === `The phone’s door is turned off, and a program that is not Mercury’s listens on port ${port}.` && kept()?.on === false,
    j({ besideAStranger, kept: kept() }),
  )
} finally {
  hangUpEveryPhone()
  for (const stranger of strangers) stranger.close()
  for (const socket of inFlight) socket.destroy()
  for (const made of daemons.values()) await stopGateDaemon(made).catch(() => undefined)
  for (const holder of holders) holder.end()
  removeScratch(scratch)
}

console.log(`\nprove-slow-phone-door-roads: ${failures === 0 ? 'ALL LAWS HOLD' : `${failures} FAILURE(S)`} in ${((Date.now() - started) / 1000).toFixed(1)} s`)
process.exit(failures === 0 ? 0 : 1)
