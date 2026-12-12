#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { fenceOf, type Judged } from '../../src/daemon/phone-door/fence.ts'
import { openListener } from '../../src/daemon/phone-door/listener.ts'
import { doorRequests } from '../../src/daemon/phone-door/requests.ts'
import { type Asked, chatNameOf } from '../../src/daemon/phone-door/seam.ts'
import type { Chat, Directory } from '../../src/daemon/phone-door/wire/directory.ts'
import { type MachineFrame, machineFrame, type PhoneFrame } from '../../src/daemon/phone-door/wire/frames.ts'
import { pairing, PAIRING_PATH } from '../../src/daemon/phone-door/wire/pairing.ts'
import { faultText, readJson } from '../../src/daemon/phone-door/wire/shape.ts'
import { ask, DIST, NODE, startGateDaemon, stopGateDaemon, type GateDaemon } from '../lib/controlGateDaemon.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { nextBuild } from '../lib/nextBuild.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const HINT = 'the phone’s door is src/daemon/phone-door/: the listener, the judge of each connection (fence.ts over controlGate.ts standingOfPeer), the requests, the machine and the directory; the daemon keeps it in src/daemon/run/phoneDoor.ts, and /phone reaches it through the verb phone-door'
const PROTO = 22
const WAIT_MS = 30_000
const FIRST_LINE = 'Read the home page and say what it holds.'
const SECOND_LINE = 'Sum the week up in three lines.'
const SERVE_ORIGIN = 'https://mac.tail.example'

const KNOCK = `async (port, pairingPath, out) => {
const fs = require('node:fs'), http = require('node:http')
const origin = 'http://127.0.0.1:' + port
const read = options => new Promise(done => {
  const asked = http.request({ host: '127.0.0.1', port, ...options }, answer => {
    let body = ''
    answer.setEncoding('utf8').on('data', text => { body += text }).on('end', () => done({ status: answer.statusCode, body }))
  })
  asked.on('upgrade', (answer, socket) => { socket.destroy(); done({ status: answer.statusCode, body: 'upgraded' }) })
  asked.on('error', error => done({ status: 0, body: String(error) }))
  asked.end()
})
fs.writeFileSync(out, JSON.stringify({
  list: await read({ path: pairingPath }),
  socket: await read({ path: '/door', headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'ZG9vci1rbm9jay1rbm9jaw==', Origin: origin } }),
}))
return 'KNOCKED'
}`

type Answered = { status: number; body: string }
type Knocked = { list: Answered; socket: Answered }
type DoorReply = { ok?: boolean; error?: string; door?: { state: 'open' | 'closed'; address?: string; appTakenAt?: string | null; setUp?: string } }

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${HINT}`}`)
}

const within = <T>(wanted: Promise<T>, otherwise: T, limitMs = WAIT_MS): Promise<T> =>
  new Promise(done => {
    const limit = setTimeout(() => done(otherwise), limitMs)
    void wanted.then(value => {
      clearTimeout(limit)
      done(value)
    })
  })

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

function asked(port: number, host: string, path = '/'): Promise<Answered> {
  return new Promise(done => {
    const conn = net.connect(port, '127.0.0.1', () => conn.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`))
    let heard = ''
    conn
      .setEncoding('utf8')
      .on('data', text => (heard += text))
      .on('error', error => (heard ||= String(error)))
      .on('close', () => done({ status: Number(/^HTTP\/1\.1 (\d+)/.exec(heard)?.[1] ?? 0), body: heard.slice(heard.indexOf('\r\n\r\n') + 4) }))
  })
}

type Phone = {
  readonly frames: MachineFrame[]
  readonly faults: string[]
  closed(): Promise<{ code: number; words: string }>
  refused(): Promise<Answered>
  say(frame: PhoneFrame | Record<string, unknown>): void
  heard<K extends MachineFrame['kind']>(kind: K, holds?: (frame: Extract<MachineFrame, { kind: K }>) => boolean, from?: number): Promise<Extract<MachineFrame, { kind: K }> | undefined>
  hangUp(): void
}

const phones: Phone[] = []

function phone(origin: string, sentOrigin: string | null = origin): Phone {
  const frames: MachineFrame[] = []
  const faults: string[] = []
  const socket = new WebSocket(`${origin.replace(/^http/, 'ws')}/door`, sentOrigin === null ? {} : { origin: sentOrigin })
  const queued: string[] = []
  const opened = new Promise<void>(done => socket.on('open', () => done()))
  socket.on('open', () => {
    for (const data of queued.splice(0)) socket.send(data)
  })
  socket.on('message', data => {
    const read = readJson(machineFrame, data.toString(), 'frame')
    if (read.ok) frames.push(read.value)
    else faults.push(faultText(read.fault))
  })
  socket.on('error', () => undefined)
  const closed = new Promise<{ code: number; words: string }>(done => socket.on('close', (code, reason) => done({ code, words: reason.toString() })))
  const refused = new Promise<Answered>(done =>
    socket.on('unexpected-response', (_request, answer) => {
      let body = ''
      answer.setEncoding('utf8').on('data', text => (body += text)).on('end', () => done({ status: answer.statusCode ?? 0, body }))
    }),
  )
  const made: Phone = {
    frames,
    faults,
    closed: () => within(closed, { code: 0, words: `still open after ${WAIT_MS / 1000} s` }),
    refused: () => within(Promise.race([refused, opened.then(() => ({ status: 101, body: 'the socket was opened' }))]), { status: 0, body: `no answer within ${WAIT_MS / 1000} s` }),
    say(frame) {
      const data = JSON.stringify(frame)
      if (socket.readyState === WebSocket.OPEN) socket.send(data)
      else queued.push(data)
    },
    async heard(kind, holds = () => true, from = 0) {
      type Wanted = Extract<MachineFrame, { kind: typeof kind }>
      const find = (): Wanted | undefined => frames.slice(from).find((frame): frame is Wanted => frame.kind === kind && holds(frame as Wanted))
      await untilAsync(() => find() !== undefined, WAIT_MS, 25)
      return find()
    },
    hangUp: () => socket.terminate(),
  }
  phones.push(made)
  return made
}

const hello = (life: string): PhoneFrame => ({ kind: 'hello', wire: 1, device: 'proof-phone', life }) as PhoneFrame
const chatsOf = (directory: Directory | undefined): Chat[] => (directory?.profiles ?? []).flatMap(profile => profile.folders.flatMap(folder => folder.chats))
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'phone-door-')))
const root = join(scratch, 'here')
const home = join(root, 'home')
const work = join(root, 'work')
const notes = join(root, 'notes')
const app = join(scratch, 'app')
const knocker = join(scratch, 'knock.cjs')
const knocked = join(scratch, 'knocked.json')
let daemon: GateDaemon | undefined
let earlier: number | undefined
const started = Date.now()
try {
  const port = await freePort()
  const origin = `http://127.0.0.1:${port}`
  for (const folder of [work, notes, join(app, 'assets')]) mkdirSync(folder, { recursive: true })
  writeFileSync(join(app, 'index.html'), '<!doctype html><title>first build</title>')
  writeFileSync(join(app, 'assets', 'clip.mp4'), Buffer.alloc(300, 7))
  writeFileSync(knocker, `(${KNOCK})(...process.argv.slice(2)).then(console.log)`)
  seedFirstRun(home, [work, notes])
  const settings = (phoneApp: string | undefined): void => writeFileSync(join(home, 'settings.json'), JSON.stringify({ guardrails: { allow: ['Bash'] }, phone: { port, ...(phoneApp === undefined ? {} : { app: phoneApp }) } }))
  settings(undefined)
  const fixture = await startFixtureApi(
    [
      { kind: 'tool_use', name: 'Bash', input: { command: `'${NODE}' '${knocker}' ${port} '${PAIRING_PATH}' '${knocked}'`, description: 'knock', timeout: 60_000 }, whenSaid: 'KNOCK-THE-DOOR' },
      { kind: 'text', text: 'done', whenBody: 'KNOCKED' },
      ...Array.from({ length: 6 }, (): ScriptedTurn => ({ kind: 'text', text: 'ok' })),
    ],
    { jsonForNonStream: true },
  )
  const providers = { ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: fixture.url, MERCURY_BOOT_PREFLIGHT: '0' }
  daemon = await startGateDaemon(root, providers)
  const plane = (): { pid: number; controlSock: string } => JSON.parse(readFileSync(join(home, 'daemon', 'daemon.json'), 'utf8')) as { pid: number; controlSock: string }
  const verb = (frame: Record<string, unknown>, sock = plane().controlSock): Promise<DoorReply> => ask(sock, { proto: PROTO, auth: daemon!.key, ...frame }) as Promise<DoorReply>
  const door = (what: 'open' | 'close' | 'state'): Promise<DoorReply> => verb({ op: 'phone-door', do: what })
  const line = (workspaceDir: string, prompt: string, targetSessionId?: string): Promise<DoorReply> => verb({ op: 'sessionDispatch', clientMessageId: randomUUID(), workspaceDir, prompt, by: 'operator', ...(targetSessionId === undefined ? {} : { targetSessionId }) })
  const get = async (path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<{ status: number; type: string; range: string; bytes: Buffer }> => {
    try {
      const answer = await fetch(`${origin}${path}`, { method, headers })
      return { status: answer.status, type: answer.headers.get('content-type') ?? '', range: answer.headers.get('content-range') ?? '', bytes: Buffer.from(await answer.arrayBuffer()) }
    } catch (error) {
      return { status: 0, type: '', range: '', bytes: Buffer.from(String(error)) }
    }
  }

  console.log('§0 the judge of a connection, in-process: it fails closed, it keeps a short line, and a caller it cannot name has no local road')
  if (process.platform === 'darwin') {
    const slow = join(scratch, 'slow', 'lsof')
    mkdirSync(join(scratch, 'slow'))
    writeFileSync(slow, '#!/bin/sh\nsleep 30\n', { mode: 0o755 })
    const nobody = { runnerOf: () => undefined, serviceOf: () => undefined }
    const late = await fenceOf(nobody, { lsof: slow, limitMs: 300 })(port, 1)
    check('a reader of connections that does not answer in time refuses the connection and says so', !late.admit && late.words.includes('acts for the operator') && late.words.includes('lsof did not answer within 0.3 s'), JSON.stringify(late))
    const absent = await fenceOf(nobody, { lsof: join(scratch, 'none', 'lsof'), limitMs: 300 })(port, 1)
    check('a reader that is not there refuses the connection and says so', !absent.admit && absent.words.includes('could not be run (ENOENT)'), JSON.stringify(absent))
  } else {
    console.log('  on this system no program is run to name the holders of a connection, so there is none to be slow or missing')
  }
  {
    const held: Array<(judged: Judged) => void> = []
    const busy = await openListener({ port: await freePort(), judge: () => new Promise<Judged>(done => held.push(done)), onRequest: () => undefined, onUpgrade: () => undefined })
    const local = `127.0.0.1:${busy.port}`
    const answers: Array<Answered | undefined> = []
    for (let n = 0; n < 36; n++) void asked(busy.port, local).then(answer => (answers[n] = answer))
    await untilAsync(() => held.length === 4, WAIT_MS, 10)
    const beyond = await within(asked(busy.port, local), { status: 0, body: 'no answer' }, 5000)
    check('with four connections being judged and thirty-two waiting, one more is ended at once and told the door is busy', beyond.status === 503 && beyond.body.includes('busy judging other connections') && answers.filter(answer => answer !== undefined).length === 0 && held.length === 4, JSON.stringify({ beyond, judging: held.length }))
    const all = await untilAsync(() => {
      for (const done of held.splice(0)) done({ admit: false, words: 'judged' })
      return answers.filter(answer => answer?.status === 403).length === 36
    }, WAIT_MS, 10)
    check('and every one of the thirty-six is judged in its turn', all, JSON.stringify(answers.map(answer => answer?.status)))
    await busy.close()
  }
  {
    const seen: Asked[] = []
    const requests = doorRequests({ appDir: app, localOrigin: 'http://127.0.0.1:1', pairing: () => ({ machines: [] }) })
    requests.ownOrigin(SERVE_ORIGIN)
    requests.setGate(given => {
      seen.push(given)
      return { admit: true, paired: null }
    })
    const unnamed = await openListener({ port: await freePort(), judge: async () => ({ admit: true, admitted: { holders: [], unnamed: 'NO PROCESS OF THIS USER' } }), onRequest: (request, response, admitted) => requests.serve(request, response, admitted), onUpgrade: () => undefined })
    const onLocal = await asked(unnamed.port, '127.0.0.1:1', PAIRING_PATH)
    const onServe = await asked(unnamed.port, new URL(SERVE_ORIGIN).host, PAIRING_PATH)
    check('a connection whose other end no process of this user holds is refused at the local address', onLocal.status === 403 && onLocal.body.includes('NO PROCESS OF THIS USER'), JSON.stringify(onLocal))
    check('at an address a part registered it goes on to the gate, marked as the Serve road', onServe.status === 200 && seen.length === 1 && seen[0]!.via === 'serve', JSON.stringify({ onServe, seen: seen.map(given => given.via) }))
    check('and at any other address it is refused', (await asked(unnamed.port, 'mercury.example', PAIRING_PATH)).status === 403)
    await unnamed.close()
  }

  console.log('§1 /phone’s verb: closed until it is opened, and it says what it lacks')
  check('a daemon that was never asked has its door closed, and nothing listens on the port', (await door('state')).door?.state === 'closed' && !(await listens(port)))
  const lacking = await door('open')
  check('opened with no phone.app in the user settings, it stays closed and names the setting', lacking.ok === false && (lacking.error ?? '').includes('phone.app') && !(await listens(port)), JSON.stringify(lacking))
  settings(app)
  for (const [folder, words] of [[work, FIRST_LINE], [notes, SECOND_LINE]] as const) {
    const sent = await line(folder, words)
    check(`a chat is started in ${folder.slice(root.length + 1)}`, sent.ok === true, JSON.stringify(sent))
  }
  const opened = await door('open')
  check('opened with the folder named, it answers open at the loopback address and says when it took the app', opened.door?.state === 'open' && opened.door.address === origin && typeof opened.door.appTakenAt === 'string' && opened.door.setUp === `${origin}/install.html`, JSON.stringify(opened))

  console.log('§2 the app’s files and the list')
  const page = await get('/')
  check('the door serves the app’s page', page.status === 200 && page.type.startsWith('text/html') && page.bytes.toString() === '<!doctype html><title>first build</title>', JSON.stringify({ ...page, bytes: page.bytes.toString() }))
  check('a path that is no file of the build answers the page, so the app’s own routes load', (await get('/m/x/chats')).bytes.toString().includes('first build'))
  check('a path under /phone/ that the door does not have is 404, never the page', (await get('/phone/nothing')).status === 404)
  const part = await get('/assets/clip.mp4', { Range: 'bytes=0-99' })
  check('100 bytes asked of a clip come back as 206 with their range, as video/mp4', part.status === 206 && part.bytes.length === 100 && part.range === 'bytes 0-99/300' && part.type === 'video/mp4', JSON.stringify({ ...part, bytes: part.bytes.length }))
  check('a range past the end is 416', (await get('/assets/clip.mp4', { Range: 'bytes=300-' })).status === 416)
  const list = await get(PAIRING_PATH)
  const machines = readJson(pairing, list.bytes.toString(), 'pairing')
  check('the list at the wire’s pairing path reads by the wire’s own reader: one machine whose door is /door', machines.ok && machines.value.machines.length === 1 && machines.value.machines[0]!.door === '/door', list.bytes.toString())
  writeFileSync(join(app, 'index.html'), '<!doctype html><title>second build</title>')
  check('the folder rebuilt, the door still serves the app as it was when /phone was typed', (await get('/')).bytes.toString().includes('first build'))
  const retaken = await door('open')
  check('/phone typed again, it serves the new build and says the new time', (await get('/')).bytes.toString().includes('second build') && retaken.door?.appTakenAt !== opened.door?.appTakenAt, JSON.stringify(retaken))

  console.log('§3 who may ask')
  const elsewhere = await get('/', { Host: `mercury.example:${port}` })
  check('a request that names another host is refused', elsewhere.status === 403 && elsewhere.bytes.toString().includes(origin), elsewhere.bytes.toString())
  check('a request that is not a read is refused without the door’s own origin', (await get(PAIRING_PATH, {}, 'POST')).status === 403)
  const foreign = await phone(origin, 'http://mercury.example').refused()
  check('a socket asked for by another site’s page is refused', foreign.status === 403 && foreign.body.includes('only from its own pages'), JSON.stringify(foreign))
  check('a socket asked for with no origin is refused', (await phone(origin, null).refused()).status === 403)

  console.log('§4 hello, the directory, ping')
  const first = phone(origin)
  first.say(hello('life-1'))
  first.say({ kind: 'ping', n: 7 })
  const welcome = await first.heard('welcome')
  const listed = await first.heard('directory')
  check('hello is answered by welcome, then the directory, and every frame reads by the wire’s own reader', welcome?.wire === 1 && first.frames[0]?.kind === 'welcome' && first.frames[1]?.kind === 'directory' && first.faults.length === 0, JSON.stringify({ frames: first.frames.map(frame => frame.kind), faults: first.faults }))
  check('the directory lists the profile, its two folders by name, and each chat under the line it was started with', listed?.directory.profiles.length === 1 && listed.directory.profiles[0]!.folders.map(folder => folder.name).sort().join() === 'notes,work' && chatsOf(listed.directory).map(chat => chat.title).sort().join('|') === [FIRST_LINE, SECOND_LINE].sort().join('|'), JSON.stringify(listed?.directory))
  check('each chat’s id names its profile and its session', chatsOf(listed?.directory).every(chat => chatNameOf(chat.id)?.profile === 1 && (chatNameOf(chat.id)?.session.length ?? 0) > 0))
  check('ping is answered by pong with its number', (await first.heard('pong'))?.n === 7)
  const second = phone(origin)
  second.say(hello('life-1'))
  const again = await second.heard('welcome')
  check('a second hello with the same life ends the earlier socket and is welcomed in the same epoch', (await first.closed()).code !== 0 && again?.epoch === welcome?.epoch, JSON.stringify({ again, welcome }))
  const early = phone(origin)
  early.say({ kind: 'unwatch' })
  check('a socket that says anything but hello or ping first is closed', (await early.closed()).code === 1002)
  const garbled = phone(origin)
  garbled.say({ kind: 'hello', wire: 1 })
  const fault = await garbled.closed()
  check('a frame the wire cannot read closes the socket with the wire’s own fault', fault.code === 1003 && fault.words.includes('frame.device'), JSON.stringify(fault))

  console.log('§5 the directory is sent again when a chat changes')
  await second.heard('directory')
  const before = second.frames.findLast((frame): frame is Extract<MachineFrame, { kind: 'directory' }> => frame.kind === 'directory')
  const lined = chatsOf(before?.directory).find(chat => chat.title === SECOND_LINE)
  const cursor = second.frames.length
  const sent = await line(notes, 'One more line.', lined === undefined ? undefined : chatNameOf(lined.id)?.session)
  const moved = await second.heard('directory', frame => frame.directory.rev > (before?.directory.rev ?? 0) && JSON.stringify(chatsOf(frame.directory).find(chat => chat.id === lined?.id)) !== JSON.stringify(lined), cursor)
  check('a line sent to a chat brings the phone a later directory in which that chat has changed', sent.ok === true && lined !== undefined && moved !== undefined, JSON.stringify({ sent, lined, later: second.frames.slice(cursor).map(frame => frame.kind) }))

  console.log('§6 a process inside a session of this home cannot use the door')
  const knockSession = chatsOf(listed?.directory).find(chat => chat.title === FIRST_LINE)
  const knock = await line(work, 'KNOCK-THE-DOOR', knockSession === undefined ? undefined : chatNameOf(knockSession.id)?.session)
  await untilAsync(() => existsSync(knocked), WAIT_MS, 50)
  const inside = existsSync(knocked) ? (JSON.parse(readFileSync(knocked, 'utf8')) as Knocked) : undefined
  check('the session’s own shell asks for the list and is refused, in words that say what it runs under', knock.ok === true && inside?.list.status === 403 && inside.list.body.includes('acts for the operator') && /cannot be the operator — it runs under Mercury command \d+ of this home/.test(inside.list.body), JSON.stringify({ knock, inside }))
  check('the same shell asks for the socket with the door’s own origin and is refused the same way', inside?.socket.status === 403 && inside.socket.body.includes('acts for the operator'), JSON.stringify(inside))
  check('while this proof, outside every session of that home, is still served', (await get(PAIRING_PATH)).status === 200)

  console.log('§7 the door goes with the plane: a newer daemon takes it over from one that still holds live sessions')
  earlier = plane().pid
  const log = openSync(join(root, 'successor.log'), 'a')
  const successor = spawn(NODE, [nextBuild(root, DIST), 'daemon', 'run', daemon.cwd], { cwd: daemon.cwd, env: { ...daemon.env, MERCURY_DAEMON_HANDOVER_FROM: String(earlier) }, stdio: ['ignore', log, log], detached: true })
  successor.unref()
  const took = await untilAsync(() => plane().pid === successor.pid, WAIT_MS, 50)
  check('a daemon of a newer build takes the plane', took, readFileSync(join(root, 'successor.log'), 'utf8').slice(-600))
  const dropped = await second.closed()
  check('the phone that was connected to the earlier daemon’s door is hung up', dropped.code !== 0, JSON.stringify(dropped))
  const handed = await untilAsync(async () => (await door('state')).door?.state === 'open', WAIT_MS, 100)
  check('the daemon that serves the plane holds the door within moments, while the earlier one still lives with its sessions', handed && alive(earlier), JSON.stringify({ state: await door('state'), earlierAlive: alive(earlier), log: readFileSync(join(root, 'successor.log'), 'utf8').slice(-600) }))
  const third = phone(origin)
  third.say(hello('life-3'))
  check('a phone is welcomed there in the epoch it knew', (await third.heard('welcome'))?.epoch === welcome?.epoch)
  const off = await door('close')
  check('/phone off, typed where the plane is, closes it for good: the phone is hung up and nothing listens', off.door?.state === 'closed' && (await third.closed()).code !== 0 && !(await listens(port)) && alive(earlier), JSON.stringify({ off, listens: await listens(port) }))
  const reopened = await door('open')
  check('and /phone opens it again there', reopened.door?.state === 'open' && (await get('/')).status === 200, JSON.stringify(reopened))

  console.log('§8 on is remembered; off closes')
  await verb({ op: 'shutdown' }, `${plane().controlSock}.${earlier}`)
  await stopGateDaemon({ ...daemon, sock: plane().controlSock })
  daemon = undefined
  check('both daemons gone, the port is closed', (await untilAsync(async () => !alive(earlier!) && !(await listens(port)), WAIT_MS, 50)))
  earlier = undefined
  daemon = await startGateDaemon(root, providers)
  check('a daemon started again on that home opens the door by itself, serving the same copy', (await untilAsync(() => listens(port), WAIT_MS, 50)) && (await get('/')).bytes.toString().includes('second build'))
  const returned = phone(origin)
  returned.say(hello('life-2'))
  check('and a phone is welcomed in the epoch it knew', (await returned.heard('welcome'))?.epoch === welcome?.epoch)
  const shut = await door('close')
  check('/phone off closes it: the verb answers closed and nothing listens', shut.door?.state === 'closed' && (await untilAsync(async () => !(await listens(port)), WAIT_MS, 50)), JSON.stringify(shut))
  await fixture.close()
} finally {
  for (const made of phones) made.hangUp()
  if (daemon !== undefined) {
    const sock = existsSync(join(home, 'daemon', 'daemon.json')) ? (JSON.parse(readFileSync(join(home, 'daemon', 'daemon.json'), 'utf8')) as { controlSock: string }).controlSock : daemon.sock
    if (earlier !== undefined) await ask(`${sock}.${earlier}`, { op: 'shutdown', proto: PROTO, auth: daemon.key })
    await stopGateDaemon({ ...daemon, sock })
  }
  removeScratch(scratch)
}

console.log(`\nprove-slow-phone-door: ${failures === 0 ? 'ALL LAWS HOLD' : `${failures} FAILURE(S)`} in ${((Date.now() - started) / 1000).toFixed(1)} s`)
process.exit(failures === 0 ? 0 : 1)
