#!/usr/bin/env bun
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineConnectorV1 } from '../../src/engine/connector/types.ts'
import type { Message } from '../../src/engine/message-shapes/message.ts'
import type { DesktopDriver } from '../../src/integrations/desktop/driver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'

const scratch = mkdtempSync(join(tmpdir(), 'companion-host-'))
const home = join(scratch, 'home')
const project = join(scratch, 'project')
mkdirSync(home, { recursive: true })
mkdirSync(project, { recursive: true })
seedFirstRun(home, [project])
process.env.HOME = scratch
process.env.USERPROFILE = scratch
process.env.MERCURY_CONFIG_DIR = home
process.chdir(project)
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const { CompanionHost, COMPANION_REFUSALS } = await import('../../src/integrations/desktop/companionHost.ts')
const { checkMark } = await import('../../src/integrations/desktop/companionProof.ts')
const { COMPANION_MARK } = await import('../../src/integrations/desktop/companionWire.ts')
const { encodePng } = await import('../../src/platform/images/imageProcessorJs.ts')
const { ComputerPilot, COMPUTER_PILOT_ANSWERS } = await import('../../src/screen/chat/computerPilot.ts')
const { keepCompanionAnswer, switchCompanion } = await import('../../src/integrations/desktop/companionData.ts')
const { extensionId } = await import('../../src/integrations/extensions/manifest.ts')
const { setFocusedSessionConnector } = await import('../../src/engine/connector/focusedConnector.ts')
const { createAssistantMessage, createUserMessage } = await import('../../src/engine/message-shapes/factories.ts')

let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail.slice(0, 600)}` : ''}`)
}

const standIn = join(scratch, 'bar.cjs')
writeFileSync(standIn, String.raw`const fs = require('node:fs')
const [state, log, plan] = process.argv.slice(2)
const keep = fields => fs.writeFileSync(state, JSON.stringify(fields))
const send = (type, fields = {}) => process.stdout.write(JSON.stringify({ v: 1, type, ...fields }) + '\n')
let pane = { shown: false, private: false }
keep(pane)
fs.appendFileSync(log, JSON.stringify({ started: process.pid }) + '\n')
require('node:readline').createInterface({ input: process.stdin }).on('line', row => {
  const frame = JSON.parse(row)
  fs.appendFileSync(log, JSON.stringify({ in: frame.type, frame }) + '\n')
  if (frame.type === 'hello') {
    if (plan === 'quit') process.exit(3)
    send('ready', { input: true })
    pane = { shown: true, private: false }
    keep(pane)
    send('probe', { protected: false, x: 40, y: 40 })
  }
  if (frame.type === 'protect') {
    pane = { shown: true, private: true }
    keep(pane)
    send('probe', { protected: true, x: plan === 'moved' ? 120 : 40, y: 40 })
  }
  if (frame.type === 'close' || frame.type === 'ended') process.exit(0)
}).on('close', () => process.exit(0))
const talk = setInterval(() => {
  if (!fs.existsSync(state + '.talk')) return
  clearInterval(talk)
  send('send', { id: 1, text: 'from the bar' })
  send('stop')
}, 20)
`)

const DISPLAYS = [
  { index: 0, id: 'left', originX: 0, originY: 0, width: 200, height: 100, scale: 1, primary: true },
  { index: 1, id: 'right', originX: 200, originY: 0, width: 200, height: 100, scale: 1, primary: false },
]

function picture(state: string, display: (typeof DISPLAYS)[number]): Buffer {
  const data = new Uint8Array(display.width * display.height * 4).fill(40)
  const pane = existsSync(state) ? (JSON.parse(readFileSync(state, 'utf8')) as { shown: boolean; private: boolean }) : { shown: false, private: false }
  if (display.id === 'left' && pane.shown && !pane.private) {
    for (let y = 40; y < 40 + COMPANION_MARK.rows * COMPANION_MARK.cell; y++) {
      for (let x = 40; x < 40 + COMPANION_MARK.columns * COMPANION_MARK.cell; x++) {
        const first = (Math.floor((x - 40) / COMPANION_MARK.cell) + Math.floor((y - 40) / COMPANION_MARK.cell)) % 2 === 0
        data.set(first ? [255, 0, 255, 255] : [0, 255, 0, 255], (y * display.width + x) * 4)
      }
    }
  }
  return encodePng({ width: display.width, height: display.height, data })
}

type Refusal = keyof typeof COMPANION_REFUSALS

interface Seat {
  acts: string[]
  said: Refusal[]
  told: string[]
  spawned: number[]
  took: Set<string>
  session: EngineConnectorV1
  show(rows: Message[]): void
}

function seatOf(name: string): Seat {
  let transcript: Message[] = []
  const listeners = new Set<() => void>()
  const seat: Seat = {
    acts: [],
    said: [],
    told: [],
    spawned: [],
    took: new Set(),
    session: null as unknown as EngineConnectorV1,
    show: rows => {
      transcript = rows
      for (const listener of [...listeners]) listener()
    },
  }
  seat.session = {
    sessionId: () => `session-${name}`,
    sessionRows: () => transcript,
    subscribeRecords: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    tookFromHere: (id: string) => seat.took.has(id),
    sendWords: async (text: string) => {
      seat.acts.push(`send ${text}`)
      return { state: 'accepted' as const }
    },
    screenCompanion: async (pid: number | null, editing: boolean) => {
      seat.acts.push(pid === null ? 'presence gone' : `presence ${editing ? 'editing' : 'shown'}`)
      if (pid !== null) seat.spawned.push(pid)
      return { outcome: 'applied' as const }
    },
    addDisplayRow: (row: Message) => {
      const text = (row as { content?: string }).content ?? ''
      seat.told.push(text)
      const refusal = (Object.keys(COMPANION_REFUSALS) as Refusal[]).find(why => COMPANION_REFUSALS[why] === text)
      if (refusal !== undefined) seat.said.push(refusal)
    },
  } as unknown as EngineConnectorV1
  return seat
}

interface Bar {
  state: string
  log: string
  driver: DesktopDriver
  displayReads: () => number
  launch: { command: string; args: string[] }
  frames: () => Array<{ in?: string; started?: number; frame?: Record<string, unknown> }>
}

interface Case extends Bar {
  said: Refusal[]
  spawned: number[]
  host: InstanceType<typeof CompanionHost>
}

function barOf(name: string, plan: string): Bar {
  const state = join(scratch, `${name}.json`)
  const log = join(scratch, `${name}.jsonl`)
  let reads = 0
  const rearranged = (): boolean => plan === 'rearranged' && existsSync(state) && (JSON.parse(readFileSync(state, 'utf8')) as { private: boolean }).private
  const driver = {
    displays: async () => {
      reads++
      return { ok: true as const, value: { displays: rearranged() ? DISPLAYS.map(d => ({ ...d, id: `${d.id}-again` })) : DISPLAYS, fingerprint: 'two' } }
    },
    capture: async (index: number) => {
      const display = DISPLAYS[index]!
      return { ok: true as const, value: { png: picture(state, display), width: display.width, height: display.height, scale: 1, display: index, displayId: rearranged() ? `${display.id}-again` : display.id, originX: display.originX, originY: display.originY, capturedAt: Date.now() } }
    },
  } as unknown as DesktopDriver
  const frames = (): Array<{ in?: string; started?: number; frame?: Record<string, unknown> }> => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [])
  return { state, log, driver, displayReads: () => reads, launch: { command: process.execPath, args: [standIn, state, log, plan] }, frames }
}

function startCase(name: string, plan: string): Case {
  const bar = barOf(name, plan)
  const seat = seatOf(name)
  const host = new CompanionHost({ launch: bar.launch, driver: bar.driver, session: seat.session, interrupt: () => true, rest: () => ({ edge: 'bottom', fraction: 0.5 }), shortcut: () => null, keepRest: () => {} })
  return { ...bar, said: seat.said, spawned: seat.spawned, host }
}

const settle = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const until = async (ok: () => boolean, ms = 3000): Promise<boolean> => {
  for (let waited = 0; waited < ms; waited += 25) {
    if (ok()) return true
    await settle(25)
  }
  return ok()
}
const kinds = (c: Case): string[] => c.frames().flatMap(f => (f.in === undefined ? [] : [f.in]))

console.log('the screen companion host, across the orders of its events')
{
  const c = startCase('let-go-during-check', 'normal')
  c.host.hold(true)
  c.host.hold(false)
  await until(() => kinds(c).includes('show'))
  const before = kinds(c).slice(0, kinds(c).indexOf('show') + 1)
  check('a screen let go during the check: the bar is told only hello, protect and show until it is shown', before.join(',') === 'hello,protect,show', kinds(c).join(','))
  await until(() => kinds(c).includes('held'), 500)
  check('then it is told it is let go, and closed at the end of the grace', kinds(c)[kinds(c).indexOf('show') + 1] === 'held' && (await until(() => kinds(c).includes('close'), 4000)), kinds(c).join(','))
  c.host.dispose()
}
{
  const c = startCase('restart-in-grace', 'normal')
  c.host.hold(true)
  await until(() => kinds(c).includes('show'))
  c.host.hold(false)
  c.host.restart()
  check('a restart asked during the grace starts no new bar for a screen nobody holds', c.spawned.length === 1 && (await until(() => kinds(c).includes('close'))), JSON.stringify({ spawned: c.spawned, frames: kinds(c) }))
  c.host.dispose()
}
{
  const c = startCase('moved', 'moved')
  c.host.hold(true)
  await until(() => c.said.length > 0 || kinds(c).includes('show'))
  check('a second probe at another spot than the first is not a check: the bar is never shown and the terminal says it could not check', !kinds(c).includes('show') && c.said.join(',') === 'unchecked' && (await until(() => kinds(c).includes('close'), 1000)), `${kinds(c).join(',')} · said ${c.said.join(',')}`)
  c.host.dispose()
}
{
  const c = startCase('quit', 'quit')
  c.host.hold(true)
  await until(() => c.said.length > 0, 2000)
  check('a bar that ends before its check is done gives the one line that it could not be checked, never silence', c.said.join(',') === 'unchecked', `said ${c.said.join(',') || 'nothing'}`)
  c.host.hold(false)
  c.host.hold(true)
  check('and it is not started again in that session', c.spawned.length === 1, JSON.stringify({ spawned: c.spawned }))
  c.host.dispose()
}
{
  const c = startCase('other-display', 'normal')
  c.host.hold(true)
  await until(() => kinds(c).includes('show'))
  c.host.workAt({ x: 260, y: 60 })
  await until(() => c.frames().filter(f => f.in === 'hello').length === 2, 3000)
  const hellos = c.frames().filter(f => f.in === 'hello')
  check('an act on another display than the one the check ran on ends that bar and starts a fresh one, told the point', c.frames().filter(f => f.started !== undefined).length === 2 && JSON.stringify(hellos.at(-1)?.frame?.work) === JSON.stringify({ x: 260, y: 60 }), JSON.stringify(c.frames().map(f => f.in ?? `started ${f.started}`)))
  await until(() => kinds(c).filter(k => k === 'show').length === 2)
  const readsBefore = c.displayReads()
  c.host.workAt({ x: 60, y: 60 })
  await until(() => c.displayReads() > readsBefore)
  await Promise.resolve()
  check('an act on the display the fresh bar was checked on keeps it', c.spawned.length === 2, JSON.stringify({ spawned: c.spawned, frames: kinds(c) }))
  c.host.dispose()
}

{
  const c = startCase('rearranged', 'rearranged')
  c.host.hold(true)
  await until(() => c.said.length > 0 || kinds(c).includes('show'))
  check('a second check that reads another display at the same spot is not the same check: never shown, could not check', !kinds(c).includes('show') && c.said.join(',') === 'unchecked', `${kinds(c).join(',')} · said ${c.said.join(',')}`)
  c.host.dispose()
}
{
  const c = startCase('act-during-check', 'normal')
  c.host.hold(true)
  c.host.workAt({ x: 260, y: 60 })
  await until(() => c.frames().filter(f => f.in === 'hello').length === 2, 3000)
  check('an act on another display while the check runs is followed once the bar is shown', c.frames().filter(f => f.started !== undefined).length === 2 && JSON.stringify(c.frames().filter(f => f.in === 'hello').at(-1)?.frame?.work) === JSON.stringify({ x: 260, y: 60 }), JSON.stringify(c.frames().map(f => f.in ?? `started ${f.started}`)))
  c.host.dispose()
}
{
  const c = startCase('idle-point', 'normal')
  c.host.workAt({ x: 260, y: 60 })
  c.host.hold(true)
  await until(() => kinds(c).includes('hello'))
  check('a point from an act while nothing held the screen is not the next bar\'s hint', c.frames().find(f => f.in === 'hello')?.frame?.work === undefined, JSON.stringify(c.frames().find(f => f.in === 'hello')))
  c.host.dispose()
}

const companionId = extensionId('computerpilot', 'mercury')
const human = (uuid: string, text: string): Message => createUserMessage({ uuid, content: text })
const reply = (text: string): Message => createAssistantMessage({ content: text })
const linesTold = (bar: Bar): string[] => bar.frames().flatMap(f => (f.in === 'lines' ? [JSON.stringify(f.frame?.items)] : []))

function pilotOf(seat: Seat, bar: Bar): { pilot: InstanceType<typeof ComputerPilot>; offers: Array<(add: boolean) => void> } {
  const offers: Array<(add: boolean) => void> = []
  const pilot = new ComputerPilot({
    id: companionId,
    session: seat.session,
    screen: () => ({ launch: bar.launch, driver: bar.driver }),
    interrupt: session => {
      seatOfSession.get(session)?.acts.push('stop')
      return true
    },
    offer: answer => offers.push(answer),
    closeOffer: () => {},
  })
  return { pilot, offers }
}
const seatOfSession = new Map<EngineConnectorV1, Seat>()
const seatNamed = (name: string): Seat => {
  const seat = seatOf(name)
  seatOfSession.set(seat.session, seat)
  return seat
}

console.log('\nthe window\'s pilot, across the orders of its events')
{
  const a = seatNamed('offer-a')
  setFocusedSessionConnector(a.session)
  const bar = barOf('stale-offer', 'normal')
  const { pilot, offers } = pilotOf(a, bar)
  a.took.add('local-1')
  const local = [human('local-1', 'move the layer'), reply('Moving the layer.')]
  a.show(local)
  pilot.claimed(true)
  check('his own turn holding the screen offers the bar once', offers.length === 1, `offers ${offers.length}`)
  pilot.claimed(false)
  const outside = [...local, human('outside-1', 'Outside second'), reply('Outside work.')]
  a.show(outside)
  pilot.claimed(true)
  offers[0]!(true)
  await settle(400)
  check('the offer left unanswered, answered yes while a turn begun elsewhere holds the screen: his yes is kept and no bar starts for that turn', bar.frames().length === 0 && a.told.includes(COMPUTER_PILOT_ANSWERS.added), JSON.stringify({ frames: bar.frames().map(f => f.in ?? `started ${f.started}`), told: a.told }))
  a.took.add('local-2')
  a.show([...outside, human('local-2', 'again from here')])
  await until(() => linesTold(bar).length > 0)
  check('and the next turn he begins here while the screen is held starts it', bar.frames().some(f => f.started !== undefined) && linesTold(bar).length > 0, JSON.stringify(bar.frames().map(f => f.in ?? `started ${f.started}`)))
  pilot.dispose()
}
keepCompanionAnswer(companionId, 'added')
if ((await switchCompanion(companionId, true)).state !== 'switched') throw new Error('the companion could not be switched on in the scratch home')
for (const early of [false, true]) {
  const a = seatNamed(`grace-${early}`)
  setFocusedSessionConnector(a.session)
  const bar = barOf(`grace-${early}`, 'normal')
  const { pilot } = pilotOf(a, bar)
  a.took.add('local-1')
  const local = [human('local-1', 'move the layer'), reply('Moving the layer.')]
  a.show(local)
  pilot.claimed(true)
  if (!early) await until(() => bar.frames().some(f => f.in === 'show'))
  pilot.claimed(false)
  if (!early) await until(() => bar.frames().some(f => f.in === 'held'))
  a.show([...local, human('outside-1', 'Outside second'), reply('Outside work.')])
  pilot.claimed(true)
  await until(() => bar.frames().some(f => f.in === 'show'))
  await settle(300)
  const outsideTold = linesTold(bar).filter(items => items.includes('Outside'))
  const letGo = bar.frames().findLast(f => f.in === 'held')?.frame?.active === false
  check(early
    ? 'his bar let go while its check still runs, then a turn begun elsewhere takes the screen: the bar, shown when its check ends, holds none of that turn\'s lines and is told it is let go'
    : 'his bar in its grace, then a turn begun elsewhere takes the screen before it ends: no line of that turn reaches the bar and it stays let go', outsideTold.length === 0 && letGo && linesTold(bar).some(items => items.includes('Moving the layer.')), JSON.stringify({ lines: linesTold(bar), frames: bar.frames().map(f => f.in ?? `started ${f.started}`) }))
  pilot.dispose()
}
{
  const a = seatNamed('queued')
  setFocusedSessionConnector(a.session)
  const bar = barOf('queued', 'normal')
  const { pilot } = pilotOf(a, bar)
  a.took.add('local-1')
  const outside = [human('local-1', 'move the layer'), reply('Moving the layer.'), human('outside-1', 'Outside second'), reply('Outside work.')]
  a.show(outside)
  pilot.claimed(true)
  a.took.add('local-2')
  a.show([...outside, reply('Outside still at work.')])
  await settle(300)
  check('a turn begun elsewhere holds the screen and he sends a line here that waits in it: the session\'s own rows still begin with the outside line, so no bar starts', bar.frames().length === 0, JSON.stringify(bar.frames().map(f => f.in ?? `started ${f.started}`)))
  pilot.claimed(false)
  a.show([...outside, reply('Outside done.'), human('local-2', 'A queued local line')])
  pilot.claimed(true)
  await until(() => bar.frames().some(f => f.in === 'show'))
  check('and when that line begins the next turn and it holds the screen, the bar starts', bar.frames().some(f => f.in === 'show'), JSON.stringify(bar.frames().map(f => f.in ?? `started ${f.started}`)))
  pilot.dispose()
}
{
  const a = seatNamed('focus-a')
  const b = seatNamed('focus-b')
  const bar = barOf('focus', 'normal')
  setFocusedSessionConnector(a.session)
  const { pilot } = pilotOf(a, bar)
  a.took.add('local-1')
  a.show([human('local-1', 'move the layer')])
  pilot.claimed(true)
  await until(() => bar.frames().some(f => f.in === 'show'))
  setFocusedSessionConnector(b.session)
  writeFileSync(`${bar.state}.talk`, '')
  await until(() => a.acts.includes('stop') && a.acts.includes('send from the bar'))
  pilot.dispose()
  await until(() => a.acts.at(-1) === 'presence gone')
  check('the window turns to another session before the bar sends a line and stops the turn, and before its bar is torn down: the line, the stop and the closing presence go to the session the bar was made for, and the other session gets nothing', a.acts.filter(act => act !== 'presence shown').join(',') === 'send from the bar,stop,presence gone' && b.acts.length === 0, JSON.stringify({ a: a.acts, b: b.acts }))
}

function markedDriver(first: number, second: number): DesktopDriver {
  const display = DISPLAYS[0]!
  const data = new Uint8Array(display.width * display.height * 4).fill(40)
  for (let y = 40; y < 40 + COMPANION_MARK.rows * COMPANION_MARK.cell; y++) {
    for (let x = 40; x < 40 + COMPANION_MARK.columns * COMPANION_MARK.cell; x++) {
      const odd = (Math.floor((x - 40) / COMPANION_MARK.cell) + Math.floor((y - 40) / COMPANION_MARK.cell)) % 2 === 1
      data.set(odd ? [100, 100 + second, 100, 255] : [100 + first, 100, 100 + first, 255], (y * display.width + x) * 4)
    }
  }
  const png = encodePng({ width: display.width, height: display.height, data })
  return {
    displays: async () => ({ ok: true as const, value: { displays: DISPLAYS, fingerprint: 'two' } }),
    capture: async () => ({ ok: true as const, value: { png, width: display.width, height: display.height, scale: 1, display: 0, displayId: display.id, originX: 0, originY: 0, capturedAt: Date.now() } }),
  } as unknown as DesktopDriver
}

console.log('\nthe mark read through the driver\'s capture, at the contract\'s minimum')
{
  const signal = new AbortController().signal
  const at = { x: 40, y: 40 }
  check('the mark as this Mac drew it (134 and 91 by the channel test) is seen', (await checkMark(markedDriver(134, 91), at, 'seen', signal)).reading === 'seen')
  check(`a mark just above the minimum (${COMPANION_MARK.minimum + 1}) is seen`, (await checkMark(markedDriver(COMPANION_MARK.minimum + 1, COMPANION_MARK.minimum + 1), at, 'seen', signal)).reading === 'seen')
  check(`a mark just below it (${COMPANION_MARK.minimum - 1}) is not, and the bar is not shown on it`, (await checkMark(markedDriver(COMPANION_MARK.minimum - 1, COMPANION_MARK.minimum - 1), at, 'seen', signal)).reading !== 'seen')
}

console.log(`\nprove-companion-host-orders: ${checks} checks, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
