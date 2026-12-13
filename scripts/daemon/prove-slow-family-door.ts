#!/usr/bin/env bun
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, watch, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { otherEndIsNamedHere } from '../../src/daemon/phone-door/otherEnd.ts'
import { chatNameOf } from '../../src/daemon/phone-door/seam.ts'
import type { Directory } from '../../src/daemon/phone-door/wire/directory.ts'
import { PAIRING_PATH } from '../../src/daemon/phone-door/wire/pairing.ts'
import { skipProof } from '../lib/captureDriver.ts'
import { ask, startGateDaemon, stopGateDaemon, type GateDaemon } from '../lib/controlGateDaemon.ts'
import { chatsOf, doorPhone, freePort, hangUpEveryPhone, listens, writePhoneApp } from '../lib/doorPhone.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { standInTailscale } from '../lib/standInTailscale.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const HINT = 'the family’s one door is kept by src/daemon/run/phoneDoor.ts. Its record is <first home>/phone-door/door.json (src/daemon/phone-door/record.ts familyDoorFolder). The daemon that binds the record’s port under host.lock names itself there as host; every other daemon of the family holds a phone-door-standby ask on that host’s control socket and settles again when the ask is answered or the socket closes. The listener says when it is lost (listener.ts onLost), and a window reaches the host through src/daemon/phone-door/keeper.ts'
const WAIT_MS = 30_000
const TAKES_THE_DOOR_WITHIN_MS = 1_000
const LOOKS = 11
const A_LOOK_GROWS_AT_MOST_MS = 25
const NOWHERE = 'http://127.0.0.1:1'
const SAY_OK = 'Say ok.'
const LINE_FOR_ANOTHER = 'THE-LINE-FOR-ANOTHER-PROFILE'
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
const AN_EARLIER_DOOR = `require('node:http').createServer((asked, answer) => {
  answer.writeHead(asked.url === '/phone/pairing' ? 401 : 404, { 'Content-Type': 'application/json' })
  answer.end(asked.url === '/phone/pairing' ? JSON.stringify({ pair: 'code' }) : '{}')
}).listen(Number(process.argv[1]), '127.0.0.1')
`
const KEPT_BY_THE_VERSION_BEFORE = 'The phone’s door is open on this computer, kept by a Mercury daemon of the version before: it moves to this version when that daemon restarts.'
const OPENING_ELSEWHERE = 'Another Mercury daemon of this computer is opening the phone’s door right now: type /phone off again in a moment.'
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

if (!otherEndIsNamedHere()) skipProof('prove-slow-family-door', 'the phone’s door stays closed on this system, because Mercury cannot yet tell here which program is on the other end of a connection, so there is no door for the family to keep')

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'family-door-')))
const first = join(scratch, 'm')
const homeOf = (id: number): string => (id === 1 ? first : `${first}${id}`)
const rootOf = (id: number): string => join(scratch, `root-${id}`)
const recordPath = join(first, 'phone-door', 'door.json')
const app = join(scratch, 'app')
const preload = join(scratch, 'loses-its-listener.cjs')
const hold = join(scratch, 'holds-the-listen')
const tailscale = standInTailscale(scratch)
const daemons = new Map<number, GateDaemon>()
const started: GateDaemon[] = []
const strangers: ChildProcess[] = []
const fixture = await startFixtureApi(
  Array.from({ length: 24 }, () => ({ kind: 'text' as const, text: 'ok' })),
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

let port = 0
const viaServe = (init: RequestInit = {}): Promise<Response> =>
  fetch(`http://127.0.0.1:${port}${PAIRING_PATH}`, { ...init, keepalive: false, headers: { Host: new URL(tailscale.address).host, Origin: tailscale.address, Connection: 'close', 'Content-Type': 'application/json', ...(init.headers ?? {}) } })

try {
  port = await freePort()
  writePhoneApp(app)
  writeFileSync(preload, LOSES_ITS_LISTENER)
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
    NODE_OPTIONS: `--require=${preload} ${tailscale.withHttps()}`,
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
  tailscale.answerProbe()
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
  listed([2])
  const stillOn = typed(1, '')
  check(
    'the door stays open on profile 4’s daemon after profile 4 is taken off the list: the phone gets in, and /phone in profile 1 says the door is on',
    onInFour.startsWith('Your phone can reach Mercury now') && fourKeeps && (await viaServe()).status === 200 && stillOn.startsWith('The phone’s door is on'),
    JSON.stringify({ onInFour, kept: kept(), stillOn }),
  )
  const endedAt = Date.now()
  await stop(4)
  const afterFour = await untilAsync(async () => keeperOf() !== undefined && (await listens(port)), WAIT_MS, 5)
  check(
    'when that daemon ends, a daemon of the listed profiles that stood by takes the door, the paired phone gets in with no code, and nothing is published again',
    afterFour && [1, 2].includes(keeperOf() ?? 0) && (await viaServe()).status === 200 && published() === publishedOn,
    JSON.stringify({ kept: kept(), tookMs: Date.now() - endedAt, asked: tailscale.asked() }),
  )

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
  const phone = doorPhone(`http://127.0.0.1:${port}`, (pairedHere.headers.get('set-cookie') ?? '').split(';')[0] ?? '', tailscale.address)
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
  const reachesIt = await untilAsync(async () => transcriptOf(saying ?? 0).includes(LINE_FOR_ANOTHER), WAIT_MS, 25)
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
  phone.hangUp()

  console.log('§11 the family’s record stops naming the daemon that keeps the door, as a hand edit of it would leave it')
  const keepingStill = keeperOf()
  const unnamedAt = Date.now()
  staged({ host: null })
  const namedAgain = await untilAsync(() => keeperOf() === keepingStill, WAIT_MS, 5)
  const namedMs = Date.now() - unnamedAt
  const typedIn = [1, 2, 4].find(id => id !== keepingStill && daemons.has(id)) ?? 1
  const onElsewhere = typed(typedIn, 'on')
  check(
    `the daemon that keeps the door names itself in the record again within ${TAKES_THE_DOOR_WITHIN_MS} ms (it took ${namedMs} ms); /phone on typed in profile ${typedIn} then says the phone can reach Mercury, the record stays on, the same daemon keeps the door, and the paired phone gets in`,
    keepingStill !== undefined && namedAgain && namedMs <= TAKES_THE_DOOR_WITHIN_MS && onElsewhere.startsWith('Your phone can reach Mercury now') && kept()?.on === true && keeperOf() === keepingStill && (await viaServe()).status === 200,
    JSON.stringify({ keepingStill, namedMs, onElsewhere, kept: kept() }),
  )

  console.log('§12 a Mercury daemon of the version before keeps the door on the family’s port, and the family’s record is the copy of its own')
  const lastKeeper = keeperOf()
  for (const id of [...daemons.keys()].filter(id => id !== lastKeeper)) await stop(id)
  if (lastKeeper !== undefined) await stop(lastKeeper)
  await untilAsync(async () => !(await listens(port)), WAIT_MS, 5)
  const versionBefore = spawn(process.execPath, ['-e', AN_EARLIER_DOOR, String(port)], { stdio: 'ignore' })
  strangers.push(versionBefore)
  await untilAsync(() => listens(port), WAIT_MS, 5)
  staged({ on: true, offRequested: undefined, host: null })
  await Promise.all([start(1), start(2)])
  const publishedBeforeEarlier = published()
  const pairBefore = typed(2, 'pair')
  const onBefore = typed(2, 'on')
  const whileEarlier = kept()
  check(
    '/phone pair and /phone on, typed in a window of this version while that daemon keeps the door, say the door is kept by a Mercury daemon of the version before, and write nothing: the record still says on and names no host, and Tailscale is asked to publish nothing',
    pairBefore === KEPT_BY_THE_VERSION_BEFORE && onBefore === KEPT_BY_THE_VERSION_BEFORE && whileEarlier?.on === true && (whileEarlier.host ?? null) === null && published() === publishedBeforeEarlier,
    JSON.stringify({ pairBefore, onBefore, whileEarlier }),
  )
  versionBefore.kill('SIGKILL')
  await untilAsync(async () => !(await listens(port)), WAIT_MS, 5)
  await start(4)
  const movedOver = await untilAsync(async () => keeperOf() !== undefined && (await listens(port)), WAIT_MS, 5)
  check(
    `when that daemon ends, a daemon of this version opens the door from the family’s record (profile ${keeperOf()}’s, with profile 4’s daemon of this version started then), and the phone paired before gets in with no code`,
    movedOver && keeperOf() !== undefined && kept()?.on === true && (await viaServe()).status === 200,
    JSON.stringify({ kept: kept(), listens: await listens(port) }),
  )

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
} finally {
  hangUpEveryPhone()
  for (const stranger of strangers) stranger.kill('SIGKILL')
  for (const made of started) await stopGateDaemon(made)
  await fixture.close()
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-slow-family-door: ALL LAWS HOLD' : `\nprove-slow-family-door: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
