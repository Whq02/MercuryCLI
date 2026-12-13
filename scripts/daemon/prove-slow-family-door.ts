#!/usr/bin/env bun
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, watch, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { familyDoorLock } from '../../src/daemon/phone-door/record.ts'
import { chatNameOf, type ProfileRpc } from '../../src/daemon/phone-door/seam.ts'
import type { Directory } from '../../src/daemon/phone-door/wire/directory.ts'
import { PAIRING_PATH } from '../../src/daemon/phone-door/wire/pairing.ts'
import { skipProof } from '../lib/captureDriver.ts'
import { ask, startGateDaemon, stopGateDaemon, type GateDaemon } from '../lib/controlGateDaemon.ts'
import { chatsOf, doorPhone, type DoorPhone, freePort, hangUpEveryPhone, listens, writePhoneApp } from '../lib/doorPhone.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { encodeSeedTranscript } from '../lib/seedTranscript.ts'
import { standInTailscale } from '../lib/standInTailscale.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const HINT = 'the family’s one door is kept by src/daemon/run/phoneDoor.ts. Its record is <first home>/phone-door/door.json (src/daemon/phone-door/record.ts familyDoorFolder). The daemon that binds the record’s port under host.lock names itself there as host; every other daemon of the family holds a phone-door-standby ask on that host’s control socket and settles again when the ask is answered or the socket closes. The listener says when it is lost (listener.ts onLost), and a window reaches the host through src/daemon/phone-door/keeper.ts'
const WAIT_MS = 30_000
const TAKES_THE_DOOR_WITHIN_MS = 1_000
const WELCOME_WITHIN_MS = 250
const FIRST_DIRECTORY_WITHIN_MS = 3000
const CLOSES_WITHOUT_ITS_RECORD_WITHIN_MS = 12_000
const LOOKS = 11
const STOPPED_OFF_WITHIN_MS = 10_000
const LOGINS_FOLLOW_WITHIN_MS = 2000
const A_LOOK_GROWS_AT_MOST_MS = 25
const NOWHERE = 'http://127.0.0.1:1'
const SAY_OK = 'Say ok.'
const LINE_FOR_ANOTHER = 'THE-LINE-FOR-ANOTHER-PROFILE'
const THROUGH_THE_KEEPER = 'A line the phone says to another profile while the keeper’s window is open.'
const HEARD_THROUGH_THE_KEEPER = 'Heard through the keeper.'
const BEGUN_THROUGH_THE_KEEPER = 'A chat the phone begins in another profile while the keeper’s window is open.'
const ANSWERED_THROUGH_THE_KEEPER = 'Begun through the keeper.'
const SAID_WHILE_COLD = 'A line the phone says to another profile while its daemon is down.'
const HEARD_AFTER_COLD = 'Heard once its daemon was back.'
const OWN_WHILE_THE_WINDOW_IS_OPEN = 'A line the phone says to the keeper’s own profile while its window is open.'
const HEARD_IN_THE_KEEPER = 'Heard in the keeper’s own profile.'
const SAY_OK_IN_THE_IDLE_FOLDER = 'Say ok in the folder that is idle next.'
const OK_IN_THE_IDLE_FOLDER = 'Ok in the folder that is idle next.'
const ASK_THROUGH_THE_KEEPER = 'Write a file the phone will refuse, while the keeper’s window is open.'
const DENIED_THROUGH_THE_KEEPER = 'Not written, as the phone said.'
const QUEUED_THROUGH_THE_KEEPER = 'A line the phone takes back before it runs.'
const ASK_TO_INTERRUPT = 'Write a file while the phone stops this turn.'
const HELD_THROUGH_THE_KEEPER = 'A chat the phone begins in a folder that is busy and has no git.'
const NEEDS_GIT = 'two sessions here need git — say yes to the git offer and this one forks on its own'
const BEGUN_WHILE_COLD = 'A chat the phone begins in another profile once its daemon is back.'
const ANSWERED_AFTER_COLD = 'Begun once its daemon was back.'
const ASK_ONCE_LET_GO = 'Write a file once the phone has let this chat go.'
const DENIED_ONCE_LET_GO = 'Not written, with nobody there to ask.'
const ASK_BEFORE_OFF = 'Write a file the phone has not answered when its door is turned off.'
const WENT_ON_AFTER_OFF = 'Went on after the door was turned off.'
const PHONE_COMMAND = join(import.meta.dir, '..', '..', 'src', 'commands', 'phone', 'phone.tsx')
const KEEPER = join(import.meta.dir, '..', '..', 'src', 'daemon', 'phone-door', 'keeper.ts')
const CODE = /Pairing code: ([0-9A-Z]{4}) ([0-9A-Z]{4}) ([0-9A-Z]{4})/
const LOSES_ITS_LISTENER = `const fs = require('node:fs')
const net = require('node:net')
const servers = []
const listen = net.Server.prototype.listen
net.Server.prototype.listen = function (...args) {
  const held = new Set()
  this.on('connection', socket => {
    held.add(socket)
    socket.once('close', () => held.delete(socket))
  })
  servers.push({ server: this, held })
  const hold = process.env.FAMILY_DOOR_HOLD
  if (args[0] !== Number(process.env.FAMILY_DOOR_PORT) || !fs.existsSync(hold)) return listen.apply(this, args)
  fs.writeFileSync(hold + '.' + process.pid, '')
  const holding = setInterval(() => {
    if (fs.existsSync(hold)) return
    clearInterval(holding)
    listen.apply(this, args)
  }, 5)
  return this
}
process.on('SIGUSR2', () => {
  for (const { server, held } of servers) {
    const at = server.address()
    if (at === null || typeof at !== 'object' || at.port !== Number(process.env.FAMILY_DOOR_PORT)) continue
    server.close()
    for (const socket of held) socket.destroy()
  }
})
`
const AN_EARLIER_DAEMON = `const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')
const [port, daemonDir] = [Number(process.argv[1]), process.argv[2]]
const door = require('node:http').createServer((asked, answer) => {
  answer.writeHead(asked.url === '/phone/pairing' ? 401 : 404, { 'Content-Type': 'application/json' })
  answer.end(asked.url === '/phone/pairing' ? JSON.stringify({ pair: 'code' }) : '{}')
}).listen(port, '127.0.0.1')
const sock = path.join(daemonDir, 'control.sock.' + process.pid)
fs.mkdirSync(daemonDir, { recursive: true })
fs.writeFileSync(path.join(daemonDir, 'control.key'), 'an-earlier-daemon\\n')
net.createServer(conn => {
  let heard = ''
  conn.setEncoding('utf8').on('data', text => {
    heard += text
    if (!heard.includes('\\n')) return
    const asked = JSON.parse(heard.slice(0, heard.indexOf('\\n')))
    const reply = frame => conn.end(JSON.stringify(frame) + '\\n')
    if (asked.op !== 'phone-door') return reply({ ok: false, code: 'EUNKNOWN', error: 'unknown op' })
    if (asked.do === 'close') {
      door.close()
      door.closeAllConnections()
      fs.writeFileSync(path.join(daemonDir, 'closed-by-a-window'), '')
      return reply({ ok: true, op: 'phone-door', door: { state: 'closed' } })
    }
    reply({ ok: true, op: 'phone-door', door: door.listening ? { state: 'open', address: 'http://127.0.0.1:' + port, appTakenAt: null, oneSwitch: true } : { state: 'closed', oneSwitch: true } })
  })
}).listen(sock, () => fs.writeFileSync(path.join(daemonDir, 'daemon.json'), JSON.stringify({ pid: process.pid, controlSock: sock })))
`
const countsTheListenerLooks = (log: string): string => `const fs = require('node:fs')
const children = require('node:child_process')
const execFile = children.execFile
children.execFile = function (file, ...rest) {
  if (String(file).endsWith('lsof')) fs.appendFileSync(${JSON.stringify(log)}, process.pid + '\\n')
  return execFile.call(this, file, ...rest)
}
const files = require('node:fs/promises')
const readFile = files.readFile
files.readFile = function (file, ...rest) {
  if (file === '/proc/net/tcp') fs.appendFileSync(${JSON.stringify(log)}, process.pid + '\\n')
  return readFile.call(this, file, ...rest)
}
require('node:module').syncBuiltinESMExports()
`
const dropsTheRecordEvents = (everyDaemon: boolean): string => `const fs = require('node:fs')
const path = require('node:path')
const watch = fs.watch
let hosted = false
const hostsNow = place => {
  try {
    return JSON.parse(fs.readFileSync(path.join(String(place), 'door.json'), 'utf8')).host?.pid === process.pid
  } catch {
    return false
  }
}
fs.watch = function (place, ...rest) {
  const heard = typeof rest[rest.length - 1] === 'function' ? rest.pop() : undefined
  const watcher = watch.call(this, place, ...rest)
  if (heard !== undefined) watcher.on('change', (event, name) => {
    if (String(place).endsWith('phone-door') && (${everyDaemon} || (hosted ||= hostsNow(place)))) return
    heard(event, name)
  })
  return watcher
}
require('node:module').syncBuiltinESMExports()
`
const EVERY_DAEMON_DEAF = process.argv.includes('--every-daemon-deaf')
const DROPPING = EVERY_DAEMON_DEAF || process.argv.includes('--dropping-record-events')
const FRAMES = process.argv.includes('--frames') ? process.argv[process.argv.indexOf('--frames') + 1] : undefined
const saveFrames = (named: Record<string, unknown>): void => {
  if (FRAMES === undefined) return
  mkdirSync(FRAMES, { recursive: true })
  for (const [name, frame] of Object.entries(named)) writeFileSync(join(FRAMES, `${name}.json`), `${JSON.stringify(frame, null, 1)}\n`)
}
const KEPT_BY_THE_VERSION_BEFORE = 'The phone’s door is open on this computer, kept by a Mercury daemon of the version before: it moves to this version when that daemon restarts.'
const DOOR_IS_OFF = 'The phone’s door is off: no phone can reach Mercury.'
const stillKeptBy = (profile: number): string => `The phone’s door is turned off, but profile ${profile}’s Mercury daemon still keeps it open and did not close it: type /daemon restart in a window of profile ${profile}, and the door closes.`
const keptUnanswering = (profile: number): string => `The phone’s door is open on this computer, kept by profile ${profile}’s Mercury daemon, which did not answer: type /phone in a moment to see where it stands, and if it still does not answer, /daemon restart in a window of profile ${profile}.`
const OPENING_ELSEWHERE = 'Another Mercury daemon of this computer is opening the phone’s door right now: type /phone off again in a moment.'
const GLANCED = `const { askTheDoorKeeper } = await import(process.argv[1])
let answered = 0
for (let look = 0; look < Number(process.argv[2]); look++) if ((await askTheDoorKeeper({ do: 'state', look: true }, 10000)).ok) answered += 1
console.log(answered)
`
const LOOKED = `const { askTheDoorKeeper } = await import(process.argv[1])
const took = []
for (let look = 0; look < Number(process.argv[2]); look++) {
  const at = performance.now()
  const answer = await askTheDoorKeeper({ do: 'state', look: true }, 10000)
  if (!answer.ok || answer.door.state !== 'open') throw new Error(JSON.stringify(answer))
  took.push(performance.now() - at)
}
console.log(took.sort((a, b) => a - b)[Math.floor(took.length / 2)])
`

type Kept = { on?: boolean; host?: { home: string; pid: number } | null }

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${HINT}`}`)
}

if (process.platform === 'win32') skipProof('prove-slow-family-door', 'it takes a daemon’s listener away with SIGUSR2, holds daemons still with SIGSTOP and stands an earlier daemon in on a socket file, which Windows has not; the family’s one door on Windows is held by prove-slow-phone-door-roads')

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'family-door-')))
const first = join(scratch, 'm')
const homeOf = (id: number): string => (id === 1 ? first : `${first}${id}`)
const rootOf = (id: number): string => join(scratch, `root-${id}`)
const recordPath = join(first, 'phone-door', 'door.json')
const app = join(scratch, 'app')
const preload = join(scratch, 'loses-its-listener.cjs')
const counting = join(scratch, 'counts-the-listener-looks.cjs')
const listenerLooks = join(scratch, 'listener-looks.log')
const dropping = join(scratch, 'drops-the-record-events.cjs')
const hold = join(scratch, 'holds-the-listen')
const tailscale = standInTailscale(scratch)
const daemons = new Map<number, GateDaemon>()
const started: GateDaemon[] = []
const strangers: ChildProcess[] = []
const LINE_FOR = (id: number): string => `Line for profile ${id}.`
const ANSWER_FOR = (id: number): string => `Answer for profile ${id}.`
const fixture = await startFixtureApi(
  [
    ...[1, 2, 4].map(id => ({ kind: 'text' as const, text: ANSWER_FOR(id), whenSaid: LINE_FOR(id) })),
    { kind: 'text' as const, text: HEARD_THROUGH_THE_KEEPER, whenSaid: THROUGH_THE_KEEPER },
    { kind: 'text' as const, text: ANSWERED_THROUGH_THE_KEEPER, whenBody: BEGUN_THROUGH_THE_KEEPER },
    { kind: 'text' as const, text: HEARD_AFTER_COLD, whenSaid: SAID_WHILE_COLD },
    { kind: 'text' as const, text: HEARD_IN_THE_KEEPER, whenSaid: OWN_WHILE_THE_WINDOW_IS_OPEN },
    { kind: 'text' as const, text: OK_IN_THE_IDLE_FOLDER, whenBody: SAY_OK_IN_THE_IDLE_FOLDER },
    { kind: 'tool_use' as const, name: 'Write', input: { file_path: join(scratch, 'written-through-the-keeper.txt'), content: 'never\n' }, whenSaid: ASK_THROUGH_THE_KEEPER },
    { kind: 'text' as const, text: DENIED_THROUGH_THE_KEEPER, whenSaid: ASK_THROUGH_THE_KEEPER },
    { kind: 'tool_use' as const, name: 'Write', input: { file_path: join(scratch, 'written-while-stopped.txt'), content: 'never\n' }, whenSaid: ASK_TO_INTERRUPT },
    { kind: 'text' as const, text: ANSWERED_AFTER_COLD, whenBody: BEGUN_WHILE_COLD },
    { kind: 'tool_use' as const, name: 'Write', input: { file_path: join(scratch, 'written-once-let-go.txt'), content: 'never\n' }, whenSaid: ASK_ONCE_LET_GO },
    { kind: 'text' as const, text: DENIED_ONCE_LET_GO, whenSaid: ASK_ONCE_LET_GO },
    { kind: 'tool_use' as const, name: 'Write', input: { file_path: join(scratch, 'written-before-off.txt'), content: 'never\n' }, whenSaid: ASK_BEFORE_OFF },
    { kind: 'text' as const, text: WENT_ON_AFTER_OFF, whenSaid: ASK_BEFORE_OFF },
    ...Array.from({ length: 48 }, () => ({ kind: 'text' as const, text: 'ok' })),
  ],
  { jsonForNonStream: true },
)

const alive = (pid: number | undefined): boolean => {
  if (pid === undefined) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const pidOf = (id: number): number => (JSON.parse(readFileSync(join(homeOf(id), 'daemon', 'daemon.json'), 'utf8')) as { pid: number }).pid
const listed = (ids: readonly number[]): void => writeFileSync(join(first, 'profiles.json'), JSON.stringify({ profiles: ids.map(id => ({ id })) }))
const kept = (): Kept | null => (existsSync(recordPath) ? (JSON.parse(readFileSync(recordPath, 'utf8')) as Kept) : null)
const staged = (change: Record<string, unknown>): void => {
  const temp = `${recordPath}.staged`
  writeFileSync(temp, JSON.stringify({ ...(JSON.parse(readFileSync(recordPath, 'utf8')) as Record<string, unknown>), ...change }))
  renameSync(temp, recordPath)
}
const keeperOf = (): number | undefined => [...daemons.keys()].find(id => kept()?.host?.pid === pidOf(id) && kept()?.host?.home === homeOf(id))
const published = (): number => tailscale.asked().filter(call => call.startsWith('serve --bg')).length
const windowEnv = (id: number): NodeJS.ProcessEnv => ({ PATH: process.env.PATH, HOME: rootOf(id), TMPDIR: process.env.TMPDIR, MERCURY_CONFIG_DIR: homeOf(id), ...tailscale.env, BROWSER: '/usr/bin/false' })
const ofTheCommand = (said: string): string[] => ['-e', `const phone = await import(${JSON.stringify(PHONE_COMMAND)}); console.log(String(${said}))`]
const said = (id: number, words: string): string => {
  const ran = spawnSync(process.execPath, ofTheCommand(words), { env: windowEnv(id), encoding: 'utf8', timeout: 60_000 })
  return ran.status === 0 ? ran.stdout.trim() : `exit ${ran.status}: ${ran.stderr.slice(-600)}`
}
const beside = (id: number, words: string): { readonly pid: number | undefined; readonly said: Promise<string> } => {
  const child = spawn(process.execPath, ofTheCommand(words), { env: windowEnv(id), stdio: ['ignore', 'pipe', 'pipe'] })
  return {
    pid: child.pid,
    said: new Promise(done => {
      let out = ''
      let err = ''
      child.stdout.setEncoding('utf8').on('data', text => (out += text))
      child.stderr.setEncoding('utf8').on('data', text => (err += text))
      child.on('close', code => done(code === 0 ? out.trim() : `exit ${code}: ${err.slice(-600)}`))
    }),
  }
}
const saidBeside = (id: number, words: string): Promise<string> => beside(id, words).said
const typed = (id: number, word: string): string => said(id, `await phone.phoneAnswer(${JSON.stringify(word)})`)
const looked = (id: number): number => {
  const ran = spawnSync(process.execPath, ['-e', LOOKED, KEEPER, String(LOOKS)], { env: windowEnv(id), encoding: 'utf8', timeout: 120_000 })
  return ran.status === 0 ? Number(ran.stdout.trim()) : Number.NaN
}

const glanced = (id: number): number => {
  const ran = spawnSync(process.execPath, ['-e', GLANCED, KEEPER, String(LOOKS)], { env: windowEnv(id), encoding: 'utf8', timeout: 120_000 })
  return ran.status === 0 ? Number(ran.stdout.trim()) : Number.NaN
}

let port = 0
const viaServe = (init: RequestInit = {}): Promise<Response> =>
  fetch(`http://127.0.0.1:${port}${PAIRING_PATH}`, { ...init, keepalive: false, headers: { Host: new URL(tailscale.address).host, Origin: tailscale.address, Connection: 'close', 'Content-Type': 'application/json', ...(init.headers ?? {}) } })

try {
  port = await freePort()
  writePhoneApp(app)
  writeFileSync(preload, LOSES_ITS_LISTENER)
  writeFileSync(counting, countsTheListenerLooks(listenerLooks))
  writeFileSync(dropping, dropsTheRecordEvents(EVERY_DAEMON_DEAF))
  tailscale.present('one')
  for (const id of [1, 2, 3, 4, 5, 6]) {
    mkdirSync(join(rootOf(id), 'work'), { recursive: true })
    mkdirSync(join(homeOf(id), 'sessions'), { recursive: true })
  }
  for (const id of [1, 2, 4]) {
    writeFileSync(join(homeOf(id), 'settings.json'), JSON.stringify({ phone: { port, app } }))
    seedFirstRun(homeOf(id), [join(rootOf(id), 'work')])
  }
  listed([2, 4])
  const env = {
    ...tailscale.env,
    ANTHROPIC_API_KEY: FIXTURE_API_KEY,
    ANTHROPIC_BASE_URL: fixture.url,
    HTTPS_PROXY: NOWHERE,
    HTTP_PROXY: NOWHERE,
    NO_PROXY: '127.0.0.1,localhost',
    BROWSER: '/usr/bin/false',
    MERCURY_BOOT_PREFLIGHT: '0',
    FAMILY_DOOR_PORT: String(port),
    FAMILY_DOOR_HOLD: hold,
    NODE_OPTIONS: `--require=${preload} --require=${counting} ${DROPPING ? `--require=${dropping} ` : ''}${tailscale.withHttps()}`,
  }
  const start = async (id: number): Promise<void> => {
    const made = await startGateDaemon(rootOf(id), env, homeOf(id))
    daemons.set(id, made)
    started.push(made)
  }
  const stop = async (id: number): Promise<void> => {
    const made = daemons.get(id)
    daemons.delete(id)
    if (made !== undefined) await stopGateDaemon(made)
  }

  console.log('§1 a record an earlier build kept in a profile’s own daemon folder is not the family’s')
  const earlier = join(first, 'daemon', 'phone-door')
  writePhoneApp(join(earlier, 'app'))
  writeFileSync(join(earlier, 'door.json'), `${JSON.stringify({ port, on: true, id: 'earlier', appTakenAt: new Date().toISOString(), releases: 0, agreedAt: new Date().toISOString() })}\n`)
  await start(1)
  await Bun.sleep(1500)
  const offAtFirst = typed(1, '')
  const listensAtFirst = await listens(port)
  check(
    'with no family record the door is off: a daemon that finds only the record an earlier build kept in its own daemon folder opens nothing and asks Tailscale nothing, and /phone says the door is off',
    !listensAtFirst && tailscale.calls() === 0 && offAtFirst.startsWith('The phone’s door is off') && kept() === null,
    JSON.stringify({ listensAtFirst, calls: tailscale.asked(), offAtFirst, kept: kept() }),
  )

  console.log('§2 /phone on, typed in two profiles at the same moment')
  await Promise.all([start(2), start(4)])
  const [fromTwo, fromFour] = await Promise.all([saidBeside(2, "await phone.afterTheCard('on', true)"), saidBeside(4, "await phone.afterTheCard('on', true)")])
  const firstKeeper = keeperOf()
  check(
    'one daemon of the family keeps the door and names itself in the family’s record, both windows are told the phone can reach Mercury, and Tailscale is asked to publish once',
    firstKeeper !== undefined && [fromTwo, fromFour].every(words => words.startsWith(`Your phone can reach Mercury now at ${tailscale.address}`)) && (await listens(port)) && published() === 1,
    JSON.stringify({ fromTwo, fromFour, kept: kept(), asked: tailscale.asked() }),
  )
  const offersPath = join(homeOf(firstKeeper ?? 2), 'daemon', 'phone-logins.json')
  const standingOffer = join(homeOf(1), 'daemon', 'phone-logins.json')
  const [offersWritten, stoodBy] = await Promise.all([offersPath, standingOffer].map(path => untilAsync(async () => existsSync(path), LOGINS_FOLLOW_WITHIN_MS, 25)))
  check(
    `profile 1, which no window asked to turn the door on, publishes its own offer within ${LOGINS_FOLLOW_WITHIN_MS} ms of the first opening${EVERY_DAEMON_DEAF ? ', even without a single record event' : ''}`,
    firstKeeper !== 1 && stoodBy && (JSON.parse(readFileSync(standingOffer, 'utf8')) as Array<{ models: unknown[] }>).some(login => login.models.length > 0),
    JSON.stringify({ firstKeeper, stoodBy, recordEvents: !EVERY_DAEMON_DEAF }),
  )
  check(
    `within ${LOGINS_FOLLOW_WITHIN_MS} ms of the door turning on, the daemon that keeps it has written what its own profile offers a phone, so a daemon that takes the door a moment later says the same logins`,
    offersWritten && (JSON.parse(readFileSync(offersPath, 'utf8')) as Array<{ models: unknown[] }>).some(login => login.models.length > 0),
    JSON.stringify({ firstKeeper, offersWritten }),
  )

  console.log('§3 the daemon that keeps the door is killed')
  const pairSaid = typed(1, 'pair')
  const code = (CODE.exec(pairSaid)?.slice(1, 4) ?? []).join('')
  const paired = await viaServe({ method: 'POST', body: JSON.stringify({ device: 'pocket-phone', code }) })
  const pairedBefore = (await viaServe()).status
  const killed = firstKeeper === undefined ? undefined : pidOf(firstKeeper)
  if (firstKeeper !== undefined) daemons.delete(firstKeeper)
  const killedAt = Date.now()
  if (killed !== undefined) process.kill(killed, 'SIGKILL')
  const takenOver = await untilAsync(async () => !alive(killed) && keeperOf() !== undefined && (await listens(port)), WAIT_MS, 5)
  const tookMs = Date.now() - killedAt
  check(
    `a daemon that stood by takes the door as soon as the host’s control socket closes, within ${TAKES_THE_DOOR_WITHIN_MS} ms (it took ${tookMs} ms), and names itself in the record`,
    killed !== undefined && takenOver && tookMs <= TAKES_THE_DOOR_WITHIN_MS && keeperOf() !== firstKeeper,
    JSON.stringify({ killed, kept: kept(), tookMs }),
  )
  check(
    'the phone paired once gets in again with no code, and Tailscale is asked to publish nothing more',
    paired.status === 204 && pairedBefore === 200 && (await viaServe()).status === 200 && published() === 1,
    JSON.stringify({ pairSaid, paired: paired.status, pairedBefore, asked: tailscale.asked() }),
  )

  console.log('§4 the listener of the daemon that keeps the door closes while that daemon lives')
  const losing = keeperOf()
  const recordAt = existsSync(recordPath) ? statSync(recordPath).mtimeMs : 0
  const lostAt = Date.now()
  if (losing !== undefined) process.kill(pidOf(losing), 'SIGUSR2')
  const backAgain = await untilAsync(async () => statSync(recordPath).mtimeMs !== recordAt && keeperOf() !== undefined && (await listens(port)), WAIT_MS, 5)
  const backMs = Date.now() - lostAt
  check(
    `the door is open again for the family within ${TAKES_THE_DOOR_WITHIN_MS} ms (it took ${backMs} ms), kept by that daemon or one that stood by, and the paired phone gets in with no code and nothing published again`,
    losing !== undefined && backAgain && backMs <= TAKES_THE_DOOR_WITHIN_MS && (await viaServe()).status === 200 && published() === 1,
    JSON.stringify({ losing, kept: kept(), backMs, asked: tailscale.asked() }),
  )

  console.log('§5 /phone off, typed in a profile whose daemon does not keep the door')
  const keeping = keeperOf()
  const elsewhere = [...daemons.keys()].find(id => id !== keeping)
  const offSaid = elsewhere === undefined ? '' : typed(elsewhere, 'off')
  const afterOff = kept()
  check(
    'the door closes for the family: the record says off and names no host, nothing listens, and the address is taken off Tailscale',
    offSaid.startsWith('The phone’s door is closed') && afterOff?.on === false && afterOff.host === null && !(await listens(port)) && tailscale.asked().includes('serve --tls-terminated-tcp=443 off'),
    JSON.stringify({ keeping, elsewhere, offSaid, afterOff, asked: tailscale.asked() }),
  )
  const callsAtOff = tailscale.calls()
  const restarted = [1, 2, 4].filter(id => !daemons.has(id))
  for (const id of restarted) await start(id)
  await Bun.sleep(1500)
  const offStill = await listens(port)
  check(
    'while the door is off, a daemon of the family that starts opens nothing and asks Tailscale nothing',
    restarted.length > 0 && !offStill && tailscale.calls() === callsAtOff,
    JSON.stringify({ restarted, offStill, calls: tailscale.asked().slice(callsAtOff) }),
  )

  console.log('§6 profile 4 is removed while its daemon keeps the door')
  tailscale.become('silent')
  const before = tailscale.probes()
  let finished = false
  const opening = saidBeside(4, "await phone.afterTheCard('on', true)").finally(() => { finished = true })
  await untilAsync(() => tailscale.probePending() || finished, WAIT_MS, 5)
  const pending = tailscale.probePending() && !finished && keeperOf() === 4
  const at = Date.now()
  const glance = said(2, `await (async () => {
    const { askTheDoorKeeper } = await import(${JSON.stringify(KEEPER)})
    const reply = await askTheDoorKeeper({ do: 'act', name: 'serve-glance' }, 3000)
    return reply.ok ? JSON.stringify([reply.door.state, reply.result?.reach, reply.result?.answered]) : JSON.stringify(reply)
  })()`)
  const ms = Date.now() - at
  const waiting = tailscale.probePending() && !finished
  await tailscale.answerProbe()
  const onInFour = await opening
  const gets = tailscale.probes() - before
  tailscale.become('running')
  check(
    `while profile 4 turns the door on, profile 2’s window sees the publication before the one GET answers, within 2000 ms (${ms} ms)`,
    pending && ms < 2000 && glance === JSON.stringify(['open', 'ready', false]) && waiting && gets === 1 && onInFour.startsWith('Your phone can reach Mercury now'),
    JSON.stringify({ pending, glance, ms, waiting, gets, opened: onInFour.split('\n')[0], kept: kept() }),
  )
  const fourKeeps = keeperOf() === 4
  const publishedOn = published()
  listed([2, 5])
  const askedAt = Date.now()
  const stillOn = typed(1, '')
  const givenUp = await untilAsync(async () => [1, 2].includes(keeperOf() ?? 0) && (await listens(port)), WAIT_MS, 5)
  const gaveUpMs = Date.now() - askedAt
  check(
    `once profile 4, whose daemon keeps the door, is taken off the list, that daemon lives on and gives the door up, and a daemon of a listed profile takes it (profile ${keeperOf()}’s, ${gaveUpMs} ms after a window next asked): the paired phone gets in with no code, nothing is published again, and /phone in profile 1 says the door is on`,
    onInFour.startsWith('Your phone can reach Mercury now') && fourKeeps && givenUp && alive(pidOf(4)) && (await viaServe()).status === 200 && published() === publishedOn && stillOn.startsWith('The phone’s door is on'),
    JSON.stringify({ onInFour, kept: kept(), stillOn, gaveUpMs, asked: tailscale.asked() }),
  )
  await stop(4)

  console.log('§7 /phone on, typed in a profile whose settings name no phone app or port')
  const publishedBefore = published()
  const onInFive = typed(5, 'on')
  check(
    'the door stays on the family’s port with the family’s app: the window is told the phone can reach Mercury, the paired phone gets in, and nothing is published again',
    onInFive.startsWith('Your phone can reach Mercury now') && (await listens(port)) && (await viaServe()).status === 200 && published() === publishedBefore,
    JSON.stringify({ onInFive, kept: kept(), asked: tailscale.asked().slice(-4) }),
  )

  console.log('§8 what a look from a window costs with 1, 3 and 6 profiles')
  typed(1, 'off')
  await stop(2)
  const onInOne = typed(1, 'on')
  const costs: Record<string, number> = {}
  for (const [count, ids] of [[1, []], [3, [2, 4]], [6, [2, 3, 4, 5, 6]]] as const) {
    listed(ids)
    costs[`${count} from profile 1`] = looked(1)
    if (count > 1) costs[`${count} from profile 2`] = looked(2)
  }
  const median = (key: string): number => costs[key] ?? Number.NaN
  const words = Object.entries(costs).map(([key, ms]) => `${ms.toFixed(1)} ms with ${key}`).join(', ')
  check(
    `a look from a window of the family, kept by profile 1’s daemon, costs no more with 6 profiles than with 1 within ${A_LOOK_GROWS_AT_MOST_MS} ms, from the host’s own profile or another (median of ${LOOKS}): ${words}`,
    onInOne.startsWith('Your phone can reach Mercury now') && Object.values(costs).every(Number.isFinite) && median('6 from profile 1') <= median('1 from profile 1') + A_LOOK_GROWS_AT_MOST_MS && median('6 from profile 2') <= median('1 from profile 1') + A_LOOK_GROWS_AT_MOST_MS,
    JSON.stringify({ onInOne, costs }),
  )

  console.log('§9 /phone off, typed in a window whose profile runs no daemon, while a daemon that stood by is opening the door')
  await start(2)
  const hostBefore = keeperOf()
  const callsBefore = tailscale.calls()
  const claimsOf = new Set<string>()
  const claims = watch(join(first, 'phone-door'), (_event, name) => {
    if (name !== null && String(name).startsWith('host.lock.claim-')) claimsOf.add(String(name).split('-')[1] ?? '')
  })
  writeFileSync(hold, '')
  if (hostBefore !== undefined) {
    const killedHost = pidOf(hostBefore)
    daemons.delete(hostBefore)
    process.kill(killedHost, 'SIGKILL')
  }
  const heldBy = (): number | undefined => readdirSync(scratch).flatMap(name => (name.startsWith('holds-the-listen.') ? [Number(name.split('.').at(-1))] : [])).at(0)
  const takingOver = await untilAsync(() => heldBy() !== undefined, WAIT_MS, 5)
  const off = beside(5, "await phone.phoneAnswer('off')")
  let offAnswered: string | undefined
  void off.said.then(words => (offAnswered = words))
  const offArrived = await untilAsync(() => offAnswered !== undefined || claimsOf.has(String(off.pid)), WAIT_MS, 5)
  const saidWhileOpening = offAnswered
  const releasedAt = Date.now()
  rmSync(hold)
  const offWords = await off.said
  const offMs = Date.now() - releasedAt
  const holds = await untilAsync(async () => kept()?.on === false && kept()?.host === null && !(await listens(port)), WAIT_MS, 5)
  claims.close()
  check(
    `once /phone off says the door is closed, it stays closed: typed in a window whose profile runs no daemon while a daemon that stood by is opening the door (held there by this proof, with the family’s lock), the off ${saidWhileOpening === undefined ? `waited for that daemon and answered ${offMs} ms after this proof let it open` : 'answered before that daemon opened'}; nothing listens afterwards, the record says off and names no host, and the address is taken off Tailscale`,
    hostBefore !== undefined && takingOver && offArrived && offWords.startsWith('The phone’s door is closed') && holds && tailscale.asked().slice(callsBefore).includes('serve --tls-terminated-tcp=443 off'),
    JSON.stringify({ hostBefore, opening: heldBy(), saidWhileOpening, offWords, kept: kept(), listens: await listens(port), asked: tailscale.asked().slice(callsBefore) }),
  )

  console.log('§10 a phone paired to the family’s door sees every profile and reaches each one’s chats')
  writeFileSync(join(first, 'profiles.json'), JSON.stringify({ profiles: [{ id: 2, name: 'Work' }, { id: 4, name: 'Home' }] }))
  for (const id of [1, 2, 4]) if (!daemons.has(id)) await start(id)
  const onForTheFamily = typed(2, 'on')
  const sessions = new Map<number, string>()
  for (const id of [1, 2, 4]) {
    const made = daemons.get(id)
    const begun = made === undefined ? undefined : await ask(made.sock, { op: 'sessionDispatch', proto: 21, auth: made.key, clientMessageId: randomUUID(), workspaceDir: join(rootOf(id), 'work'), prompt: SAY_OK, by: 'operator' })
    sessions.set(id, begun?.sessionId ?? '')
  }
  const host = keeperOf()
  const familyCode = (CODE.exec(typed(host ?? 1, 'pair'))?.slice(1, 4) ?? []).join('')
  const pairedHere = await viaServe({ method: 'POST', body: JSON.stringify({ device: 'pocket-phone', code: familyCode }) })
  const familyCookie = (pairedHere.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
  const phone = doorPhone(`http://127.0.0.1:${port}`, familyCookie, tailscale.address)
  phone.say({ kind: 'hello', wire: 1, device: 'pocket-phone', life: 'one' })
  const directoryNow = (): Directory | undefined => phone.frames.flatMap(frame => (frame.kind === 'directory' ? [frame.directory] : [])).at(-1)
  const chatOfProfile = (id: number) => chatsOf(directoryNow()).find(chat => chatNameOf(chat.id)?.profile === id && chatNameOf(chat.id)?.session === sessions.get(id))
  const seesEvery = await untilAsync(async () => [1, 2, 4].every(id => chatOfProfile(id) !== undefined), WAIT_MS, 25)
  const named = (directoryNow()?.profiles ?? []).map(profile => `${profile.id} ${profile.name} ${profile.folders.flatMap(folder => folder.chats).length}`)
  check(
    'the phone sees every profile of the family by its name, each with the chat begun in it',
    [...sessions.values()].every(session => session !== '') && seesEvery && onForTheFamily.startsWith('Your phone can reach Mercury now') && JSON.stringify(named) === JSON.stringify(['1 Profile 1 1', '2 Work 1', '4 Home 1']),
    JSON.stringify({ onForTheFamily, host, sessions: [...sessions], named, paired: pairedHere.status, frames: phone.frames.map(frame => frame.kind) }),
  )
  const [reading, saying] = [1, 2, 4].filter(id => id !== host)
  const readChat = chatOfProfile(reading ?? 0)
  if (readChat !== undefined) phone.say({ kind: 'watch', chat: readChat.id, after: 0 })
  const readsIt = await untilAsync(async () => phone.entries().some(frame => frame.chat === readChat?.id && frame.entry.is === 'row' && frame.entry.row.type === 'text' && frame.entry.row.text === 'ok'), WAIT_MS, 25)
  check(
    `the chat of a profile whose daemon does not keep the door (profile ${reading}, the door kept by profile ${host}’s daemon) is read from that profile’s own home: the phone that watches it gets its answer`,
    readChat !== undefined && readsIt,
    JSON.stringify({ host, read: readChat?.id, entries: phone.entries().filter(frame => frame.chat === readChat?.id).map(frame => frame.entry.is) }),
  )
  const saidChat = chatOfProfile(saying ?? 0)
  const op = `say-${randomUUID()}`
  if (saidChat !== undefined) phone.say({ kind: 'say', op, chat: saidChat.id, prompt: { type: 'prompt', id: randomUUID(), content: LINE_FOR_ANOTHER, sent_at: new Date().toISOString() } })
  const transcriptOf = (id: number): string => {
    const projects = join(homeOf(id), 'projects')
    const path = (existsSync(projects) ? readdirSync(projects) : []).map(project => join(projects, project, `${sessions.get(id)}.jsonl`)).find(existsSync)
    return path === undefined ? '' : readFileSync(path, 'utf8')
  }
  const reachesIt = await untilAsync(async () => phone.frames.some(frame => frame.kind === 'receipt' && frame.op === op) && transcriptOf(saying ?? 0).includes(LINE_FOR_ANOTHER), WAIT_MS, 25)
  const receipt = phone.frames.find(frame => frame.kind === 'receipt' && frame.op === op)
  check(
    `a line the phone says to a chat of another profile (profile ${saying}) is taken there: one receipt that it was accepted, and the line is in that chat’s transcript in that profile’s home`,
    saidChat !== undefined && reachesIt && receipt?.kind === 'receipt' && receipt.receipt.to === 'say' && receipt.receipt.result.accepted,
    JSON.stringify({ host, said: saidChat?.id, receipt, transcript: transcriptOf(saying ?? 0).length }),
  )
  const facesWrittenElsewhere = [1, 2, 4]
    .filter(id => id !== host)
    .flatMap(id => Object.values((JSON.parse(readFileSync(join(homeOf(id), 'daemon', 'concourse-workers.json'), 'utf8')) as { workers: Record<string, { phoneFace?: string }> }).workers).filter(record => record.phoneFace !== undefined))
  check(
    'the daemon that keeps the door writes nothing into the session records of another profile: the faces it gives their chats are kept in the family’s door folder',
    host !== undefined && facesWrittenElsewhere.length === 0 && [1, 2, 4].every(id => chatOfProfile(id)?.face !== undefined),
    JSON.stringify({ host, facesWrittenElsewhere }),
  )

  console.log('§10b while the window that started the daemon keeping the door is open, a phone acts in another profile whose daemon has just started')
  const settled = async (on: DoorPhone): Promise<void> => {
    let seen = -1
    await untilAsync(async () => {
      const quiet = on.frames.length === seen
      seen = on.frames.length
      return quiet
    }, WAIT_MS, 600)
  }
  const doorKeeper = host ?? 1
  const other = reading ?? 0
  const heardChat = chatOfProfile(other)
  const holdersOf = (words: string): string[] =>
    [1, 2, 4].flatMap(id => {
      const projects = join(homeOf(id), 'projects')
      return (existsSync(projects) ? readdirSync(projects, { withFileTypes: true }) : [])
        .filter(entry => entry.isDirectory())
        .flatMap(entry => readdirSync(join(projects, entry.name)).filter(name => name.endsWith('.jsonl') && readFileSync(join(projects, entry.name, name), 'utf8').includes(words)).map(name => `${id}:${name.slice(0, -'.jsonl'.length)}`))
    })
  const onlyIn = (words: string, id: number, session: string | undefined): boolean => JSON.stringify(holdersOf(words)) === JSON.stringify([`${id}:${session}`])
  const idleFolder = join(rootOf(other), 'idle')
  mkdirSync(idleFolder, { recursive: true })
  const beforeTheRestart = daemons.get(other)
  const idleBegun = beforeTheRestart === undefined ? undefined : await ask(beforeTheRestart.sock, { op: 'sessionDispatch', proto: 21, auth: beforeTheRestart.key, clientMessageId: randomUUID(), workspaceDir: idleFolder, prompt: SAY_OK_IN_THE_IDLE_FOLDER, by: 'operator' })
  await untilAsync(async () => holdersOf(OK_IN_THE_IDLE_FOLDER).length > 0, WAIT_MS, 25)
  const windowOfTheKeeper = join(homeOf(doorKeeper), 'sessions', `${process.pid}.json`)
  writeFileSync(windowOfTheKeeper, JSON.stringify({ pid: process.pid, sessionId: randomUUID(), cwd: rootOf(doorKeeper), startedAt: Date.now(), kind: 'interactive' }), { mode: 0o600 })
  await stop(other)
  await start(other)
  const sentFromThePhone = (id: string, words: string) => ({ type: 'prompt', id, content: words, sent_at: new Date().toISOString(), origin: { kind: 'phone', device: 'pocket-phone' } })
  const aLine = (chat: string | undefined, words: string) => {
    const id = randomUUID()
    return { kind: 'say', op: id, chat, prompt: sentFromThePhone(id, words) }
  }
  const aStart = (folder: string | undefined, words: string) => {
    const id = randomUUID()
    return { kind: 'start', op: id, profile: String(other), folder, prompt: sentFromThePhone(id, words) }
  }
  const receiptsOf = (on: DoorPhone, op: string) => on.frames.flatMap(frame => (frame.kind === 'receipt' && frame.op === op ? [frame.receipt] : []))
  const receiptOf = async (on: DoorPhone, op: string, count = 1) => {
    await untilAsync(async () => receiptsOf(on, op).length >= count, WAIT_MS, 25)
    return receiptsOf(on, op)[count - 1]
  }
  type Told = ReturnType<typeof receiptsOf>[number] | undefined
  const accepted = (told: Told): boolean => told?.to === 'say' && told.result.accepted
  const saidBefore = (told: Told): boolean => told?.to === 'say' && told.result.accepted === false && told.result.reason === 'duplicate'
  const begunAs = (told: Told) => (told?.to === 'start' ? told.chat : undefined)
  const entriesIn = (on: DoorPhone, chat: string | undefined) => on.entries().filter(frame => frame.chat === chat).map(frame => frame.entry)
  const takenIn = (on: DoorPhone, chat: string | undefined, id: string): number => new Set(on.entries().filter(frame => frame.chat === chat && frame.entry.is === 'prompt' && frame.entry.prompt.id === id).map(frame => frame.n)).size
  const answeredIn = (on: DoorPhone, chat: string | undefined, words: string): boolean => entriesIn(on, chat).some(entry => entry.is === 'row' && entry.row.type === 'text' && entry.row.text === words)
  const askIn = (on: DoorPhone, chat: string | undefined) => entriesIn(on, chat).flatMap(entry => (entry.is === 'ask' ? [entry] : [])).at(-1)
  const startedTurnsIn = (on: DoorPhone, chat: string | undefined): string[] => entriesIn(on, chat).flatMap(entry => (entry.is === 'row' && entry.row.type === 'turn' && entry.row.state === 'started' ? [entry.row.turn_id] : []))
  const recordOf = (id: number, session: string | undefined) => {
    try {
      return Object.values((JSON.parse(readFileSync(join(homeOf(id), 'daemon', 'concourse-workers.json'), 'utf8')) as { workers: Record<string, { sessionId?: string; endedAt?: number; parkedAt?: number; phoneHold?: { pid: number; letGo?: string } }> }).workers).find(rec => rec.sessionId === session && rec.endedAt === undefined)
    } catch {
      return undefined
    }
  }
  const asksStandingIn = (id: number, session: string | undefined): number => {
    try {
      return (JSON.parse(readFileSync(join(homeOf(id), 'daemon', 'session-asks', `${session}.json`), 'utf8')) as { asks: unknown[] }).asks.length
    } catch {
      return 0
    }
  }

  const through = aLine(heardChat?.id, THROUGH_THE_KEEPER)
  if (heardChat !== undefined) phone.say(through)
  await untilAsync(async () => receiptsOf(phone, through.op).length > 0 && (!accepted(receiptsOf(phone, through.op)[0]) || answeredIn(phone, heardChat?.id, HEARD_THROUGH_THE_KEEPER)), WAIT_MS, 25)
  await settled(phone)
  const toldThrough = receiptsOf(phone, through.op)
  check(
    `while the window that started profile ${doorKeeper}’s daemon, which keeps the door, is open, the first line the phone says to profile ${other}’s chat after that profile’s daemon started again is delivered there: one receipt that it was accepted, the line taken in that chat once and in no other, and the chat’s answer reaches the phone`,
    heardChat !== undefined && toldThrough.length === 1 && accepted(toldThrough[0]) && takenIn(phone, heardChat.id, through.prompt.id) === 1 && answeredIn(phone, heardChat.id, HEARD_THROUGH_THE_KEEPER) && onlyIn(THROUGH_THE_KEEPER, other, sessions.get(other)),
    JSON.stringify({ doorKeeper, other, receipts: toldThrough, taken: takenIn(phone, heardChat?.id, through.prompt.id), holders: holdersOf(THROUGH_THE_KEEPER) }),
  )
  if (heardChat !== undefined) phone.say(through)
  const toldAgain = heardChat === undefined ? undefined : await receiptOf(phone, through.op, 2)
  await settled(phone)
  check(
    'the same line sent again under the same op and id, as the phone sends it again when no receipt came, is answered as said before and is taken no second time',
    receiptsOf(phone, through.op).length === 2 && accepted(receiptsOf(phone, through.op)[0]) && saidBefore(toldAgain) && takenIn(phone, heardChat?.id, through.prompt.id) === 1 && onlyIn(THROUGH_THE_KEEPER, other, sessions.get(other)),
    JSON.stringify({ receipts: receiptsOf(phone, through.op), taken: takenIn(phone, heardChat?.id, through.prompt.id), holders: holdersOf(THROUGH_THE_KEEPER) }),
  )
  const receiptFrames = phone.frames.filter(frame => frame.kind === 'receipt' && frame.op === through.op)
  saveFrames({
    'sibling-say': through,
    'sibling-receipt': receiptFrames[0],
    'sibling-prompt': phone.entries().find(frame => frame.chat === heardChat?.id && frame.entry.is === 'prompt' && frame.entry.prompt.id === through.prompt.id),
    'sibling-reply': phone.entries().find(frame => frame.chat === heardChat?.id && frame.entry.is === 'row' && frame.entry.row.type === 'text' && frame.entry.row.text === HEARD_THROUGH_THE_KEEPER),
    'sibling-retry': receiptFrames[1],
  })

  const switchOp = `keeper-${randomUUID()}`
  if (heardChat !== undefined) phone.say({ kind: 'set_model', op: switchOp, chat: heardChat.id, model: 'claude-haiku-4-5' })
  const toldSwitch = await receiptOf(phone, switchOp)
  const switched = toldSwitch?.to === 'set_model' && (await untilAsync(async () => chatOfProfile(other)?.model === 'claude-haiku-4-5', WAIT_MS, 25))
  check(
    `the model the phone picks for profile ${other}’s chat is switched there: the receipt says set and the directory shows the chat on that model`,
    toldSwitch?.to === 'set_model' && toldSwitch.result.model === 'claude-haiku-4-5' && switched,
    JSON.stringify({ receipt: toldSwitch, model: chatOfProfile(other)?.model }),
  )

  const idleFolderId = (): string | undefined => directoryNow()?.profiles.find(profile => profile.id === String(other))?.folders.find(folder => folder.chats.some(chat => chatNameOf(chat.id)?.session === idleBegun?.sessionId))?.id
  await untilAsync(async () => idleFolderId() !== undefined, WAIT_MS, 25)
  const begin = aStart(idleFolderId(), BEGUN_THROUGH_THE_KEEPER)
  if (begin.folder !== undefined) phone.say(begin)
  const begunChat = begunAs(await receiptOf(phone, begin.op))
  if (begunChat !== undefined) {
    phone.say({ kind: 'watch', chat: begunChat, after: 0 })
    await untilAsync(async () => answeredIn(phone, begunChat, ANSWERED_THROUGH_THE_KEEPER), WAIT_MS, 25)
  }
  await settled(phone)
  const begun = begunChat === undefined ? null : chatNameOf(begunChat)
  check(
    `a chat the phone begins in profile ${other}’s idle folder is begun there once: the receipt names a new chat of that profile, its first line is taken in it once and in no other chat, and its answer reaches the phone`,
    begun?.profile === other && begun.session !== idleBegun?.sessionId && receiptsOf(phone, begin.op).length === 1 && takenIn(phone, begunChat, begin.prompt.id) === 1 && answeredIn(phone, begunChat, ANSWERED_THROUGH_THE_KEEPER) && onlyIn(BEGUN_THROUGH_THE_KEEPER, other, begun.session),
    JSON.stringify({ folder: begin.folder, receipts: receiptsOf(phone, begin.op), begun, taken: takenIn(phone, begunChat, begin.prompt.id), holders: holdersOf(BEGUN_THROUGH_THE_KEEPER) }),
  )
  if (begin.folder !== undefined) phone.say(begin)
  const toldBegunAgain = begin.folder === undefined ? undefined : await receiptOf(phone, begin.op, 2)
  await settled(phone)
  check(
    'the same beginning sent again under the same op and id names the same chat, and no second chat is begun',
    begunChat !== undefined && receiptsOf(phone, begin.op).length === 2 && begunAs(toldBegunAgain) === begunChat && takenIn(phone, begunChat, begin.prompt.id) === 1 && onlyIn(BEGUN_THROUGH_THE_KEEPER, other, begun?.session),
    JSON.stringify({ receipts: receiptsOf(phone, begin.op), holders: holdersOf(BEGUN_THROUGH_THE_KEEPER) }),
  )

  const turnsBefore = startedTurnsIn(phone, begunChat).length
  const toStop = aLine(begunChat, ASK_TO_INTERRUPT)
  if (begunChat !== undefined) phone.say(toStop)
  await untilAsync(async () => receiptsOf(phone, toStop.op).length > 0 && (!accepted(receiptsOf(phone, toStop.op)[0]) || askIn(phone, begunChat) !== undefined), begunChat === undefined ? 0 : WAIT_MS, 25)
  const running = startedTurnsIn(phone, begunChat).length > turnsBefore ? startedTurnsIn(phone, begunChat).at(-1) : undefined
  const stopOp = `keeper-${randomUUID()}`
  if (running !== undefined) phone.say({ kind: 'interrupt', op: stopOp, chat: begunChat, turn: running })
  const toldStop = running === undefined ? undefined : await receiptOf(phone, stopOp)
  const interruptedTurnEnded = await untilAsync(async () => entriesIn(phone, begunChat).some(entry => entry.is === 'row' && entry.row.type === 'outcome' && entry.row.turn_id === running && entry.row.status === 'interrupted'), running === undefined ? 0 : WAIT_MS, 25)
  check(
    `the phone stops the turn at work in that new chat while its ask stands: the receipt says interrupted, the turn ends as interrupted, and nothing is written`,
    accepted(receiptsOf(phone, toStop.op)[0]) && running !== undefined && toldStop?.to === 'interrupt' && toldStop.result.interrupted === true && interruptedTurnEnded && !existsSync(join(scratch, 'written-while-stopped.txt')),
    JSON.stringify({ said: receiptsOf(phone, toStop.op), running, receipt: toldStop, interruptedTurnEnded }),
  )

  if (heardChat !== undefined) phone.say({ kind: 'watch', chat: heardChat.id, after: 0 })
  const asking = aLine(heardChat?.id, ASK_THROUGH_THE_KEEPER)
  if (heardChat !== undefined) phone.say(asking)
  await untilAsync(async () => receiptsOf(phone, asking.op).length > 0 && (!accepted(receiptsOf(phone, asking.op)[0]) || askIn(phone, heardChat?.id) !== undefined), WAIT_MS, 25)
  const standing = askIn(phone, heardChat?.id)
  const queued = aLine(heardChat?.id, QUEUED_THROUGH_THE_KEEPER)
  if (standing !== undefined) phone.say(queued)
  const queuedSeen = (): boolean => entriesIn(phone, heardChat?.id).some(entry => entry.is === 'queued' && entry.prompt.id === queued.prompt.id)
  await untilAsync(async () => receiptsOf(phone, queued.op).length > 0 && (!accepted(receiptsOf(phone, queued.op)[0]) || queuedSeen() || takenIn(phone, heardChat?.id, queued.prompt.id) > 0), standing === undefined ? 0 : WAIT_MS, 25)
  const heldSession = sessions.get(other)
  const heldWhileAsking = recordOf(other, heldSession)?.phoneHold
  const asksWhileAsking = asksStandingIn(other, heldSession)
  check(
    `the ask the phone sees in profile ${other}’s chat, where no window is open, stands open for it: it asks to write the file the turn named, profile ${other}’s own daemon holds that chat for the phone, and a line the phone says meanwhile waits behind the ask`,
    standing?.request.kind === 'tool' && standing.request.tool_name === 'Write' && standing.request.input.file_path === join(scratch, 'written-through-the-keeper.txt') && heldWhileAsking?.pid === pidOf(other) && heldWhileAsking.letGo === undefined && asksWhileAsking === 1 && queuedSeen(),
    JSON.stringify({ ask: standing?.request ?? null, hold: heldWhileAsking ?? null, asks: asksWhileAsking, queued: queuedSeen(), taken: takenIn(phone, heardChat?.id, queued.prompt.id) }),
  )

  const busyFolder = directoryNow()?.profiles.find(profile => profile.id === String(other))?.folders.find(folder => folder.chats.some(chat => chat.id === heardChat?.id))?.id
  const held = aStart(busyFolder, HELD_THROUGH_THE_KEEPER)
  const busy = busyFolder !== undefined && standing !== undefined && asksWhileAsking === 1
  if (busy) phone.say(held)
  const toldHeld = busy ? await receiptOf(phone, held.op) : undefined
  await settled(phone)
  const asksAfterStart = asksStandingIn(other, heldSession)
  check(
    `a chat the phone begins in profile ${other}’s folder while that ask keeps the folder busy and it has no git is held there and taken back: one receipt that it was not delivered, saying the folder needs git, and no session is begun with it`,
    asksAfterStart === 1 && toldHeld?.to === 'not_delivered' && toldHeld.words === NEEDS_GIT && receiptsOf(phone, held.op).length === 1 && holdersOf(HELD_THROUGH_THE_KEEPER).length === 0,
    JSON.stringify({ folder: busyFolder, asksWhileAsking, asksAfterStart, receipts: receiptsOf(phone, held.op), holders: holdersOf(HELD_THROUGH_THE_KEEPER) }),
  )

  const takeBackOp = `keeper-${randomUUID()}`
  if (heardChat !== undefined) phone.say({ kind: 'withdraw', op: takeBackOp, chat: heardChat.id, id: queued.prompt.id })
  const toldTakeBack = await receiptOf(phone, takeBackOp)
  await settled(phone)
  check(
    'the phone takes that waiting line back: the receipt says withdrawn with its words, and the line is never taken',
    accepted(receiptsOf(phone, queued.op)[0]) && toldTakeBack?.to === 'withdraw' && toldTakeBack.result.withdrawn === true && toldTakeBack.result.text === QUEUED_THROUGH_THE_KEEPER && takenIn(phone, heardChat?.id, queued.prompt.id) === 0,
    JSON.stringify({ asked: receiptsOf(phone, asking.op), said: receiptsOf(phone, queued.op), receipt: toldTakeBack, taken: takenIn(phone, heardChat?.id, queued.prompt.id) }),
  )
  const denyOp = `keeper-${randomUUID()}`
  if (standing !== undefined) phone.say({ kind: 'answer', op: denyOp, chat: heardChat?.id, ask: standing.id, answer: { outcome: 'deny' } })
  const toldDeny = standing === undefined ? undefined : await receiptOf(phone, denyOp)
  const settledBy = () => entriesIn(phone, heardChat?.id).flatMap(entry => (entry.is === 'settled' && entry.ask === standing?.id ? [entry.by] : []))
  await untilAsync(async () => settledBy().length > 0, toldDeny?.to === 'answer' ? WAIT_MS : 0, 25)
  await settled(phone)
  const byThisPhone = settledBy()[0]
  check(
    'the phone denies that ask: the answer is taken, the ask is settled once and by this phone, and nothing is written',
    standing !== undefined && toldDeny?.to === 'answer' && toldDeny.taken === true && settledBy().length === 1 && byThisPhone?.kind === 'phone' && byThisPhone.device === 'pocket-phone' && !existsSync(join(scratch, 'written-through-the-keeper.txt')),
    JSON.stringify({ asked: receiptsOf(phone, asking.op), receipt: toldDeny, settledBy: settledBy() }),
  )
  const letGoAtRest = await untilAsync(async () => {
    const hold = recordOf(other, heldSession)?.phoneHold
    return hold === undefined || hold.letGo !== undefined
  }, WAIT_MS, 25)
  const otherNow = daemons.get(other)
  const askedOnceLetGo = otherNow === undefined || heldSession === undefined ? undefined : await ask(otherNow.sock, { op: 'sessionDispatch', proto: 21, auth: otherNow.key, clientMessageId: randomUUID(), workspaceDir: join(rootOf(other), 'work'), targetSessionId: heldSession, prompt: ASK_ONCE_LET_GO, by: 'operator' })
  const deniedAtOnce = await untilAsync(async () => holdersOf(DENIED_ONCE_LET_GO).length > 0, askedOnceLetGo?.ok === true ? WAIT_MS : 0, 25)
  check(
    `once that chat rests, profile ${other}’s daemon lets it go as it lets go of any chat with nobody there: the phone’s hold on it ends, and an ask that a line from the computer raises there is denied at once, so nothing is written`,
    letGoAtRest && askedOnceLetGo?.ok === true && deniedAtOnce && onlyIn(DENIED_ONCE_LET_GO, other, heldSession) && !existsSync(join(scratch, 'written-once-let-go.txt')),
    JSON.stringify({ hold: recordOf(other, heldSession)?.phoneHold ?? null, asked: askedOnceLetGo ?? null, deniedAtOnce }),
  )

  const idleChat = chatsOf(directoryNow()).find(chat => chatNameOf(chat.id)?.session === idleBegun?.sessionId)?.id
  const archiveOp = `keeper-${randomUUID()}`
  if (idleChat !== undefined) phone.say({ kind: 'archive', op: archiveOp, chat: idleChat })
  const toldArchive = idleChat === undefined ? undefined : await receiptOf(phone, archiveOp)
  const archived = toldArchive?.to === 'archive' && (await untilAsync(async () => !chatsOf(directoryNow()).some(chat => chat.id === idleChat), WAIT_MS, 25))
  check(
    `the phone archives profile ${other}’s idle chat: the receipt names that chat, and it leaves the directory`,
    idleChat !== undefined && toldArchive?.to === 'archive' && toldArchive.chat === idleChat && archived,
    JSON.stringify({ chat: idleChat, receipt: toldArchive, archived }),
  )

  const ownChat = chatOfProfile(doorKeeper)
  const own = aLine(ownChat?.id, OWN_WHILE_THE_WINDOW_IS_OPEN)
  if (ownChat !== undefined) phone.say(own)
  await untilAsync(async () => receiptsOf(phone, own.op).length > 0 && (!accepted(receiptsOf(phone, own.op)[0]) || holdersOf(HEARD_IN_THE_KEEPER).length > 0), WAIT_MS, 25)
  check(
    `a line the phone says meanwhile to the chat of profile ${doorKeeper}, whose daemon keeps the door, is taken there as before`,
    ownChat !== undefined && receiptsOf(phone, own.op).length === 1 && accepted(receiptsOf(phone, own.op)[0]) && onlyIn(OWN_WHILE_THE_WINDOW_IS_OPEN, doorKeeper, sessions.get(doorKeeper)) && onlyIn(HEARD_IN_THE_KEEPER, doorKeeper, sessions.get(doorKeeper)),
    JSON.stringify({ receipts: receiptsOf(phone, own.op), holders: holdersOf(OWN_WHILE_THE_WINDOW_IS_OPEN), answered: holdersOf(HEARD_IN_THE_KEEPER) }),
  )

  await stop(other)
  const cold = aLine(heardChat?.id, SAID_WHILE_COLD)
  if (heardChat !== undefined) phone.say(cold)
  const coldStart = aStart(begin.folder, BEGUN_WHILE_COLD)
  if (coldStart.folder !== undefined) phone.say(coldStart)
  const toldCold = await receiptOf(phone, cold.op)
  const toldColdStart = coldStart.folder === undefined ? undefined : await receiptOf(phone, coldStart.op)
  const absentWhileCold = holdersOf(SAID_WHILE_COLD).length === 0 && holdersOf(BEGUN_WHILE_COLD).length === 0
  const nameOfOther = directoryNow()?.profiles.find(profile => profile.id === String(other))?.name
  phone.hangUp()
  await start(other)
  const back = doorPhone(`http://127.0.0.1:${port}`, familyCookie, tailscale.address)
  back.say({ kind: 'hello', wire: 1, device: 'pocket-phone', life: 'ten-b' })
  const warm = aLine(heardChat?.id, SAID_WHILE_COLD)
  const warmStart = aStart(begin.folder, BEGUN_WHILE_COLD)
  if (heardChat !== undefined) {
    back.say({ kind: 'watch', chat: heardChat.id, after: 0 })
    back.say(warm)
  }
  if (warmStart.folder !== undefined) back.say(warmStart)
  await untilAsync(async () => receiptsOf(back, warm.op).length > 0 && (!accepted(receiptsOf(back, warm.op)[0]) || answeredIn(back, heardChat?.id, HEARD_AFTER_COLD)), heardChat === undefined ? 0 : WAIT_MS, 25)
  const warmBegun = warmStart.folder === undefined ? undefined : begunAs(await receiptOf(back, warmStart.op))
  if (warmBegun !== undefined) {
    back.say({ kind: 'watch', chat: warmBegun, after: 0 })
    await untilAsync(async () => answeredIn(back, warmBegun, ANSWERED_AFTER_COLD), WAIT_MS, 25)
  }
  await settled(back)
  const toldWarm = receiptsOf(back, warm.op)
  check(
    `while profile ${other}’s daemon is down, a line the phone says to its chat is answered truly, as not delivered because Mercury is not running for that profile, and is not taken; once that daemon has started again, the phone comes back with a new life and sends those words again as a new line, as the phone sends again after a line was not delivered: it is accepted and taken there once, and the line that was not delivered never is`,
    toldCold?.to === 'not_delivered' && toldCold.words === `Mercury is not running for ${nameOfOther} on the computer, so the line was not delivered.` && absentWhileCold && toldWarm.length === 1 && accepted(toldWarm[0]) && takenIn(back, heardChat?.id, warm.prompt.id) === 1 && takenIn(back, heardChat?.id, cold.prompt.id) === 0 && answeredIn(back, heardChat?.id, HEARD_AFTER_COLD) && onlyIn(SAID_WHILE_COLD, other, sessions.get(other)),
    JSON.stringify({ told: toldCold, nameOfOther, receipts: toldWarm, absentWhileCold, taken: [takenIn(back, heardChat?.id, cold.prompt.id), takenIn(back, heardChat?.id, warm.prompt.id)], holders: holdersOf(SAID_WHILE_COLD) }),
  )
  const warmName = warmBegun === undefined ? null : chatNameOf(warmBegun)
  check(
    `while profile ${other}’s daemon is down, a chat the phone begins in its folder where no window is open is answered truly, as not begun because Mercury is not running for that profile; once that daemon has started again, the phone begins it again as a new chat: one chat of that profile is begun, its first line is taken there once, and its first answer reaches the phone`,
    toldColdStart?.to === 'not_delivered' && toldColdStart.words === `Mercury is not running for ${nameOfOther} on the computer, so the chat was not begun.` && warmName?.profile === other && receiptsOf(back, warmStart.op).length === 1 && takenIn(back, warmBegun, warmStart.prompt.id) === 1 && answeredIn(back, warmBegun, ANSWERED_AFTER_COLD) && onlyIn(BEGUN_WHILE_COLD, other, warmName.session),
    JSON.stringify({ told: toldColdStart, receipts: receiptsOf(back, warmStart.op), begun: warmName, taken: takenIn(back, warmBegun, warmStart.prompt.id), holders: holdersOf(BEGUN_WHILE_COLD) }),
  )
  const offAsk = () => entriesIn(back, heardChat?.id).flatMap(entry => (entry.is === 'ask' && entry.request.kind === 'tool' && entry.request.input.file_path === join(scratch, 'written-before-off.txt') ? [entry] : []))[0]
  const beforeOff = aLine(heardChat?.id, ASK_BEFORE_OFF)
  if (heardChat !== undefined) {
    const after = back.entries().filter(frame => frame.chat === heardChat.id).at(-1)?.n ?? 0
    back.say({ kind: 'watch', chat: heardChat.id, after })
    back.say(beforeOff)
  }
  await untilAsync(async () => receiptsOf(back, beforeOff.op).length > 0 && (!accepted(receiptsOf(back, beforeOff.op)[0]) || offAsk() !== undefined), heardChat === undefined ? 0 : WAIT_MS, 25)
  const openBeforeOff = await untilAsync(async () => asksStandingIn(other, heldSession) === 1 && recordOf(other, heldSession)?.phoneHold?.pid === pidOf(other), offAsk() === undefined ? 0 : WAIT_MS, 25)
  rmSync(windowOfTheKeeper, { force: true })
  typed(doorKeeper, 'off')
  await untilAsync(async () => !(await listens(port)), WAIT_MS, 5)
  const abandoned = await untilAsync(async () => {
    const rec = recordOf(other, heldSession)
    return rec?.phoneHold === undefined && rec?.parkedAt !== undefined && asksStandingIn(other, heldSession) === 0
  }, WAIT_MS, 25)
  check(
    `a paired ask that stands open in profile ${other}’s chat, where no window is open, is abandoned once the family’s door is turned off: that profile’s daemon lets the chat go, the ask is withdrawn, the session is parked, and what was asked is never written`,
    accepted(receiptsOf(back, beforeOff.op)[0]) && offAsk() !== undefined && openBeforeOff && abandoned && !existsSync(join(scratch, 'written-before-off.txt')) && holdersOf(WENT_ON_AFTER_OFF).length === 0,
    JSON.stringify({ said: receiptsOf(back, beforeOff.op), ask: offAsk()?.id ?? null, openBeforeOff, abandoned, parked: recordOf(other, heldSession)?.parkedAt !== undefined, held: recordOf(other, heldSession)?.phoneHold !== undefined, asks: asksStandingIn(other, heldSession) }),
  )
  back.hangUp()
  typed(doorKeeper, 'on')
  await untilAsync(async () => (await listens(port)) && keeperOf() !== undefined, WAIT_MS, 25)

  console.log('§11 the family’s record stops naming the daemon that keeps the door, as a hand edit of it would leave it')
  const keepingStill = keeperOf()
  const unnamedAt = Date.now()
  staged({ host: null })
  const heard = EVERY_DAEMON_DEAF || (await untilAsync(() => keeperOf() === keepingStill, WAIT_MS, 5))
  const heardMs = Date.now() - unnamedAt
  const typedIn = [1, 2, 4].find(id => id !== keepingStill && daemons.has(id)) ?? 1
  const onElsewhere = typed(typedIn, 'on')
  const answeredAt = Date.now()
  const namedAgain = heard && (await untilAsync(() => keeperOf() === keepingStill, TAKES_THE_DOOR_WITHIN_MS, 5))
  const namedMs = EVERY_DAEMON_DEAF ? Date.now() - answeredAt : heardMs
  check(
    EVERY_DAEMON_DEAF
      ? `no daemon hears the edit, so it stands until a window asks: /phone on typed in profile ${typedIn} says the phone can reach Mercury, and within ${TAKES_THE_DOOR_WITHIN_MS} ms of that answer (it took ${namedMs} ms) the daemon that keeps the door names itself in the record again; the record stays on, and the paired phone gets in`
      : `the daemon that keeps the door names itself in the record again within ${TAKES_THE_DOOR_WITHIN_MS} ms (it took ${namedMs} ms); /phone on typed in profile ${typedIn} then says the phone can reach Mercury, the record stays on, the same daemon keeps the door, and the paired phone gets in`,
    keepingStill !== undefined && namedAgain && namedMs <= TAKES_THE_DOOR_WITHIN_MS && onElsewhere.startsWith('Your phone can reach Mercury now') && kept()?.on === true && keeperOf() === keepingStill && (await viaServe()).status === 200,
    JSON.stringify({ keepingStill, namedMs, onElsewhere, kept: kept() }),
  )

  const keeperNow = keeperOf()
  const lockedOut = await familyDoorLock(join(first, 'phone-door'))
  staged({ host: null })
  const lookingIn = [1, 2, 4].find(id => id !== keeperNow && daemons.has(id)) ?? 1
  const toldWhileUnnamed = typed(lookingIn, '')
  await lockedOut?.release()
  const namedOnceFree = await untilAsync(() => keeperOf() === keeperNow, WAIT_MS, 5)
  check(
    `while the record names no host and the daemon that keeps the door cannot write it, /phone typed in profile ${lookingIn} says profile ${keeperNow}’s Mercury daemon keeps the door, never another program; once the record can be written that daemon names itself again`,
    keeperNow !== undefined && lockedOut !== null && toldWhileUnnamed.split('\n')[0] === `The phone’s door is open on this computer, kept by profile ${keeperNow}’s Mercury daemon: type /phone in a moment to see where it stands.` && namedOnceFree,
    JSON.stringify({ keeperNow, toldWhileUnnamed, kept: kept() }),
  )

  console.log('§11b the family’s record turns unreadable between two reads of a daemon that is opening the door')
  const keeperGarbled = keeperOf()
  const recordWhole = readFileSync(recordPath, 'utf8')
  const pidsBefore = [...daemons.keys()].map(id => [id, pidOf(id)] as const)
  const lockedForIt = await familyDoorLock(join(first, 'phone-door'))
  staged({ host: null })
  await new Promise(resolve => setTimeout(resolve, 1000))
  writeFileSync(`${recordPath}.garbled`, '{ "on": true, "host"')
  renameSync(`${recordPath}.garbled`, recordPath)
  await lockedForIt?.release()
  await new Promise(resolve => setTimeout(resolve, 3000))
  const livedThrough = pidsBefore.filter(([, pid]) => alive(pid)).map(([id]) => id)
  const stillListens = await listens(port)
  writeFileSync(`${recordPath}.whole`, recordWhole)
  renameSync(`${recordPath}.whole`, recordPath)
  const namedAgainAfter = await untilAsync(async () => keeperOf() === keeperGarbled, WAIT_MS, 25)
  check(
    'every daemon of the family lives through the record turning unreadable while it waits to open the door, the door stays open, and once the record reads again the daemon that keeps it is named there',
    lockedForIt !== null && livedThrough.length === pidsBefore.length && stillListens && namedAgainAfter,
    JSON.stringify({ livedThrough, before: pidsBefore.map(([id]) => id), stillListens, kept: kept() }),
  )

  console.log('§12 a Mercury daemon of the version before keeps the door on the family’s port, the family’s record is the copy of its own, and only profile 4’s settings name the phone app')
  for (const id of [1, 2]) writeFileSync(join(homeOf(id), 'settings.json'), JSON.stringify({ phone: { port } }))
  const stopEvery = async (): Promise<void> => {
    const keeping = keeperOf()
    for (const id of [...daemons.keys()].filter(id => id !== keeping)) await stop(id)
    if (keeping !== undefined) await stop(keeping)
    await untilAsync(async () => !(await listens(port)), WAIT_MS, 5)
  }
  const earlierDaemon = async (): Promise<ChildProcess> => {
    const made = spawn(process.execPath, ['-e', AN_EARLIER_DAEMON, String(port), join(homeOf(4), 'daemon')], { stdio: 'ignore' })
    strangers.push(made)
    await untilAsync(async () => (await listens(port)) && existsSync(join(homeOf(4), 'daemon', 'daemon.json')) && (JSON.parse(readFileSync(join(homeOf(4), 'daemon', 'daemon.json'), 'utf8')) as { pid?: number }).pid === made.pid, WAIT_MS, 5)
    return made
  }
  await stopEvery()
  const versionBefore = await earlierDaemon()
  staged({ on: true, offRequested: undefined, host: null, app: null })
  await Promise.all([start(1), start(2)])
  const publishedBeforeEarlier = published()
  const pairBefore = typed(2, 'pair')
  const onBefore = typed(2, 'on')
  const lookedBefore = typed(1, '').split('\n')[0]
  const whileEarlier = kept()
  check(
    '/phone, /phone pair and /phone on, typed in windows of this version whose settings name no phone app while that daemon keeps the door (it answers as the version before answers, one switch and all), say the door is kept by a Mercury daemon of the version before, and write nothing: the record still says on and names no host, and Tailscale is asked to publish nothing',
    pairBefore === KEPT_BY_THE_VERSION_BEFORE && onBefore === KEPT_BY_THE_VERSION_BEFORE && lookedBefore === KEPT_BY_THE_VERSION_BEFORE && whileEarlier?.on === true && (whileEarlier.host ?? null) === null && published() === publishedBeforeEarlier,
    JSON.stringify({ pairBefore, onBefore, lookedBefore, whileEarlier }),
  )
  const looksBy = (id: number): number => (existsSync(listenerLooks) ? readFileSync(listenerLooks, 'utf8').split('\n').filter(line => line === String(pidOf(id))).length : 0)
  const beforeGlances = looksBy(1)
  const firstAnswered = glanced(1)
  const firstGlances = looksBy(1) - beforeGlances
  versionBefore.kill('SIGKILL')
  await untilAsync(async () => !(await listens(port)), WAIT_MS, 5)
  const beforeChange = looksBy(1)
  const anotherBefore = await earlierDaemon()
  const nextAnswered = glanced(1)
  const sinceChange = looksBy(1) - beforeChange
  check(
    `${LOOKS} glances of a window’s rail at the door, more than a minute of them at one each 10 s, while that daemon keeps the port check the listener in profile 1’s daemon ${firstGlances} time(s); once another daemon of the version before holds the port, it and the next ${LOOKS} glances check it ${sinceChange} time(s)`,
    firstAnswered === LOOKS && nextAnswered === LOOKS && firstGlances <= 1 && sinceChange === 1,
    JSON.stringify({ firstAnswered, nextAnswered, firstGlances, sinceChange }),
  )
  anotherBefore.kill('SIGKILL')
  await untilAsync(async () => !(await listens(port)), WAIT_MS, 5)
  const onWithTheFamilysApp = typed(2, 'on')
  const movedOver = await untilAsync(async () => keeperOf() !== undefined && (await listens(port)), WAIT_MS, 5)
  check(
    `when that daemon ends, /phone on typed in profile 2, whose settings name no phone app, opens the family’s door with the app the family’s folder serves (kept by profile ${keeperOf()}’s daemon), and the phone paired before gets in with no code`,
    onWithTheFamilysApp.startsWith('Your phone can reach Mercury now') && movedOver && kept()?.on === true && (await viaServe()).status === 200,
    JSON.stringify({ onWithTheFamilysApp, kept: kept(), listens: await listens(port) }),
  )
  await start(4)

  console.log('§12b /phone off, typed in a window of this version while the daemon of the version before keeps the door')
  await stopEvery()
  const closing = await earlierDaemon()
  staged({ on: true, offRequested: undefined, host: null, app: null })
  await Promise.all([start(1), start(2)])
  const offBeside = typed(1, 'off')
  const closedThere = existsSync(join(homeOf(4), 'daemon', 'closed-by-a-window'))
  check(
    'the window has that daemon close its door and says the door is closed: nothing listens, and the record says off',
    offBeside.startsWith('The phone’s door is closed') && closedThere && !(await listens(port)) && kept()?.on === false,
    JSON.stringify({ offBeside, closedThere, listens: await listens(port), kept: kept() }),
  )
  closing.kill('SIGKILL')
  const stopped = await earlierDaemon()
  stopped.kill('SIGSTOP')
  staged({ on: true, offRequested: undefined, host: null, app: null })
  const offAt = Date.now()
  const offUnanswered = typed(1, 'off')
  const stoppedOffMs = Date.now() - offAt
  check(
    `when that daemon is stopped and answers nothing, the off says within ${STOPPED_OFF_WITHIN_MS} ms (${stoppedOffMs} ms) which profile’s daemon still keeps the door open and the one thing that closes it, never that it closes by itself, and the record says off`,
    stoppedOffMs <= STOPPED_OFF_WITHIN_MS && offUnanswered === stillKeptBy(4) && kept()?.on === false && (await listens(port)),
    JSON.stringify({ offUnanswered, stoppedOffMs, kept: kept() }),
  )
  const lookedBesideStopped = typed(2, '').split('\n')[0]
  check(
    'after that off, /phone typed in a window of another profile says the same for as long as that daemon keeps the door open, never that no phone can reach Mercury',
    lookedBesideStopped === stillKeptBy(4) && (await listens(port)),
    JSON.stringify({ lookedBesideStopped, listens: await listens(port) }),
  )
  stopped.kill('SIGCONT')
  stopped.kill('SIGKILL')
  await untilAsync(async () => !(await listens(port)), WAIT_MS, 5)
  await start(4)

  console.log('§12c /phone off, typed in a window of another profile while the daemon of this version that keeps the door is stopped and answers nothing')
  type SaidIn = { readonly said: string; readonly ms: number }
  const timed = (say: () => string): SaidIn => {
    const at = Date.now()
    const said = say()
    return { said, ms: Date.now() - at }
  }
  const hangs = async (whileOn: boolean): Promise<{ readonly keeper: number | undefined; readonly from: number; readonly on: string; readonly whileOn: readonly SaidIn[]; readonly off: string; readonly offMs: number; readonly after: Kept | null; readonly look: string; readonly listened: boolean }> => {
    const on = typed(2, 'on')
    await untilAsync(async () => keeperOf() !== undefined && (await listens(port)), WAIT_MS, 5)
    const keeper = keeperOf()
    const from = keeper === 1 ? 2 : 1
    if (keeper !== undefined) process.kill(pidOf(keeper), 'SIGSTOP')
    const saidWhileOn = whileOn ? [timed(() => typed(from, '').split('\n')[0] ?? ''), timed(() => typed(from, 'pair')), timed(() => typed(from, 'on'))] : []
    const offAt = Date.now()
    const off = typed(from, 'off')
    const offMs = Date.now() - offAt
    const after = kept()
    const look = typed(from, '').split('\n')[0] ?? ''
    return { keeper, from, on, whileOn: saidWhileOn, off, offMs, after, look, listened: await listens(port) }
  }
  const offForAll = async (from: number): Promise<void> => {
    if (!(await listens(port)) && kept()?.on !== true) return
    typed(from, 'off')
    await untilAsync(async () => !(await listens(port)), WAIT_MS, 5)
  }
  const hung = await hangs(true)
  check(
    `while the record still says on, /phone, /phone pair and /phone on typed in a window of another profile each say within ${STOPPED_OFF_WITHIN_MS} ms (${hung.whileOn.map(each => each.ms).join(', ')} ms) which profile’s daemon keeps the door and does not answer, and what to type if it stays so, never that Mercury’s daemon is not running and never that a daemon did not answer in so many milliseconds`,
    hung.keeper !== undefined && hung.whileOn.length === 3 && hung.whileOn.every(each => each.ms <= STOPPED_OFF_WITHIN_MS && each.said === keptUnanswering(hung.keeper!)),
    JSON.stringify(hung.whileOn),
  )
  check(
    `the off (${hung.offMs} ms) turns the door off in the family’s record itself and says which profile’s daemon still keeps it open and the one thing that closes it; /phone then says the same, never that no phone can reach Mercury or that Mercury’s daemon is not running`,
    hung.keeper !== undefined && hung.on.startsWith('Your phone can reach Mercury now') && hung.off === stillKeptBy(hung.keeper) && hung.after?.on === false && hung.look === stillKeptBy(hung.keeper) && hung.listened,
    JSON.stringify(hung),
  )
  if (hung.keeper !== undefined) process.kill(pidOf(hung.keeper), 'SIGCONT')
  const closedByItself = await untilAsync(async () => !(await listens(port)), WAIT_MS, 25)
  const lookedOnceItWentOn = typed(hung.from, '').split('\n')[0]
  check(
    'when that daemon goes on again it reads the record and closes the door by itself, and /phone says the door is off',
    closedByItself && kept()?.on === false && lookedOnceItWentOn === DOOR_IS_OFF && !(await listens(port)),
    JSON.stringify({ closedByItself, kept: kept(), lookedOnceItWentOn }),
  )
  await offForAll(hung.from)
  const ended = await hangs(false)
  const endedPid = ended.keeper === undefined ? undefined : pidOf(ended.keeper)
  if (ended.keeper !== undefined) daemons.delete(ended.keeper)
  if (endedPid !== undefined) process.kill(endedPid, 'SIGKILL')
  await untilAsync(async () => !alive(endedPid), WAIT_MS, 5)
  await Bun.sleep(3000)
  const afterItEnded = { listens: await listens(port), kept: kept() }
  if (ended.keeper !== undefined) await start(ended.keeper)
  await Bun.sleep(3000)
  const afterItStarted = { listens: await listens(port), kept: kept() }
  const lookedOnceItEnded = typed(ended.from, '').split('\n')[0]
  check(
    `when that daemon is ended instead, as /daemon restart ends it (the off took ${ended.offMs} ms), no daemon that stood by opens the door, and neither does that profile’s daemon when it starts again: the record says off, nothing listens, and /phone says the door is off`,
    ended.keeper !== undefined && ended.off === stillKeptBy(ended.keeper) && ended.after?.on === false && !afterItEnded.listens && afterItEnded.kept?.on === false && !afterItStarted.listens && afterItStarted.kept?.on === false && lookedOnceItEnded === DOOR_IS_OFF,
    JSON.stringify({ ended, afterItEnded, afterItStarted, lookedOnceItEnded }),
  )
  await offForAll(ended.from)

  console.log('§13 /phone off, typed in a window whose profile runs no daemon, while a daemon that stood by is opening the door and never lets go')
  for (const name of readdirSync(scratch)) if (name.startsWith('holds-the-listen.')) rmSync(join(scratch, name))
  const onAtThirteen = typed(1, 'on')
  const hostAtThirteen = keeperOf()
  writeFileSync(hold, '')
  if (hostAtThirteen !== undefined) {
    const killedHost = pidOf(hostAtThirteen)
    daemons.delete(hostAtThirteen)
    process.kill(killedHost, 'SIGKILL')
  }
  const stuck = await untilAsync(() => heldBy() !== undefined, WAIT_MS, 5)
  const refusedAt = Date.now()
  const refusedOff = typed(5, 'off')
  const refusedMs = Date.now() - refusedAt
  const recordWhileStuck = kept()
  rmSync(hold)
  const opensAfter = await untilAsync(async () => keeperOf() !== undefined && (await listens(port)), WAIT_MS, 5)
  const getsIn = opensAfter ? (await viaServe()).status : 0
  check(
    `the off says another Mercury daemon is opening the door right now (it answered after ${refusedMs} ms), names no path or process, and writes nothing: the record stays on, and the door opens once that daemon goes on`,
    onAtThirteen.startsWith('Your phone can reach Mercury now') && hostAtThirteen !== undefined && stuck && refusedOff === OPENING_ELSEWHERE && recordWhileStuck?.on === true && opensAfter && getsIn === 200,
    JSON.stringify({ onAtThirteen, hostAtThirteen, stuck, refusedOff, recordWhileStuck, opensAfter, getsIn, kept: kept() }),
  )

  console.log('§14 the family’s record is taken away by hand while a phone is in')
  const keeperAtFourteen = keeperOf()
  const recordBefore = kept()
  const inside = doorPhone(`http://127.0.0.1:${port}`, familyCookie, tailscale.address)
  inside.say({ kind: 'hello', wire: 1, device: 'pocket-phone', life: 'fourteen' })
  const inAtFourteen = await untilAsync(() => inside.frames.some(frame => frame.kind === 'directory'), WAIT_MS, 25)
  const takenAt = Date.now()
  rmSync(recordPath)
  const closedForIt = await untilAsync(async () => !(await listens(port)), CLOSES_WITHOUT_ITS_RECORD_WITHIN_MS, 25)
  const closedMs = Date.now() - takenAt
  inside.hangUp()
  check(
    `the daemon that keeps the door closes it within ${CLOSES_WITHOUT_ITS_RECORD_WITHIN_MS} ms (it took ${closedMs} ms), even when it never hears the record go: the look it makes while a phone is in reads the record again`,
    keeperAtFourteen !== undefined && recordBefore !== null && inAtFourteen && closedForIt && closedMs <= CLOSES_WITHOUT_ITS_RECORD_WITHIN_MS && kept() === null,
    JSON.stringify({ keeperAtFourteen, inAtFourteen, closedMs, kept: kept() }),
  )
  if (recordBefore !== null) writeFileSync(recordPath, JSON.stringify({ ...recordBefore, host: null }))
  const reopenedIn = [1, 2, 4].find(id => daemons.has(id)) ?? 1
  const reopened = typed(reopenedIn, 'on')
  check(
    `with the record put back, /phone on typed in profile ${reopenedIn} opens the door again and the paired phone gets in`,
    reopened.startsWith('Your phone can reach Mercury now') && keeperOf() !== undefined && (await viaServe()).status === 200,
    JSON.stringify({ reopened: reopened.split('\n')[0], kept: kept() }),
  )
  console.log('§15 what the phone is told of each chat is the same whichever daemon keeps the door')
  for (const id of [1, 2, 4]) if (!daemons.has(id)) await start(id)
  const onAtFifteen = typed(1, 'on')
  const desks = new Map<number, string>()
  for (const id of [1, 2, 4]) {
    const made = daemons.get(id)
    mkdirSync(join(rootOf(id), `desk-${id}`), { recursive: true })
    const begun = made === undefined ? undefined : await ask(made.sock, { op: 'sessionDispatch', proto: 21, auth: made.key, clientMessageId: randomUUID(), workspaceDir: join(rootOf(id), `desk-${id}`), prompt: `Say ok from profile ${id}.`, by: 'operator' })
    desks.set(id, begun?.sessionId ?? '')
  }
  const looking = doorPhone(`http://127.0.0.1:${port}`, familyCookie, tailscale.address)
  looking.say({ kind: 'hello', wire: 1, device: 'pocket-phone', life: 'looking' })
  const latest = (on: DoorPhone): Directory | undefined => on.frames.flatMap(frame => (frame.kind === 'directory' ? [frame.directory] : [])).at(-1)
  const deskOf = (directory: Directory | undefined, id: number) => chatsOf(directory).find(chat => chatNameOf(chat.id)?.session === desks.get(id))
  await untilAsync(async () => [1, 2, 4].every(id => deskOf(latest(looking), id) !== undefined), WAIT_MS, 25)
  for (const id of [1, 2, 4]) {
    const chat = deskOf(latest(looking), id)
    if (chat === undefined) continue
    looking.say({ kind: 'watch', chat: chat.id, after: 0 })
    await untilAsync(async () => looking.entries().some(frame => frame.chat === chat.id && frame.entry.is === 'row' && frame.entry.row.type === 'text' && frame.entry.row.text === 'ok'), WAIT_MS, 25)
    looking.say({ kind: 'unwatch' })
    looking.say({ kind: 'say', op: `line-${id}`, chat: chat.id, prompt: { type: 'prompt', id: randomUUID(), content: LINE_FOR(id), sent_at: new Date().toISOString() } })
  }
  const pickedFor = deskOf(latest(looking), 4)
  if (pickedFor !== undefined) looking.say({ kind: 'set_model', op: 'pick-4', chat: pickedFor.id, model: 'claude-haiku-4-5' })
  const differs = await untilAsync(
    async () => [1, 2, 4].every(id => deskOf(latest(looking), id)?.title === `Say ok from profile ${id}.` && deskOf(latest(looking), id)?.last?.text === ANSWER_FOR(id) && deskOf(latest(looking), id)?.unread === 1) && deskOf(latest(looking), 4)?.model === 'claude-haiku-4-5',
    WAIT_MS,
    25,
  )
  let framesSeen = -1
  await untilAsync(async () => {
    const quiet = looking.frames.length === framesSeen
    framesSeen = looking.frames.length
    return quiet
  }, WAIT_MS, 1000)
  const frameBefore = latest(looking)
  looking.hangUp()
  const keptBefore = keeperOf()
  if (keptBefore !== undefined) {
    const killedKeeper = pidOf(keptBefore)
    daemons.delete(keptBefore)
    process.kill(killedKeeper, 'SIGKILL')
  }
  const movedTo = await untilAsync(async () => keeperOf() !== undefined && keeperOf() !== keptBefore && (await listens(port)), WAIT_MS, 5)
  const again = doorPhone(`http://127.0.0.1:${port}`, familyCookie, tailscale.address)
  again.say({ kind: 'hello', wire: 1, device: 'pocket-phone', life: 'again' })
  await untilAsync(async () => [1, 2, 4].every(id => deskOf(latest(again), id) !== undefined), WAIT_MS, 25)
  const firstAfter = again.frames.flatMap(frame => (frame.kind === 'directory' ? [frame.directory] : [])).find(directory => [1, 2, 4].every(id => deskOf(directory, id) !== undefined))
  const loginsIn = (directory: Directory | undefined, id: number | undefined) => directory?.profiles.find(profile => profile.id === String(id))?.logins ?? []
  const everyOneLoggedIn = [1, 2, 4].every(id => loginsIn(frameBefore, id).some(login => login.models.length > 0))
  const unlike = (one: unknown, other: unknown, at: string): string[] => {
    if (JSON.stringify(one) === JSON.stringify(other)) return []
    if (typeof one !== 'object' || typeof other !== 'object' || one === null || other === null) return [`${at}: ${JSON.stringify(one)} then ${JSON.stringify(other)}`]
    const keys = [...new Set([...Object.keys(one), ...Object.keys(other)])]
    return keys.flatMap(key => unlike((one as Record<string, unknown>)[key], (other as Record<string, unknown>)[key], `${at}.${key}`))
  }
  const differences = unlike(frameBefore?.profiles, firstAfter?.profiles, 'profiles')
  check(
    `with each profile’s chat made different (its own title, a line and its answer, one unread answer, profile 4’s on another model), the first directory a phone gets after profile ${keptBefore}’s daemon is killed and profile ${keeperOf()}’s takes the door is the one it had before, field by field but for its rev, each profile with the logins and models its own daemon wrote`,
    onAtFifteen.startsWith('Your phone can reach Mercury now') && [...desks.values()].every(session => session !== '') && differs && movedTo && firstAfter !== undefined && differences.length === 0 && everyOneLoggedIn,
    JSON.stringify({ differs, movedTo, everyOneLoggedIn, differences: differences.slice(0, 12), before: [1, 2, 4].map(id => deskOf(frameBefore, id)) }),
  )
  let againSeen = -1
  await untilAsync(async () => {
    const quiet = again.frames.length === againSeen
    againSeen = again.frames.length
    return quiet
  }, WAIT_MS, 600)
  saveFrames({
    'before-welcome': looking.frames.find(frame => frame.kind === 'welcome'),
    'before-directory': looking.frames.findLast(frame => frame.kind === 'directory'),
    'after-welcome': again.frames.find(frame => frame.kind === 'welcome'),
    'after-first-directory': again.frames.find(frame => frame.kind === 'directory'),
    'after-caught-up-directory': again.frames.findLast(frame => frame.kind === 'directory'),
  })
  const offering = [1, 2, 4].find(id => id !== keeperOf() && daemons.has(id))
  const offeringDaemon = offering === undefined ? undefined : daemons.get(offering)
  const settingsPath = join(homeOf(offering ?? 1), 'settings.json')
  const settingsWere = readFileSync(settingsPath, 'utf8')
  const loginsPath = join(homeOf(offering ?? 1), 'daemon', 'phone-logins.json')
  const beforeTheRoster = latest(again)
  const heardBeforeTheRoster = again.frames.length
  writeFileSync(settingsPath, JSON.stringify({ ...(JSON.parse(settingsWere) as object), engine: { roster: ['claude-opus-5-5', 'claude-haiku-5-5', 'claude-haiku-4-5'] } }))
  if (offeringDaemon !== undefined) await ask(offeringDaemon.sock, { op: 'signIns', proto: 21, auth: offeringDaemon.key, refresh: true })
  const toldAt = (): number => again.frames.findIndex((frame, at) => at >= heardBeforeTheRoster && frame.kind === 'directory' && JSON.stringify(loginsIn(frame.directory, offering)) !== JSON.stringify(loginsIn(beforeTheRoster, offering)))
  const rosterFollowed = await untilAsync(async () => toldAt() >= 0, 45_000, 5)
  const rosterFrame = again.frames[toldAt()]
  const afterTheRoster = rosterFrame?.kind === 'directory' ? rosterFrame.directory : undefined
  const followedMs = Math.round(performance.timeOrigin + (again.heardAt[toldAt()] ?? Number.NaN) - (existsSync(loginsPath) ? statSync(loginsPath).mtimeMs : Number.NaN))
  const offeredNow = loginsIn(afterTheRoster, offering).flatMap(login => login.models.map(model => model.id))
  const offeredByTheKeeper = loginsIn(afterTheRoster, keeperOf()).flatMap(login => login.models)
  const changedElsewhere = unlike(
    beforeTheRoster?.profiles.map(profile => (profile.id === String(offering) ? { ...profile, logins: [] } : profile)),
    afterTheRoster?.profiles.map(profile => (profile.id === String(offering) ? { ...profile, logins: [] } : profile)),
    'profiles',
  )
  writeFileSync(settingsPath, settingsWere)
  if (offeringDaemon !== undefined) await ask(offeringDaemon.sock, { op: 'signIns', proto: 21, auth: offeringDaemon.key, refresh: true })
  check(
    `when profile ${offering}, which does not keep the door, comes to offer fewer models (its settings name a shorter roster and its daemon writes its logins anew), the phone is sent one directory ${followedMs} ms after that file was written, with a higher rev, in which only that profile’s logins differ: ${offeredNow.length} models there, ${offeredByTheKeeper.length} still in the keeper’s own profile`,
    offering !== undefined && rosterFollowed && afterTheRoster !== undefined && afterTheRoster.rev > (beforeTheRoster?.rev ?? Number.POSITIVE_INFINITY) && JSON.stringify(offeredNow) === JSON.stringify(['claude-opus-5-5', 'claude-haiku-5-5']) && offeredByTheKeeper.length > offeredNow.length && changedElsewhere.length === 0 && followedMs >= 0 && followedMs <= LOGINS_FOLLOW_WITHIN_MS,
    JSON.stringify({ offering, rosterFollowed, followedMs, offeredNow, revs: [beforeTheRoster?.rev, afterTheRoster?.rev], changedElsewhere: changedElsewhere.slice(0, 6) }),
  )
  again.hangUp()
  if (keptBefore !== undefined) await start(keptBefore)

  console.log('§16 a profile whose records cannot be read')
  mkdirSync(join(homeOf(3), 'daemon'), { recursive: true })
  writeFileSync(join(homeOf(3), 'daemon', 'concourse-workers.json'), '{ these are not records')
  writeFileSync(join(first, 'profiles.json'), JSON.stringify({ profiles: [{ id: 2, name: 'Work' }, { id: 3, name: 'Broken' }, { id: 4, name: 'Home' }] }))
  const watcher = doorPhone(`http://127.0.0.1:${port}`, familyCookie, tailscale.address)
  watcher.say({ kind: 'hello', wire: 1, device: 'pocket-phone', life: 'beside' })
  const listsTheRest = await untilAsync(async () => (latest(watcher)?.profiles ?? []).some(profile => profile.id === '3') && [1, 2, 4].every(id => deskOf(latest(watcher), id) !== undefined), WAIT_MS, 25)
  const broken = latest(watcher)?.profiles.find(profile => profile.id === '3')
  const keepsAnswering = (await viaServe()).status
  check(
    'the phone still sees every other profile with its chats, the unreadable profile is listed by its name with no chats, and the door goes on answering',
    listsTheRest && broken?.name === 'Broken' && broken.folders.length === 0 && keepsAnswering === 200,
    JSON.stringify({ profiles: (latest(watcher)?.profiles ?? []).map(profile => `${profile.id} ${profile.name} ${profile.folders.length}`), keepsAnswering }),
  )

  console.log('§17 a profile is taken off the list while the phone watches one of its chats')
  const leaving = [1, 2, 4].find(id => id !== 1 && id !== keeperOf()) ?? 2
  const watchedChat = deskOf(latest(watcher), leaving)
  if (watchedChat !== undefined) watcher.say({ kind: 'watch', chat: watchedChat.id, after: 0 })
  await untilAsync(async () => watcher.frames.some(frame => frame.kind === 'watching' && frame.chat === watchedChat?.id), WAIT_MS, 25)
  const listedBefore = readFileSync(join(first, 'profiles.json'), 'utf8')
  writeFileSync(join(first, 'profiles.json'), JSON.stringify({ profiles: [2, 3, 4].filter(id => id !== leaving).map(id => ({ id })) }))
  const toldGone = await untilAsync(async () => watcher.frames.some(frame => frame.kind === 'gone' && frame.chat === watchedChat?.id), WAIT_MS, 25)
  const stayingChat = deskOf(latest(watcher), 1)
  const stillSaid = `still-${randomUUID()}`
  if (stayingChat !== undefined) watcher.say({ kind: 'say', op: stillSaid, chat: stayingChat.id, prompt: { type: 'prompt', id: randomUUID(), content: 'Still here.', sent_at: new Date().toISOString() } })
  const stillTaken = await untilAsync(async () => watcher.frames.some(frame => frame.kind === 'receipt' && frame.op === stillSaid && frame.receipt.to === 'say' && frame.receipt.result.accepted), WAIT_MS, 25)
  const leftTheDirectory = !(latest(watcher)?.profiles ?? []).some(profile => profile.id === String(leaving))
  writeFileSync(join(first, 'profiles.json'), listedBefore)
  const listedAgain = await untilAsync(async () => deskOf(latest(watcher), leaving) !== undefined, WAIT_MS, 25)
  check(
    `the phone that watched profile ${leaving}’s chat is told it is gone, that profile leaves the directory, a line said to profile 1’s chat is still taken, and once the profile is on the list again its chats are listed again`,
    watchedChat !== undefined && toldGone && leftTheDirectory && stillTaken && listedAgain && (await viaServe()).status === 200,
    JSON.stringify({ leaving, toldGone, leftTheDirectory, stillTaken, listedAgain, profiles: (latest(watcher)?.profiles ?? []).map(profile => profile.id) }),
  )
  watcher.hangUp()
  console.log('§18 the replies of a chat that no phone was sent, counted by the phone’s rules')
  const remaining = [2, 4].find(id => id !== leaving) ?? 2
  const ofX = keeperOf() === 1 ? remaining : 1
  const factsPath = join(first, 'phone-door', 'chat', 'facts.json')
  const factsOf = (chat: string): { mark: number; head: number; unread: number } | undefined => (JSON.parse(readFileSync(factsPath, 'utf8')) as { chats?: Record<string, { mark: number; head: number; unread: number }> }).chats?.[chat]
  const xOf = (on: DoorPhone) => deskOf(latest(on), ofX)
  const unreadIn = (on: DoorPhone): number | undefined => xOf(on)?.unread
  const headIn = (on: DoorPhone): number => xOf(on)?.head ?? 0
  const phoneOf = (cookie: string, device: string, life: string): DoorPhone => {
    const made = doorPhone(`http://127.0.0.1:${port}`, cookie, tailscale.address)
    made.say({ kind: 'hello', wire: 1, device, life })
    return made
  }
  const answered = async (from: DoorPhone, chat: string, words: string, holds: (on: DoorPhone) => Directory['profiles'][number]['folders'][number]['chats'][number] | undefined): Promise<boolean> => {
    const lastBefore = JSON.stringify(holds(from)?.last ?? null)
    from.say({ kind: 'say', op: `op-${randomUUID()}`, chat, prompt: { type: 'prompt', id: randomUUID(), content: words, sent_at: new Date().toISOString() } })
    const landed = await untilAsync(async () => holds(from)?.last?.from === 'mercury' && JSON.stringify(holds(from)?.last) !== lastBefore, WAIT_MS, 25)
    await settled(from)
    return landed
  }
  const first18 = phoneOf(familyCookie, 'pocket-phone', 'eighteen-a')
  const secondCode = (CODE.exec(typed(ofX, 'pair'))?.slice(1, 4) ?? []).join('')
  tailscale.present('two')
  const secondPaired = await viaServe({ method: 'POST', body: JSON.stringify({ device: 'second-phone', code: secondCode }) })
  const secondCookie = (secondPaired.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
  const secondPhone = async (life: string): Promise<DoorPhone> => {
    tailscale.present('two')
    const made = phoneOf(secondCookie, 'second-phone', life)
    await untilAsync(async () => made.frames.some(frame => frame.kind === 'welcome'), WAIT_MS, 5)
    tailscale.present('one')
    return made
  }
  const second18 = await secondPhone('eighteen-b')
  await untilAsync(async () => xOf(first18) !== undefined && xOf(second18) !== undefined, WAIT_MS, 25)
  await settled(first18)
  const xId = xOf(first18)?.id ?? ''
  const unreadBefore = unreadIn(first18) ?? 0
  const lineOneAnswered = await answered(first18, xId, 'Line one of eighteen.', xOf)
  const countedForBoth = await untilAsync(async () => unreadIn(first18) === unreadBefore + 1 && unreadIn(second18) === unreadBefore + 1, WAIT_MS, 25)
  second18.say({ kind: 'watch', chat: xId, after: 0 })
  const clearedForBoth = await untilAsync(async () => unreadIn(first18) === 0 && unreadIn(second18) === 0, WAIT_MS, 25)
  check(
    `two phones share one mark per chat: a reply neither phone was sent counts one more for both (${unreadBefore} then ${unreadBefore + 1}), and once the second phone opens the chat and is sent it, the first phone’s directory reads 0 too`,
    xId !== '' && lineOneAnswered && countedForBoth && clearedForBoth,
    JSON.stringify({ unreadBefore, lineOneAnswered, countedForBoth, clearedForBoth, first: unreadIn(first18), second: unreadIn(second18), paired: secondPaired.status, secondFrames: second18.frames.map(frame => frame.kind).slice(0, 6) }),
  )

  second18.say({ kind: 'unwatch' })
  await settled(second18)
  const headAtOpening = headIn(second18)
  second18.say({ kind: 'watch', chat: xId, after: headAtOpening })
  const lineTwoAnswered = await answered(first18, xId, 'Line two of eighteen.', xOf)
  const sentWhileOpening = await untilAsync(async () => second18.entries().some(frame => frame.chat === xId && frame.n > headAtOpening && frame.entry.is === 'row' && frame.entry.row.type === 'text' && frame.entry.row.parent_call_id === undefined), WAIT_MS, 25)
  const readOnceSent = await untilAsync(async () => unreadIn(first18) === 0, WAIT_MS, 25)
  check(
    'a reply that lands as a phone opens the chat is sent to that phone, and only then counts as seen: the directory reads 0 with the new head',
    lineTwoAnswered && sentWhileOpening && readOnceSent,
    JSON.stringify({ lineTwoAnswered, sentWhileOpening, readOnceSent, unread: unreadIn(first18) }),
  )

  second18.say({ kind: 'unwatch' })
  await settled(second18)
  const lineThreeAnswered = await answered(first18, xId, 'Line three of eighteen.', xOf)
  const oneUnread = await untilAsync(async () => unreadIn(first18) === 1, WAIT_MS, 25)
  second18.hangUp()
  const again18 = await secondPhone('eighteen-c')
  await untilAsync(async () => xOf(again18) !== undefined, WAIT_MS, 25)
  const headNow = headIn(again18)
  again18.say({ kind: 'watch', chat: xId, after: headNow })
  const resumed = await untilAsync(async () => again18.frames.some(frame => frame.kind === 'watching' && frame.chat === xId), WAIT_MS, 25)
  again18.say({ kind: 'earlier', chat: xId, before: headNow, least: 5 })
  const paged = await untilAsync(async () => again18.frames.some(frame => frame.kind === 'page' && frame.chat === xId), WAIT_MS, 25)
  await settled(first18)
  check(
    'a phone that comes back on a new socket, resumes the chat at its head and fetches an earlier page is sent no new reply, and marks nothing: the reply still reads 1 for both phones',
    lineThreeAnswered && oneUnread && resumed && paged && unreadIn(first18) === 1 && unreadIn(again18) === 1,
    JSON.stringify({ lineThreeAnswered, oneUnread, resumed, paged, first: unreadIn(first18), again: unreadIn(again18) }),
  )

  again18.say({ kind: 'unwatch' })
  again18.say({ kind: 'watch', chat: xId, after: 0 })
  await untilAsync(async () => unreadIn(first18) === 0, WAIT_MS, 25)
  again18.say({ kind: 'unwatch' })
  await settled(again18)
  const markBefore = factsOf(xId)?.mark ?? 0
  const lowered = JSON.parse(readFileSync(factsPath, 'utf8')) as { chats?: Record<string, { mark: number }> }
  writeFileSync(`${factsPath}.late`, JSON.stringify({ ...lowered, chats: { ...lowered.chats, [xId]: { ...lowered.chats?.[xId], mark: 0 } } }))
  renameSync(`${factsPath}.late`, factsPath)
  const lineFourAnswered = await answered(first18, xId, 'Line four of eighteen.', xOf)
  const readsOne = await untilAsync(async () => unreadIn(first18) === 1, WAIT_MS, 25)
  const markAfter = factsOf(xId)?.mark ?? 0
  check(
    `a lower mark written late into the family’s facts, as a keeper going away might write it, lowers nothing: the next reply reads 1, not every reply since 0, and the mark kept is back at ${markBefore} or above (${markAfter})`,
    markBefore > 0 && lineFourAnswered && readsOne && unreadIn(first18) === 1 && markAfter >= markBefore,
    JSON.stringify({ markBefore, lineFourAnswered, readsOne, markAfter, unread: unreadIn(first18) }),
  )

  again18.say({ kind: 'watch', chat: xId, after: 0 })
  await untilAsync(async () => unreadIn(first18) === 0, WAIT_MS, 25)
  await settled(again18)
  const sentBefore = Math.max(0, ...again18.entries().filter(frame => frame.chat === xId).map(frame => frame.n))
  first18.say({ kind: 'say', op: `op-${randomUUID()}`, chat: xId, prompt: { type: 'prompt', id: randomUUID(), content: 'Line five of eighteen.', sent_at: new Date().toISOString() } })
  const streamed = await untilAsync(async () => again18.entries().some(frame => frame.chat === xId && frame.n > sentBefore && frame.entry.is === 'row' && frame.entry.row.type === 'text' && frame.entry.row.parent_call_id === undefined), WAIT_MS, 5)
  const sentTo = Math.max(0, ...again18.entries().filter(frame => frame.chat === xId).map(frame => frame.n))
  const markWritten = await untilAsync(async () => (factsOf(xId)?.mark ?? 0) >= sentTo, WAIT_MS, 5)
  const keptAtEighteen = keeperOf()
  if (keptAtEighteen !== undefined) {
    const killed = pidOf(keptAtEighteen)
    daemons.delete(keptAtEighteen)
    process.kill(killed, 'SIGKILL')
  }
  const tookOver = await untilAsync(async () => keeperOf() !== undefined && keeperOf() !== keptAtEighteen && (await listens(port)), WAIT_MS, 5)
  if (keptAtEighteen !== undefined) await start(keptAtEighteen)
  const after18 = phoneOf(familyCookie, 'pocket-phone', 'eighteen-d')
  const seenAfterTakeover = await untilAsync(async () => unreadIn(after18) === 0 && xOf(after18)?.last?.from === 'mercury', WAIT_MS, 25)
  const lineSixAnswered = await answered(after18, xId, 'Line six of eighteen.', xOf)
  const countsAfterTakeover = await untilAsync(async () => unreadIn(after18) === 1, WAIT_MS, 25)
  check(
    `a takeover in the middle of a watch keeps the mark: the reply a phone was sent just before profile ${keptAtEighteen}’s daemon was killed, once the door has written its mark (through ${sentTo}), reads as seen under profile ${keeperOf()}’s (0), and the next reply nobody watches reads 1`,
    streamed && markWritten && tookOver && seenAfterTakeover && lineSixAnswered && countsAfterTakeover,
    JSON.stringify({ streamed, markWritten, tookOver, seenAfterTakeover, lineSixAnswered, countsAfterTakeover, unread: unreadIn(after18), markKept: factsOf(xId), sentTo }),
  )

  const freshFolder = join(rootOf(ofX), 'fresh')
  mkdirSync(freshFolder, { recursive: true })
  const ownerOfX = daemons.get(ofX)
  const begunFresh = ownerOfX === undefined ? undefined : await ask(ownerOfX.sock, { op: 'sessionDispatch', proto: 21, auth: ownerOfX.key, clientMessageId: randomUUID(), workspaceDir: freshFolder, prompt: 'Say ok, fresh.', by: 'operator' })
  const freshOf = (on: DoorPhone) => chatsOf(latest(on)).find(chat => chatNameOf(chat.id)?.session === begunFresh?.sessionId)
  const freshCounted = await untilAsync(async () => freshOf(after18)?.last?.from === 'mercury' && freshOf(after18)?.unread === 1, WAIT_MS, 25)
  check(
    'a chat begun after the door was first turned on, that no phone was ever sent, counts its first reply: it reads 1',
    begunFresh?.sessionId !== undefined && freshCounted,
    JSON.stringify({ begun: begunFresh?.sessionId, fresh: freshOf(after18) }),
  )

  const holdingTheDoor = await familyDoorLock(join(first, 'phone-door'))
  const keptBeforeEnable = keeperOf()
  if (keptBeforeEnable !== undefined) {
    const killed = pidOf(keptBeforeEnable)
    daemons.delete(keptBeforeEnable)
    process.kill(killed, 'SIGKILL')
    await untilAsync(async () => !alive(killed), WAIT_MS, 5)
  }
  rmSync(factsPath)
  await holdingTheDoor?.release()
  await untilAsync(async () => keeperOf() !== undefined && (await listens(port)), WAIT_MS, 5)
  if (keptBeforeEnable !== undefined) await start(keptBeforeEnable)
  const enabled = phoneOf(familyCookie, 'pocket-phone', 'eighteen-e')
  const baselined = await untilAsync(async () => unreadIn(enabled) === 0 && freshOf(enabled)?.unread === 0 && freshOf(enabled)?.last?.from === 'mercury', WAIT_MS, 25)
  const freshAnswered = await answered(enabled, freshOf(enabled)?.id ?? '', 'Say ok again, fresh.', freshOf)
  const countsAfterEnable = await untilAsync(async () => freshOf(enabled)?.unread === 1, WAIT_MS, 25)
  check(
    'with the family’s facts gone, as before the door was first turned on, the next keeper takes every chat’s history as read, once: each chat reads 0, and the next reply reads 1',
    holdingTheDoor !== null && baselined && freshAnswered && countsAfterEnable,
    JSON.stringify({ baselined, freshAnswered, countsAfterEnable, x: unreadIn(enabled), fresh: freshOf(enabled) }),
  )
  hangUpEveryPhone()

  console.log('§19 the first directory: the welcome and the line do not wait for the chats')
  const openingOrder = async (first: 'reader' | 'ceiling'): Promise<void> => {
    const { spyOn } = await import('bun:test')
    const time = await import('../../src/platform/async/sleep.ts')
    const logs = await import('../../src/daemon/phone-door/chat/log.ts')
    const { chatPart } = await import('../../src/daemon/phone-door/chat/index.ts')
    const { knownFacts } = await import('../../src/daemon/phone-door/chat/known.ts')
    const { openPhoneDoor } = await import('../../src/daemon/phone-door/door.ts')
    const { chatIdOf } = await import('../../src/daemon/phone-door/seam.ts')
    const { workerTranscriptPath } = await import('../../src/screen/concourse-model/workerTranscript.ts')
    const home = join(scratch, `first-${first}`)
    const daemonDir = join(home, 'daemon')
    const folder = join(home, 'phone-door')
    const worker = (n: number) => ({ schema: 1, runnerId: `w${n}`, sessionId: randomUUID(), workspaceId: home, title: `chat ${n}`, modelKey: 'claude-opus-5-5', spawnedAt: n, lastLiveAt: n, parkedAt: n })
    const slow = worker(1)
    const live = worker(2)
    const held = chatIdOf({ profile: 1, session: slow.sessionId })
    const path = workerTranscriptPath(slow, home)
    const append = (text: string) => appendFileSync(path, encodeSeedTranscript([{ type: 'assistant', uuid: randomUUID(), timestamp: new Date().toISOString(), sessionId: slow.sessionId, message: { id: `msg_${randomUUID()}`, model: slow.modelKey, role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } } }], slow.sessionId))
    mkdirSync(daemonDir, { recursive: true })
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(join(daemonDir, 'concourse-workers.json'), JSON.stringify({ version: 1, workers: { w1: slow, w2: live } }))
    writeFileSync(workerTranscriptPath(live, home), '')
    append('Before the door opened.')
    const facts = knownFacts(folder)
    const seed = logs.openChatLog(slow.sessionId, path, join(folder, 'chat', 'asks', `${held}.jsonl`), () => ({ open: [], settled: [], unwaited: new Set() }), { whole: false, since: facts.since })
    await seed.read()
    const kept = seed.kept(0)
    if (!kept || kept.head === 0 || kept.unread !== 1) throw new Error('the opening chat had no reply to keep')
    facts.keep(held, kept)
    const localPort = await freePort()
    const release = Promise.withResolvers<void>()
    const ceiling = Promise.withResolvers<void>()
    const open = logs.openChatLog
    let reading = false
    let delay = 0
    const reader = spyOn(logs, 'openChatLog').mockImplementation((...args) => {
      const log = open(...args)
      if (args[0] !== slow.sessionId) return log
      return {
        ...log,
        async read() {
          reading = true
          await release.promise
          return log.read()
        },
      }
    })
    const clock = spyOn(time, 'sleep').mockImplementationOnce(ms => {
      delay = ms
      return ceiling.promise
    })
    const line = randomUUID()
    let calls = 0
    const rpc = async (frame: { op: string; targetSessionId?: string; clientMessageId?: string }) => {
      if (frame.op !== 'sessionDispatch' || frame.targetSessionId !== live.sessionId || frame.clientMessageId !== line) throw new Error('unexpected dispatch')
      calls++
      return { ok: true as const, op: frame.op, sessionId: live.sessionId, frameWritten: true }
    }
    const noop = () => undefined
    const opened = await openPhoneDoor({
      port: localPort, appDir: app, folder, id: first,
      revs: { begin: () => ({ floor: 0, through: Number.MAX_SAFE_INTEGER }), reserve: async () => null },
      judge: async () => ({ admit: true, admitted: { holders: [], unnamed: null } }),
      profiles: () => [{ id: 1, name: 'First', home, daemonDir, own: true, rpc: rpc as ProfileRpc }],
      parts: [chatPart], logins: () => [], phoneLine: () => ({ taken: noop, dropped: noop }), phoneStart: () => noop,
      paired: noop, lost: noop, onLook: noop,
    }).finally(() => {
      reader.mockRestore()
      clock.mockRestore()
    })
    try {
      const waitingAtOpen = reading && delay === FIRST_DIRECTORY_WITHIN_MS
      const connect = (life: string) => {
        const phone = doorPhone(opened.localOrigin, '')
        phone.say({ kind: 'hello', wire: 1, device: 'pocket-phone', life })
        phone.say({ kind: 'ping', n: 19 })
        return phone
      }
      const early = connect('early')
      early.say({ kind: 'say', op: line, chat: chatIdOf({ profile: 1, session: live.sessionId }), prompt: sentFromThePhone(line, 'A line before the directory.') })
      const said = await receiptOf(early, line)
      const kinds = (on: DoorPhone) => on.frames.map(frame => frame.kind).join(',')
      const before = kinds(early)
      const welcome = early.heardAt[0]! - (early.openedAt() ?? 0)
      check(
        `${first} first: welcome, pong and an accepted line while the opening read is held; the keeper armed its ${delay} ms ceiling before the phone connected`,
        waitingAtOpen && welcome <= WELCOME_WITHIN_MS && before === 'welcome,pong,receipt' && accepted(said) && calls === 1,
        JSON.stringify({ reading, delay, before, welcome, said, calls }),
      )
      const slowChat = (directory?: Directory) => chatsOf(directory).find(chat => chat.id === held)
      const newer = 'Appended while the reader read.'
      let late: DoorPhone | undefined
      if (first === 'ceiling') {
        ceiling.resolve()
        await untilAsync(() => latest(early) !== undefined, WAIT_MS, 5)
        late = connect('late')
        const frames = late.frames
        await untilAsync(() => frames.some(frame => frame.kind === 'pong'), WAIT_MS, 5)
        const fallback = [early, late].map(on => slowChat(latest(on)))
        check(
          'on expiry both phones get the kept head and unread count without a last line; a later hello gets that directory before its pong, without a second wait',
          kinds(late) === 'welcome,directory,pong' && fallback.every(chat => chat?.head === kept.head && chat.unread === kept.unread && chat.last === null),
          JSON.stringify({ fallback, kinds: kinds(late) }),
        )
      }
      append(newer)
      await seed.read()
      const expected = seed.kept(0)
      release.resolve()
      const phones = late ? [early, late] : [early]
      const complete = await untilAsync(() => phones.every(on => slowChat(latest(on))?.last?.text === newer), WAIT_MS, 5)
      const whole = complete && phones.every(on => {
        const seen = on.frames.flatMap(frame => frame.kind === 'directory' ? [frame.directory] : [])
        const current = slowChat(latest(on))
        if (!current || current.head !== expected?.head || current.head <= kept.head || current.unread !== kept.unread + 1) return false
        if (first === 'reader' ? slowChat(seen[0])?.last?.text !== newer : seen.at(-1)!.rev <= seen[0]!.rev) return false
        return seen.every(d => (slowChat(d)?.head ?? 0) < current.head || slowChat(d)?.last?.text === newer)
      })
      check(
        `${first} first: the reply appended during the read has its own number ${first === 'reader' ? 'in the first directory' : 'in a newer directory on both phones'}, never the older line with the newer number`,
        whole,
        JSON.stringify(phones.map(on => [kinds(on), slowChat(latest(on))])),
      )
    } finally {
      release.resolve()
      ceiling.resolve()
      await opened.end('off')
    }
  }
  await openingOrder('reader')
  await openingOrder('ceiling')

  console.log('§19b a daemon takes the door while the transcript of one of the chats it knew is gone')
  const lookingOn = phoneOf(familyCookie, 'pocket-phone', 'nineteen-before')
  await untilAsync(async () => freshOf(lookingOn) !== undefined && xOf(lookingOn) !== undefined, WAIT_MS, 25)
  await settled(lookingOn)
  const before19 = latest(lookingOn)
  lookingOn.hangUp()
  const keeper19 = keeperOf()
  const absent = keeper19 === undefined ? undefined : deskOf(before19, keeper19)
  const transcriptPathOf = (id: number, session: string): string | undefined => {
    const projects = join(homeOf(id), 'projects')
    const project = readdirSync(projects).find(name => existsSync(join(projects, name, `${session}.jsonl`)))
    return project === undefined ? undefined : join(projects, project, `${session}.jsonl`)
  }
  const freshPath = begunFresh?.sessionId === undefined ? undefined : transcriptPathOf(ofX, begunFresh.sessionId)
  const absentPath = absent === undefined || keeper19 === undefined ? undefined : transcriptPathOf(keeper19, chatNameOf(absent.id)?.session ?? '')
  const held19 = await familyDoorLock(join(first, 'phone-door'))
  if (keeper19 !== undefined) {
    const killed = pidOf(keeper19)
    daemons.delete(keeper19)
    process.kill(killed, 'SIGKILL')
    await untilAsync(async () => !alive(killed), WAIT_MS, 5)
  }
  if (absentPath !== undefined) renameSync(absentPath, `${absentPath}.away`)
  await held19?.release()
  await untilAsync(async () => listens(port), WAIT_MS, 2)
  const arriving = phoneOf(familyCookie, 'pocket-phone', 'nineteen')
  arriving.say({ kind: 'ping', n: 19 })
  const saidOp = `op-${randomUUID()}`
  const sayIn = [ofX, 1, remaining].find(id => id !== keeper19 && daemons.has(id)) ?? ofX
  arriving.say({ kind: 'say', op: saidOp, chat: deskOf(before19, sayIn)?.id ?? xId, prompt: { type: 'prompt', id: randomUUID(), content: 'Line of nineteen.', sent_at: new Date().toISOString() } })
  const appendedWords = 'Appended once another daemon kept the door.'
  if (freshPath !== undefined && begunFresh?.sessionId !== undefined) {
    appendFileSync(freshPath, encodeSeedTranscript([{ type: 'assistant', uuid: randomUUID(), timestamp: new Date().toISOString(), sessionId: begunFresh.sessionId, message: { id: `msg_${randomUUID()}`, model: 'claude-opus-4-8', role: 'assistant', content: [{ type: 'text', text: appendedWords }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } } }], begunFresh.sessionId, new Date().toISOString()))
  }
  const directed = await untilAsync(() => arriving.frames.some(frame => frame.kind === 'directory') && arriving.frames.some(frame => frame.kind === 'pong' && frame.n === 19), WAIT_MS, 2)
  const toldLine = await receiptOf(arriving, saidOp)
  const arrivedAt = (kind: string): number => {
    const index = arriving.frames.findIndex(frame => frame.kind === kind)
    return index < 0 ? Number.NaN : Math.ceil(arriving.heardAt[index]! - (arriving.openedAt() ?? 0))
  }
  const welcomeMs = arrivedAt('welcome')
  const directoryMs = arrivedAt('directory')
  check(
    `profile ${keeperOf()} takes the door from profile ${keeper19}: welcome first (${welcomeMs} ms), first directory within ${FIRST_DIRECTORY_WITHIN_MS} ms (${directoryMs} ms), a pong and an accepted line to profile ${sayIn}`,
    directed && arriving.frames[0]?.kind === 'welcome' && welcomeMs <= WELCOME_WITHIN_MS && directoryMs <= FIRST_DIRECTORY_WITHIN_MS && accepted(toldLine),
    JSON.stringify({ welcomeMs, directoryMs, kinds: arriving.frames.slice(0, 4).map(frame => frame.kind), toldLine }),
  )
  const changed19 = [absent?.id, freshOf(lookingOn)?.id, deskOf(before19, sayIn)?.id]
  const unchanged = chatsOf(before19).filter(chat => !changed19.includes(chat.id))
  const wholeIn = (directory: Directory | undefined) => unchanged.length > 0 && unchanged.every(chat => {
    const now = chatsOf(directory).find(found => found.id === chat.id)
    return now !== undefined && JSON.stringify([now.head, now.last, now.unread]) === JSON.stringify([chat.head, chat.last, chat.unread])
  })
  await untilAsync(() => wholeIn(latest(arriving)) && freshOf(arriving)?.last?.text === appendedWords, WAIT_MS, 25)
  const othersWhole = wholeIn(latest(arriving))
  const namesTheNewer = freshOf(arriving)?.last?.text === appendedWords
  const directories19 = arriving.frames.flatMap(frame => frame.kind === 'directory' ? [frame.directory] : [])
  const absentIn = (directory: Directory) => chatsOf(directory).find(chat => chat.id === absent?.id)
  const keptOfAbsent = (directory: Directory): boolean => {
    const now = absentIn(directory)
    return now !== undefined && now.head === absent?.head && now.unread === absent?.unread && now.last === null
  }
  check(
    `a chat whose transcript is gone is sent what was kept of it in every directory, its head ${absent?.head} and unread ${absent?.unread} with no last line, and once the new keeper has read the rest every other chat is whole`,
    absentPath !== undefined && absent !== undefined && directories19.length > 0 && directories19.every(keptOfAbsent) && othersWhole,
    JSON.stringify({ absent: absent === undefined ? null : [absent.head, absent.unread], absentIn: directories19.map(directory => [absentIn(directory)?.head, absentIn(directory)?.last?.text ?? null, absentIn(directory)?.unread]), othersWhole, before: chatsOf(before19).map(chat => [chat.id.slice(0, 10), chat.head, chat.last?.text ?? null, chat.unread]), after: chatsOf(latest(arriving)).map(chat => [chat.id.slice(0, 10), chat.head, chat.last?.text ?? null, chat.unread]) }),
  )
  const neverMixed = directories19.every(directory => {
    const fresh = chatsOf(directory).find(chat => chat.id === freshOf(arriving)?.id)
    return fresh === undefined || fresh.last?.text === appendedWords || fresh.head < (freshOf(arriving)?.head ?? 0)
  })
  check(
    'a reply appended to a chat once another daemon keeps the door is named by the directory that follows, with its own number: no directory pairs the newer number with the older line',
    namesTheNewer && neverMixed && (freshOf(arriving)?.head ?? 0) > (freshOf(lookingOn)?.head ?? 0),
    JSON.stringify({ last: freshOf(arriving)?.last, head: freshOf(arriving)?.head }),
  )
  saveFrames({ 'transcript-gone-welcome': arriving.frames.find(frame => frame.kind === 'welcome'), 'transcript-gone-first-directory': arriving.frames.find(frame => frame.kind === 'directory') })
  if (absentPath !== undefined) renameSync(`${absentPath}.away`, absentPath)
  if (keeper19 !== undefined) await start(keeper19)

  console.log('§20 what the family’s folder holds of the chats')
  const wordsOfTheChats = [...[1, 2, 4].flatMap(id => [LINE_FOR(id), ANSWER_FOR(id), `Say ok from profile ${id}.`]), 'Line one of eighteen.', 'Line four of eighteen.', 'Say ok, fresh.', appendedWords, 'Line of nineteen.', THROUGH_THE_KEEPER, HEARD_THROUGH_THE_KEEPER, BEGUN_THROUGH_THE_KEEPER, ANSWERED_THROUGH_THE_KEEPER, SAID_WHILE_COLD, HEARD_AFTER_COLD, OWN_WHILE_THE_WINDOW_IS_OPEN, HEARD_IN_THE_KEEPER, SAY_OK_IN_THE_IDLE_FOLDER, OK_IN_THE_IDLE_FOLDER, ASK_THROUGH_THE_KEEPER, DENIED_THROUGH_THE_KEEPER, QUEUED_THROUGH_THE_KEEPER, ASK_TO_INTERRUPT, HELD_THROUGH_THE_KEEPER, BEGUN_WHILE_COLD, ANSWERED_AFTER_COLD, ASK_ONCE_LET_GO, DENIED_ONCE_LET_GO, ASK_BEFORE_OFF, WENT_ON_AFTER_OFF]
  const folderFiles = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(found => (found.isDirectory() ? (found.name === 'app' ? [] : folderFiles(join(dir, found.name))) : [join(dir, found.name)]))
  const holding = folderFiles(join(first, 'phone-door')).filter(file => wordsOfTheChats.some(words => readFileSync(file, 'utf8').includes(words)))
  check(
    'no chat’s words are kept in the family’s folder: none of the lines said or answered in this proof is in any file there',
    holding.length === 0,
    JSON.stringify(holding.map(file => file.slice(first.length))),
  )

  console.log('§22 a profile that is not on the family’s list of profiles')
  for (const id of [...daemons.keys()]) await stop(id)
  await untilAsync(async () => !(await listens(port)), WAIT_MS, 25)
  const listBefore22 = readFileSync(join(first, 'profiles.json'), 'utf8')
  await start(5)
  await new Promise(resolve => setTimeout(resolve, 4000))
  const fiveOpened = await listens(port)
  const fiveSays = typed(5, '')
  await start(2)
  const twoKeeps = await untilAsync(async () => keeperOf() === 2 && (await listens(port)), WAIT_MS, 25)
  const watching22 = phoneOf(familyCookie, 'pocket-phone', 'twenty-two')
  await untilAsync(async () => latest(watching22) !== undefined, WAIT_MS, 25)
  const fiveListed = (latest(watching22)?.profiles ?? []).some(profile => profile.id === '5')
  const chatOfTwo = deskOf(latest(watching22), 2)?.id
  writeFileSync(join(first, 'profiles.json'), '{ "profiles": [')
  await new Promise(resolve => setTimeout(resolve, 11_000))
  const keptThroughUnreadable = keeperOf() === 2 && (await listens(port))
  await start(1)
  writeFileSync(join(first, 'profiles.json'), JSON.stringify({ profiles: [{ id: 4, name: 'Home' }] }))
  const movedOn = await untilAsync(async () => keeperOf() === 1 && (await listens(port)), WAIT_MS, 25)
  const after22 = phoneOf(familyCookie, 'pocket-phone', 'twenty-two-after')
  const gotIn = await untilAsync(async () => latest(after22) !== undefined, WAIT_MS, 25)
  const twoGone = !(latest(after22)?.profiles ?? []).some(profile => profile.id === '2')
  const staleOp = `op-${randomUUID()}`
  if (chatOfTwo !== undefined) after22.say({ kind: 'say', op: staleOp, chat: chatOfTwo, prompt: { type: 'prompt', id: randomUUID(), content: 'A line for a profile that left.', sent_at: new Date().toISOString() } })
  const staleRefused = await untilAsync(async () => after22.frames.some(frame => frame.kind === 'receipt' && frame.op === staleOp && frame.receipt.to === 'refused' && frame.receipt.why === 'no_such_chat'), WAIT_MS, 25)
  const reachedNobody = [1, 2, 4].every(id => !transcriptOf(id).includes('A line for a profile that left.'))
  writeFileSync(join(first, 'profiles.json'), listBefore22)
  check(
    'a daemon of a profile not on the family’s list never opens the door, and its window says in one sentence whose door it is; a daemon of a listed profile opens it and lists no profile that is off the list; a list that cannot be read changes nothing, the keeper keeps; a keeper taken off the list while a phone is in gives the door up to a daemon of a listed profile, the paired phone gets in again with no code, the removed profile and its chats are listed no more, and a line a phone still sends to one of its chats is refused and reaches no session',
    !fiveOpened && fiveSays === 'This profile is not on the list of profiles, so the phone’s door is not its to open: it is the door of profile 1, profile 2 (Work), profile 3 (Broken) and profile 4 (Home), and /phone off typed here still turns it off.' && twoKeeps && !fiveListed && keptThroughUnreadable && movedOn && gotIn && twoGone && chatOfTwo !== undefined && staleRefused && reachedNobody,
    JSON.stringify({ fiveOpened, fiveSays, twoKeeps, fiveListed, keptThroughUnreadable, movedOn, gotIn, twoGone, chatOfTwo, staleRefused, reachedNobody, keeper: keeperOf() }),
  )
} finally {
  hangUpEveryPhone()
  for (const stranger of strangers) stranger.kill('SIGKILL')
  for (const made of started) await stopGateDaemon(made)
  await fixture.close()
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-slow-family-door: ALL LAWS HOLD' : `\nprove-slow-family-door: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
