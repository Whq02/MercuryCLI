#!/usr/bin/env bun
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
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
const { CompanionHost, COMPANION_END_MS, COMPANION_RECEIPTS, COMPANION_REFUSALS, COMPANION_START_MS } = await import('../../src/integrations/desktop/companionHost.ts')
const { readMark, sampleMark } = await import('../../src/integrations/desktop/companionProof.ts')
const { COMPANION_MARK } = await import('../../src/integrations/desktop/companionWire.ts')
const { encodePng } = await import('../../src/platform/images/imageProcessorJs.ts')
const { ComputerPilot } = await import('../../src/screen/chat/computerPilot.ts')
const { companionOn, switchCompanion } = await import('../../src/integrations/desktop/companionData.ts')
const { extensionId } = await import('../../src/integrations/extensions/manifest.ts')
const { setFocusedSessionConnector } = await import('../../src/engine/connector/focusedConnector.ts')
const { createAssistantMessage, createUserMessage } = await import('../../src/engine/message-shapes/factories.ts')
const { SendsPart } = await import('../../src/engine/connector/daemon/sends.ts')
const { DeliveryPart } = await import('../../src/engine/connector/daemon/delivery.ts')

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
const send = (type, fields = {}) => process.stdout.write(JSON.stringify({ v: 4, type, ...fields }) + '\n')
let pane = { shown: false, private: false }
keep(pane)
const inbox = state + '.' + process.pid + '.say'
fs.writeFileSync(inbox, '')
fs.appendFileSync(log, JSON.stringify({ started: process.pid, inbox }) + '\n')
require('node:readline').createInterface({ input: process.stdin }).on('line', row => {
  const frame = JSON.parse(row)
  fs.appendFileSync(log, JSON.stringify({ in: frame.type, frame }) + '\n')
  if (frame.type === 'hello') {
    if (plan === 'quit') process.exit(3)
    if (plan === 'silent') return
    if (plan === 'older') {
      process.stdout.write(JSON.stringify({ v: 1, type: 'ready', input: true }) + '\n')
      return
    }
    if (plan === 'early') send('took', { at: Date.now() })
    send('ready', { input: true, x: 40, y: 40 })
  }
  if (frame.type === 'mark') {
    pane = { shown: true, private: false }
    keep(pane)
    send('probe', { protected: false, x: 40, y: 40 })
  }
  if (frame.type === 'protect') {
    pane = { shown: true, private: true }
    keep(pane)
    send('probe', { protected: true, x: plan === 'moved' ? 120 : 40, y: 40 })
  }
  if (plan !== 'stubborn' && (frame.type === 'close' || frame.type === 'ended')) process.exit(0)
}).on('close', () => {
  if (plan !== 'stubborn') process.exit(0)
  fs.appendFileSync(log, JSON.stringify({ eof: process.pid }) + '\n')
})
if (plan === 'stubborn') process.on('SIGTERM', () => fs.appendFileSync(log, JSON.stringify({ term: process.pid }) + '\n'))
let said = 0
const speak = () => {
  const rows = fs.readFileSync(inbox, 'utf8').split('\n').filter(Boolean)
  for (const row of rows.slice(said)) process.stdout.write(row + '\n')
  said = rows.length
}
speak()
setInterval(speak, 20)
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
        data.set(first ? [160, 84, 160, 255] : [52, 131, 52, 255], (y * display.width + x) * 4)
      }
    }
  }
  return encodePng({ width: display.width, height: display.height, data })
}

type Refusal = keyof typeof COMPANION_REFUSALS

type Receipt = 'accepted' | 'pending' | 'refused'

interface Seat {
  acts: string[]
  said: Refusal[]
  told: string[]
  keys: number[]
  took: Set<string>
  lines: string[]
  receipts: Array<Receipt | { state: Receipt; after: Promise<void> }>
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
    keys: [],
    took: new Set(),
    lines: [],
    receipts: [],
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
    tookSentLine: (id: string) => seat.took.has(id) || transcript.some(row => row.uuid === id),
    sendWords: async (text: string, opts?: { clientMessageId?: string }) => {
      seat.acts.push(`send ${text}`)
      seat.lines.push(opts?.clientMessageId ?? '')
      const next = seat.receipts.shift() ?? 'accepted'
      const state = typeof next === 'string' ? next : (await next.after, next.state)
      if (state === 'accepted' && opts?.clientMessageId !== undefined) seat.took.add(opts.clientMessageId)
      return state === 'accepted' ? { state } : { state, detail: state }
    },
    screenCompanion: async (took: readonly number[]) => {
      seat.acts.push('keys')
      seat.keys.push(...took)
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
  say(...messages: Array<Record<string, unknown>>): void
  log: string
  driver: DesktopDriver
  displayReads: () => number
  launch: { command: string; args: string[] }
  frames: () => Array<{ in?: string; started?: number; inbox?: string; frame?: Record<string, unknown>; eof?: number; term?: number }>
}

interface Case extends Bar {
  said: Refusal[]
  spawned: () => number
  host: InstanceType<typeof CompanionHost>
}

function barOf(name: string, plan: string, command = process.execPath): Bar & { unplug(): void } {
  const state = join(scratch, `${name}.json`)
  const log = join(scratch, `${name}.jsonl`)
  let reads = 0
  let unplugged = false
  const rearranged = (): boolean => plan === 'rearranged' && existsSync(state) && (JSON.parse(readFileSync(state, 'utf8')) as { private: boolean }).private
  const driver = {
    displays: async () => {
      reads++
      const displays = rearranged() ? DISPLAYS.map(d => ({ ...d, id: `${d.id}-again` })) : unplugged ? DISPLAYS.filter(d => d.id !== 'left') : DISPLAYS
      return { ok: true as const, value: { displays, fingerprint: 'two' } }
    },
    capture: async (index: number) => {
      const display = DISPLAYS[index]!
      return { ok: true as const, value: { png: picture(state, display), width: display.width, height: display.height, scale: 1, display: index, displayId: rearranged() ? `${display.id}-again` : display.id, originX: display.originX, originY: display.originY, capturedAt: Date.now() } }
    },
  } as unknown as DesktopDriver
  const frames: Bar['frames'] = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [])
  const say: Bar['say'] = (...messages) => {
    const inbox = frames().findLast(f => f.started !== undefined)?.inbox
    if (inbox === undefined) throw new Error(`${name}: no bar started to receive ${messages.map(m => m.type).join(', ')}`)
    appendFileSync(inbox, messages.map(message => JSON.stringify({ v: 4, ...message }) + '\n').join(''))
  }
  return { say, log, driver, displayReads: () => reads, launch: { command, args: [standIn, state, log, plan] }, frames, unplug: () => { unplugged = true } }
}

function startCase(name: string, plan: string, seat: Seat = seatOf(name), command = process.execPath): Case & { seat: Seat; unplug(): void } {
  const bar = barOf(name, plan, command)
  const host = new CompanionHost({ launch: bar.launch, driver: bar.driver, session: seat.session, interrupt: () => true, rest: () => ({ edge: 'bottom', fraction: 0.5 }), shortcut: () => null, turnOff: async () => {}, keepRest: () => {} })
  return { ...bar, seat, said: seat.said, spawned: () => bar.frames().filter(f => f.started !== undefined).length, host }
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
const alive = (pid: number | undefined): boolean => {
  if (pid === undefined) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function silentStart(): Promise<void> {
  const c = startCase('silent', 'silent')
  const from = Date.now()
  c.host.hold(true)
  await until(() => c.said.length > 0, COMPANION_START_MS + 2000)
  const elapsed = Date.now() - from
  const closed = await until(() => kinds(c).includes('close'), 1000)
  check(`a bar that says nothing after hello is given ${COMPANION_START_MS} ms and then the one line that it could not be checked`, c.said.join(',') === 'unchecked' && elapsed >= COMPANION_START_MS - 50 && closed, `${kinds(c).join(',')} · said ${c.said.join(',')} after ${elapsed} ms`)
  await c.host.dispose()
}

console.log('the screen companion host, across the orders of its events')
const startupEnds = silentStart()
let graceEnds: Promise<void> = Promise.resolve()
{
  const c = startCase('let-go-during-check', 'normal')
  c.host.hold(true)
  c.host.hold(false)
  await c.host.dispose()
  check('a screen let go during the check closes the pane without ever showing it', kinds(c).join(',') === 'hello,close', kinds(c).join(','))
  check('no line or active frame reaches the cancelled pane', !kinds(c).some(k => ['held', 'lines', 'show'].includes(k)) && c.said.length === 0, kinds(c).join(','))
}
{
  const c = startCase('let-go-after-show', 'normal')
  c.host.hold(true)
  await until(() => kinds(c).includes('show'))
  c.host.hold(false)
  graceEnds = until(() => kinds(c).includes('close'), 4000).then(closed => {
    check('and it is closed at the end of the grace', closed, kinds(c).join(','))
    c.host.dispose()
  })
}
{
  const c = startCase('restart-in-grace', 'normal')
  c.host.hold(true)
  await until(() => kinds(c).includes('show'))
  c.host.hold(false)
  c.host.restart()
  check('a restart asked during the grace starts no new bar for a screen nobody holds', c.spawned() === 1 && (await until(() => kinds(c).includes('close'))), JSON.stringify({ spawned: c.spawned(), frames: kinds(c) }))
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
  check('and it is not started again in that session', c.spawned() === 1, JSON.stringify({ spawned: c.spawned() }))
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
  check('an act on the display the fresh bar was checked on keeps it', c.spawned() === 2, JSON.stringify({ spawned: c.spawned(), frames: kinds(c) }))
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

function pilotOf(seat: Seat, bar: Bar): InstanceType<typeof ComputerPilot> {
  return new ComputerPilot({
    id: companionId,
    session: seat.session,
    screen: () => ({ ok: true, screen: { launch: bar.launch, driver: bar.driver } }),
    interrupt: session => {
      seatOfSession.get(session)?.acts.push('stop')
      return true
    },
  })
}
const seatOfSession = new Map<EngineConnectorV1, Seat>()
const seatNamed = (name: string): Seat => {
  const seat = seatOf(name)
  seatOfSession.set(seat.session, seat)
  return seat
}

console.log('\nthe window\'s pilot, across the orders of its events')
{
  const a = seatNamed('first')
  setFocusedSessionConnector(a.session)
  const bar = barOf('first', 'normal')
  const pilot = pilotOf(a, bar)
  a.took.add('local-1')
  const local = [human('local-1', 'move the layer'), reply('Moving the layer.')]
  a.show(local)
  pilot.claimed(true)
  const shown = await until(() => linesTold(bar).length > 0)
  check('the first local turn starts a checked bar with no question', shown && a.told.length === 0, JSON.stringify(a.told))
  if (shown) bar.say({ type: 'off' })
  await until(() => a.told.length > 0)
  check('Off ends the bar and tells the operator once, without stopping the turn', !companionOn(companionId) && bar.frames().some(f => f.in === 'ended') && a.acts.length === 0 && a.told.join(',') === 'Computer Pilot is off. /computerpilot brings it back.', JSON.stringify(a.told))
  pilot.claimed(false)
  pilot.claimed(true)
  check('the next local claim stays off', bar.frames().filter(f => f.started !== undefined).length === 1 && !companionOn(companionId))
  const outside = [...local, human('outside-1', 'Outside second'), reply('Outside work.')]
  a.show(outside)
  if ((await switchCompanion(companionId, true)).state !== 'switched') throw new Error('the companion could not be switched on in the scratch home')
  await pilot.switched()
  check('turning it back on in a remote turn does not give that turn a bar', bar.frames().filter(f => f.in === 'show').length === 1)
  a.took.add('local-2')
  a.show([...outside, human('local-2', 'again from here')])
  check('the next turn begun here while the screen is held starts it again', await until(() => linesTold(bar).some(line => line.includes('again from here'))))
  pilot.dispose()
}
{
  const a = seatNamed('missing-pack')
  a.took.add('local')
  a.show([human('local', 'move the layer')])
  const pilot = new ComputerPilot({ id: companionId, session: a.session, interrupt: () => false, screen: () => ({ ok: false, why: 'desktop pack unavailable' }) })
  pilot.claimed(true)
  pilot.claimed(false)
  pilot.claimed(true)
  check('a missing pack is explained just once', a.told.join(',') === 'desktop pack unavailable', JSON.stringify(a.told))
  pilot.dispose()
}
for (const early of [false, true]) {
  const a = seatNamed(`grace-${early}`)
  setFocusedSessionConnector(a.session)
  const bar = barOf(`grace-${early}`, 'normal')
  const pilot = pilotOf(a, bar)
  a.took.add('local-1')
  const local = [human('local-1', 'move the layer'), reply('Moving the layer.')]
  a.show(local)
  pilot.claimed(true)
  if (!early) await until(() => bar.frames().some(f => f.in === 'show'))
  pilot.claimed(false)
  if (!early) await until(() => bar.frames().some(f => f.in === 'held'))
  a.show([...local, human('outside-1', 'Outside second'), reply('Outside work.')])
  pilot.claimed(true)
  await until(() => bar.frames().some(f => f.in === (early ? 'close' : 'show')))
  await settle(300)
  const outsideTold = linesTold(bar).filter(items => items.includes('Outside'))
  const letGo = bar.frames().findLast(f => f.in === 'held')?.frame?.active === false
  if (early) {
    check('a remote claim cannot revive a bar released during its check', bar.frames().some(f => f.in === 'close') && !bar.frames().some(f => f.in === 'show') && linesTold(bar).length === 0, JSON.stringify(bar.frames()))
  } else {
    check('a turn begun elsewhere during grace cannot take the local bar or send it lines', outsideTold.length === 0 && letGo && linesTold(bar).some(items => items.includes('Moving the layer.')), JSON.stringify({ lines: linesTold(bar), frames: bar.frames() }))
  }
  pilot.dispose()
}
{
  const a = seatNamed('queued')
  setFocusedSessionConnector(a.session)
  const bar = barOf('queued', 'normal')
  const pilot = pilotOf(a, bar)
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
  const pilot = pilotOf(a, bar)
  a.took.add('local-1')
  a.show([human('local-1', 'move the layer')])
  pilot.claimed(true)
  await until(() => bar.frames().some(f => f.in === 'show'))
  setFocusedSessionConnector(b.session)
  bar.say({ type: 'send', id: 1, text: 'from the bar' }, { type: 'stop' })
  await until(() => a.acts.includes('stop') && a.acts.includes('send from the bar'))
  pilot.dispose()
  check('the window turns to another session before the bar sends a line and stops the turn: the line and the stop go to the session the bar was made for, and the other session gets nothing', a.acts.join(',') === 'send from the bar,stop' && b.acts.length === 0, JSON.stringify({ a: a.acts, b: b.acts }))
}

console.log('\nversion 4: the start, a line that is not confirmed, keys and a display that goes')
const rows: Array<(check: (label: string, ok: boolean, detail?: string) => void) => Promise<void>> = []
rows.push(async check => {
  const c = startCase('older', 'older')
  c.host.hold(true)
  await until(() => c.said.length > 0, 2000)
  check('a bar that answers in an older version of the wire before it is shown gives the one line that it could not be checked, and is closed', c.said.join(',') === 'unchecked' && !kinds(c).includes('protect') && (await until(() => kinds(c).includes('close'), 1000)), `${kinds(c).join(',')} · said ${c.said.join(',')}`)
  c.host.dispose()
})
rows.push(async check => {
  const c = startCase('early', 'early')
  c.host.hold(true)
  await until(() => c.said.length > 0, 2000)
  check('a bar that reports a key before it is shown is not checked: the one line, no key reaches the session, and it is closed', c.said.join(',') === 'unchecked' && c.seat.keys.length === 0 && !kinds(c).includes('show'), `${kinds(c).join(',')} · said ${c.said.join(',')} · keys ${c.seat.keys.length}`)
  c.host.dispose()
})
rows.push(async check => {
  const c = startCase('typing', 'normal')
  c.host.hold(true)
  await until(() => kinds(c).includes('show'))
  c.say(...[1000, 1001.5, 1003, 1004].map(at => ({ type: 'took', at })))
  await until(() => c.seat.keys.length === 4, 1000)
  check('the times of the keys the shown bar took reach its session, all of them and in order, and nothing of the keys themselves', JSON.stringify(c.seat.keys) === JSON.stringify([1000, 1001.5, 1003, 1004]), JSON.stringify(c.seat.keys))
  c.host.dispose()
})
const answers = (c: Case): string[] => c.frames().flatMap(f => (f.in === 'pending' || f.in === 'accepted' || f.in === 'refused' ? [`${f.in}:${String(f.frame?.id)}`] : []))
const gate = (): { after: Promise<void>; open(): void } => {
  let open = (): void => {}
  const after = new Promise<void>(resolve => (open = resolve))
  return { after, open }
}
rows.push(async check => {
  const c = startCase('pending', 'normal')
  c.seat.receipts.push('pending')
  c.host.hold(true)
  await until(() => kinds(c).includes('show'))
  c.say({ type: 'send', id: 1, text: 'make it blue' })
  await until(() => kinds(c).includes('pending'), 1000)
  c.seat.show([human(c.seat.lines[0]!, 'make it blue')])
  await until(() => kinds(c).includes('accepted'), 1000)
  check('a line the session has not confirmed is answered pending; when its id is in the session\'s kept rows, the same id is answered accepted', answers(c).join(',') === 'pending:1,accepted:1' && c.seat.lines.length === 1, JSON.stringify({ answers: answers(c), lines: c.seat.lines }))
  c.host.dispose()
})
rows.push(async check => {
  const c = startCase('landed-first', 'normal')
  const call = gate()
  c.seat.receipts.push({ state: 'pending', after: call.after })
  c.host.hold(true)
  await until(() => kinds(c).includes('show'))
  c.say({ type: 'send', id: 1, text: 'make it blue' })
  await until(() => c.seat.lines.length === 1, 1000)
  c.seat.show([human(c.seat.lines[0]!, 'make it blue')])
  await until(() => kinds(c).includes('accepted'), 1000)
  call.open()
  await settle(150)
  c.seat.show([human(c.seat.lines[0]!, 'make it blue'), reply('Blue.')])
  await settle(100)
  check('the session keeps the line before its call answers pending: the tick, once, and nothing after it', answers(c).join(',') === 'accepted:1', JSON.stringify(answers(c)))
  c.host.dispose()
})
rows.push(async check => {
  const c = startCase('landed-in-retry', 'normal')
  const retry = gate()
  c.seat.receipts.push('pending', { state: 'refused', after: retry.after })
  c.host.hold(true)
  await until(() => kinds(c).includes('show'))
  c.say({ type: 'send', id: 1, text: 'make it blue' })
  await until(() => kinds(c).includes('pending'), 1000)
  c.say({ type: 'send', id: 1, text: 'make it blue' })
  await until(() => c.seat.lines.length === 2, 1000)
  c.seat.show([human(c.seat.lines[0]!, 'make it blue')])
  await until(() => kinds(c).includes('accepted'), 1000)
  retry.open()
  await settle(150)
  check('pending, then a retry under the same id, the line kept while the retry is out, then the retry refused: the tick, once, never Not sent', answers(c).join(',') === 'pending:1,accepted:1' && c.seat.lines[0] === c.seat.lines[1], JSON.stringify({ answers: answers(c), lines: c.seat.lines }))
  c.host.dispose()
})
rows.push(async check => {
  const c = startCase('landed-after-refusal', 'normal')
  c.seat.receipts.push('refused')
  c.host.hold(true)
  await until(() => kinds(c).includes('show'))
  c.say({ type: 'send', id: 1, text: 'make it blue' })
  await until(() => kinds(c).includes('refused'), 1000)
  c.seat.show([human(c.seat.lines[0]!, 'make it blue')])
  await until(() => kinds(c).includes('accepted'), 1000)
  c.seat.show([human(c.seat.lines[0]!, 'make it blue'), reply('Blue.')])
  await settle(100)
  check('a line shown Not sent that the session keeps afterwards turns to the tick, once', answers(c).join(',') === 'refused:1,accepted:1', JSON.stringify(answers(c)))
  c.host.dispose()
})
rows.push(async check => {
  const seat = seatOf('kept')
  let reconciled = 0
  const sends: InstanceType<typeof SendsPart> = new SendsPart({
    sessionId: () => 'session-kept',
    rows: () => seat.session.sessionRows(),
    paint: () => undefined,
    factsBusy: () => false,
    settledDeliverySince: () => false,
    folding: () => false,
    wakeLive: () => undefined,
    arrivalSeqFor: () => 0,
    noticeSeqAt: () => 0,
    retireTextRowsWithRunner: () => undefined,
    noteSendDemoted: () => undefined,
    noteSendTaken: () => undefined,
    noteLanded: id => {
      reconciled++
      delivery.noteLanded(id)
    },
    lostWithRunnerLine: lines => lines.join(' · '),
  })
  const delivery: InstanceType<typeof DeliveryPart> = new DeliveryPart({
    sessionId: () => 'session-kept',
    factsBusy: () => false,
    folding: () => false,
    paint: () => undefined,
    wakeLive: () => undefined,
    openQuestion: async () => null,
    admissionPending: () => Promise.resolve('the runner has gone'),
    sendDelivered: () => undefined,
    assertSeat: () => undefined,
    rpc: async () => ({ ok: false, error: 'no daemon in this proof' }),
    chainRpc: async () => ({ ok: false, error: 'no daemon in this proof' }),
    imageBlocks: () => [],
    lostLine: words => words,
    recallTakenLine: 'taken',
    recallUnknownLine: 'unknown',
    echo: (id, row) => sends.echo(id, row),
    rekeyEcho: (from, to) => sends.rekeyEcho(from, to),
    enlist: send => sends.enlist(send),
    drop: id => sends.drop(id),
    withdrawn: id => sends.withdrawn(id),
    dress: (id, state) => sends.dressSend(id, state),
    unconfirmedDraft: key => sends.unconfirmedDraft(key),
    sendOf: id => sends.sendOf(id),
    markWithdrawing: (id, on) => sends.markWithdrawing(id, on),
    retireUnknown: id => sends.retireSendUnknownToRunner(id),
    sessionCarries: id => sends.carries(id),
  })
  const session = seat.session as unknown as Record<string, unknown>
  session.sendWords = async (text: string, opts: { clientMessageId: string }) => {
    seat.lines.push(opts.clientMessageId)
    if (seat.lines.length > 1) return delivery.sendWords(text, opts)
    sends.enlist({ clientMessageId: opts.clientMessageId, text, sentAtMs: Date.now(), state: 'unconfirmed', mode: 'prompt', source: { text, mode: 'prompt', pastedContents: {} } })
    return { state: 'pending', detail: 'unconfirmed' }
  }
  session.tookSentLine = (id: string) => delivery.tookSentLine(id)
  const c = startCase('kept', 'normal', seat)
  c.host.hold(true)
  await until(() => kinds(c).includes('show'))
  c.say({ type: 'send', id: 1, text: 'make it blue' })
  await until(() => kinds(c).includes('pending'), 1000)
  c.say({ type: 'send', id: 1, text: 'make it blue' })
  await until(() => kinds(c).includes('refused'), 1000)
  const id = c.seat.lines[0]!
  const before = delivery.tookFromHere(id)
  c.seat.show([human(id, 'make it blue')])
  sends.reconcileSends()
  await until(() => kinds(c).includes('accepted'), 1000)
  c.seat.show([human(id, 'make it blue'), reply('Blue.')])
  sends.reconcileSends()
  await settle(100)
  check('by the connector\'s own parts: a line pending, retried under its id and refused, then first seen in the session\'s kept rows: the receipt turns to the tick, once, and the window counts the line as its own', answers(c).join(',') === 'pending:1,refused:1,accepted:1' && c.seat.lines[1] === id && !before && delivery.tookFromHere(id) && reconciled === 0, JSON.stringify({ answers: answers(c), lines: c.seat.lines, before, after: delivery.tookFromHere(id), reconciled }))
  c.host.dispose()
})
rows.push(async check => {
  const c = startCase('retry', 'normal')
  c.seat.receipts.push('pending', 'accepted', 'pending', 'refused')
  c.host.hold(true)
  await until(() => kinds(c).includes('show'))
  c.say({ type: 'send', id: 1, text: 'make it blue' })
  await until(() => kinds(c).includes('pending'), 1000)
  c.say({ type: 'send', id: 1, text: 'make it blue' })
  await until(() => kinds(c).includes('accepted'), 1000)
  c.say({ type: 'send', id: 1, text: 'make it blue' }, { type: 'send', id: 2, text: 'make it blue' })
  await until(() => kinds(c).filter(k => k === 'pending').length === 2, 1000)
  c.say({ type: 'send', id: 2, text: 'make it blue' })
  await until(() => kinds(c).includes('refused'), 1000)
  check('he sends a pending line again: it goes with its first id and is answered once taken; sent again after that it is neither delivered nor ticked twice', new Set(c.seat.lines.slice(0, 2)).size === 1 && answers(c).slice(0, 2).join(',') === 'pending:1,accepted:1' && answers(c).filter(a => a === 'accepted:1').length === 1, JSON.stringify({ answers: answers(c), lines: c.seat.lines }))
  check('the same words sent as a new line are a second line with an id of its own, and a retry of it the session refuses is answered refused', c.seat.lines.length === 4 && c.seat.lines[2] !== c.seat.lines[0] && c.seat.lines[3] === c.seat.lines[2] && answers(c).slice(2).join(',') === 'pending:2,refused:2', JSON.stringify({ answers: answers(c), lines: c.seat.lines }))
  c.host.dispose()
})
rows.push(async check => {
  const c = startCase('recovered', 'normal')
  c.seat.receipts.push('refused', 'accepted')
  c.host.hold(true)
  await until(() => kinds(c).includes('show'))
  c.say({ type: 'send', id: 1, text: 'make it blue' })
  await until(() => kinds(c).includes('refused'), 1000)
  c.say({ type: 'send', id: 1, text: 'make it blue' })
  await until(() => kinds(c).includes('accepted'), 1000)
  check('a line refused and sent again untouched goes under its first id, so the session can never hold it twice', answers(c).join(',') === 'refused:1,accepted:1' && c.seat.lines.length === 2 && c.seat.lines[0] === c.seat.lines[1], JSON.stringify({ answers: answers(c), lines: c.seat.lines }))
  c.host.dispose()
})
rows.push(async check => {
  const c = startCase('receipts', 'normal')
  c.seat.receipts.push('pending', 'pending', 'pending')
  c.host.hold(true)
  await until(() => kinds(c).includes('show'))
  c.say({ type: 'send', id: 1, text: 'one' }, { type: 'send', id: 2, text: 'two' })
  await until(() => answers(c).length === 2, 1000)
  c.say({ type: 'send', id: 3, text: 'three' })
  await until(() => answers(c).length === 3, 1000)
  c.seat.show([human(c.seat.lines[0]!, 'one'), human(c.seat.lines[1]!, 'two')])
  await until(() => answers(c).includes('accepted:2'), 1000)
  c.say({ type: 'send', id: 1, text: 'one' })
  await until(() => answers(c).includes('refused:1'), 1000)
  check(`the host knows the ids of the bar's last ${COMPANION_RECEIPTS} lines: the third line's id takes the first's place, so the first's landing is not told and its retry is refused, while the second's is ticked`, answers(c).join(',') === 'pending:1,pending:2,pending:3,accepted:2,refused:1' && c.seat.lines.length === 3, JSON.stringify({ answers: answers(c), lines: c.seat.lines }))
  c.host.dispose()
})
rows.push(async check => {
  const c = startCase('stubborn', 'stubborn')
  c.host.hold(true)
  await until(() => kinds(c).includes('show'))
  const pid = c.frames().find(f => f.started !== undefined)?.started
  const from = performance.now()
  await c.host.dispose()
  const took = performance.now() - from
  const stayed = kinds(c).includes('ended') && c.frames().some(f => f.eof === pid)
  const term = c.frames().some(f => f.term === pid)
  check(`a bar that ignores its end, and TERM where a process can catch it, is killed: dispose settles within ${COMPANION_END_MS} ms and a reading, and no process is left`, took < COMPANION_END_MS + 250 && !alive(pid) && stayed && (term || process.platform === 'win32'), `settled after ${Math.round(took)} ms · alive ${alive(pid)} · stayed after its end ${stayed} · term ${term}`)
})
rows.push(async check => {
  const c = startCase('already-closing', 'stubborn')
  c.host.hold(true)
  const shown = await until(() => kinds(c).includes('show'))
  const pid = c.frames().find(f => f.started !== undefined)?.started
  c.host.hold(false)
  c.host.restart()
  const closing = await until(() => kinds(c).includes('close'))
  const first = c.host.dispose()
  await c.host.dispose()
  const stillUp = alive(pid)
  await first
  check('off while a bar is already closing waits for that same child to leave, even on a second disposal', shown && closing && pid !== undefined && !stillUp && !alive(pid) && c.spawned() === 1, `alive at second disposal: ${stillUp} · ${kinds(c).join(',')}`)
})
rows.push(async check => {
  const c = startCase('invalidated', 'normal')
  c.host.hold(true)
  await until(() => kinds(c).includes('show'))
  c.say({ type: 'invalidated' })
  const pid = c.frames().find(f => f.started !== undefined)?.started
  await until(() => !alive(pid), 2000)
  const after = kinds(c).slice(kinds(c).lastIndexOf('show') + 1)
  c.host.setLines([{ mine: false, text: 'after the display changed' }])
  await settle(100)
  check('a shown bar that says its display changed is ended with nothing more sent to it and no line in the terminal', after.filter(k => k !== 'lines' && k !== 'held').length === 0 && !kinds(c).slice(kinds(c).lastIndexOf('show') + 1).includes('close') && !JSON.stringify(c.frames()).includes('after the display changed') && c.said.length === 0, JSON.stringify({ frames: kinds(c), said: c.said }))
  c.host.hold(false)
  c.host.hold(true)
  await until(() => c.spawned() === 2 && kinds(c).filter(k => k === 'show').length === 2)
  check('and the next time the screen is held a new bar starts and is checked afresh', c.spawned() === 2 && kinds(c).filter(k => k === 'protect').length === 2 && kinds(c).filter(k => k === 'show').length === 2, JSON.stringify(kinds(c)))
  c.host.dispose()
})
rows.push(async check => {
  const c = startCase('unplugged', 'normal')
  c.host.hold(true)
  await until(() => kinds(c).includes('show'))
  c.unplug()
  c.host.workAt({ x: 60, y: 60 })
  await until(() => kinds(c).includes('close'), 1000)
  c.host.setLines([{ mine: false, text: 'after the display went' }])
  await settle(100)
  check('an act after the display the bar was checked on has gone ends that bar: no further word reaches it and no new bar starts', kinds(c).includes('close') && !JSON.stringify(c.frames()).includes('after the display went') && c.spawned() === 1 && c.said.length === 0, JSON.stringify({ frames: kinds(c), spawned: c.spawned() }))
  c.host.dispose()
})
rows.push(async check => {
  const c = startCase('missing', 'normal', seatOf('missing'), join(scratch, 'no-such-bar'))
  c.host.hold(true)
  const disposed = await Promise.race([c.host.dispose().then(() => 'settled'), settle(1000).then(() => 'pending')])
  check('a bar whose program cannot start, disposed in the same turn, is settled at once: its dispose does not wait for an exit that never comes', disposed === 'settled', disposed)
})
const results = await Promise.all(rows.map(async row => {
  const said: Array<[string, boolean, string]> = []
  await row((label, ok, detail = '') => said.push([label, ok, detail]))
  return said
}))
await Promise.all([graceEnds, startupEnds])
for (const [label, ok, detail] of results.flat()) check(label, ok, detail)

function markedDriver(first: number, second: number, blue = first): DesktopDriver {
  const display = DISPLAYS[0]!
  const data = new Uint8Array(display.width * display.height * 4).fill(40)
  for (let y = 40; y < 40 + COMPANION_MARK.rows * COMPANION_MARK.cell; y++) {
    for (let x = 40; x < 40 + COMPANION_MARK.columns * COMPANION_MARK.cell; x++) {
      const odd = (Math.floor((x - 40) / COMPANION_MARK.cell) + Math.floor((y - 40) / COMPANION_MARK.cell)) % 2 === 1
      data.set(odd ? [90, 100 + second, 120, 255] : [90 + first, 100, 120 + blue, 255], (y * display.width + x) * 4)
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
  const sample = async (red: number, green: number, blue = red) => {
    const result = await sampleMark(markedDriver(red, green, blue), at, signal)
    if (result === null) throw new Error('no sample')
    return result
  }
  const background = await sample(0, 0)
  const busy = { ...background, pixels: background.pixels.map((_, i) => i * 179 % 256) }
  const mark = await sample(84, 36, 78)
  check('a one-level signal after colour conversion cannot open the bar', readMark(background, await sample(1, 4, 4)) === 'unclear')
  check('an ambiguous residual pattern never counts as hidden', readMark(background, await sample(2, 2)) === 'unclear')
  check('a colour-converted opaque signal is seen against a busy background and only the original pixels count as gone', readMark(busy, mark) === 'seen' && readMark(busy, busy) === 'gone' && readMark(busy, background) === 'unclear')
  const min = COMPANION_MARK.minimum
  check('a mark above the minimum in all channels is seen', readMark(background, await sample(min + 1, min + 1)) === 'seen')
  check('one channel below the minimum is not evidence of either sharing state', readMark(background, await sample(83, min - 1)) === 'unclear')
  check('a changed scale, shifted origin, different display or lost cell cannot count as gone', [{ geometry: 'rescaled' }, { at: { x: 41, y: 40 } }, { display: 'right' }, { pixels: busy.pixels.slice(3) }].every(change => readMark(busy, { ...busy, ...change }) === 'unclear'))
  check('one missing pair or one pair that is still visible cannot pass either side', [0, 6, 12, 18].every(i => {
    const pixels = [...mark.pixels]
    pixels.splice(i, 6, ...background.pixels.slice(i, i + 6))
    const residual = [...background.pixels]
    residual.splice(i, 6, ...mark.pixels.slice(i, i + 6))
    return readMark(background, { ...mark, pixels }) === 'unclear' && readMark(background, { ...mark, pixels: residual }) === 'unclear'
  }))
}

console.log('\nwhere the bar is offered, and what its command says there')
{
  const { computerCompanionId } = await import('../../src/integrations/desktop/companionData.ts')
  const { call } = await import('../../src/commands/computerpilot/computerpilot.ts')
  const { default: command } = await import('../../src/commands/computerpilot/index.ts')
  const real = process.platform
  const on = <T>(platform: NodeJS.Platform, read: () => T): T => {
    Object.defineProperty(process, 'platform', { value: platform, configurable: true })
    try {
      return read()
    } finally {
      Object.defineProperty(process, 'platform', { value: real, configurable: true })
    }
  }
  const said = async (platform: NodeJS.Platform, words: string): Promise<string> => {
    const answer = await on(platform, () => call(words, {} as Parameters<typeof call>[1]))
    return answer.type === 'text' ? answer.value : JSON.stringify(answer)
  }
  const offered = { darwin: on('darwin', computerCompanionId), win32: on('win32', computerCompanionId), linux: on('linux', computerCompanionId) }
  check('the bar is offered on macOS and on Windows, as the same bundled extension, and nowhere else', offered.darwin === companionId && offered.win32 === companionId && offered.linux === null, JSON.stringify(offered))
  const mac = await said('darwin', 'shortcut')
  check('on macOS /computerpilot shortcut says the bar opens with Option twice until he chooses', mac === 'The bar opens when you press Option twice. Choose with /computerpilot shortcut option, ctrl or none.', mac)
  const windows = [await said('win32', 'shortcut'), await said('win32', 'shortcut none'), await said('win32', 'shortcut option'), await said('win32', 'shortcut')]
  check('on Windows it says the bar opens with Left Ctrl twice until he chooses; he can choose a click only, and Option is refused as a Mac key without changing that choice', JSON.stringify(windows) === JSON.stringify([
    'The bar opens when you press Left Ctrl twice. Choose with /computerpilot shortcut option, ctrl or none.',
    'The bar now opens by a click only.',
    'Option is a Mac key: choose ctrl or none.',
    'The bar opens by a click only. Choose with /computerpilot shortcut option, ctrl or none.',
  ]), JSON.stringify(windows))
  const elsewhere = { enabled: on('linux', command.isEnabled), words: on('linux', command.offWords) }
  check('elsewhere the command is not offered, and typed anyway it says where the bar is', !elsewhere.enabled && elsewhere.words === 'Computer Pilot is offered on macOS and Windows only.', JSON.stringify(elsewhere))
}

console.log(`\nprove-companion-host-orders: ${checks} checks, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
