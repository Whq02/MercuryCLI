#!/usr/bin/env bun
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CompanionHost, type CompanionHostNeeds, type CompanionRefusal } from '../../src/integrations/desktop/companionHost.ts'
import { COMPANION_MARK } from '../../src/integrations/desktop/companionWire.ts'
import type { DesktopDriver } from '../../src/integrations/desktop/driver.ts'
import { encodePng } from '../../src/platform/images/imageProcessorJs.ts'

let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail.slice(0, 600)}` : ''}`)
}

const scratch = mkdtempSync(join(tmpdir(), 'companion-host-'))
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

interface Case {
  log: string
  said: CompanionRefusal[]
  sent: string[]
  host: CompanionHost
  frames: () => Array<{ in?: string; started?: number; frame?: Record<string, unknown> }>
}

function startCase(name: string, plan: string, answer: boolean = true): Case {
  const state = join(scratch, `${name}.json`)
  const log = join(scratch, `${name}.jsonl`)
  const said: CompanionRefusal[] = []
  const sent: string[] = []
  const driver = {
    displays: async () => ({ ok: true as const, value: { displays: DISPLAYS, fingerprint: 'two' } }),
    capture: async (index: number) => {
      const display = DISPLAYS[index]!
      return { ok: true as const, value: { png: picture(state, display), width: display.width, height: display.height, scale: 1, display: index, displayId: display.id, originX: display.originX, originY: display.originY, capturedAt: Date.now() } }
    },
  } as unknown as DesktopDriver
  const needs: CompanionHostNeeds = {
    launch: { command: process.execPath, args: [standIn, state, log, plan] },
    driver,
    rest: () => ({ edge: 'bottom', fraction: 0.5 }),
    shortcut: () => null,
    keepRest: () => {},
    sendLine: async text => {
      sent.push(text)
      return answer
    },
    stop: () => true,
    refused: why => said.push(why),
    presence: () => {},
  }
  const frames = (): Array<{ in?: string; started?: number; frame?: Record<string, unknown> }> => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [])
  return { log, said, sent, host: new CompanionHost(needs), frames }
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
  await settle(600)
  check('a restart asked during the grace starts no new bar for a screen nobody holds', c.frames().filter(f => f.started !== undefined).length === 1 && kinds(c).includes('close'), JSON.stringify(c.frames().map(f => f.in ?? `started ${f.started}`)))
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
  c.host.hold(true)
  await settle(300)
  check('and it is not started again in that session', c.frames().filter(f => f.started !== undefined).length === 1, JSON.stringify(c.frames()))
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
  c.host.workAt({ x: 60, y: 60 })
  await settle(300)
  check('an act on the display the fresh bar was checked on keeps it', c.frames().filter(f => f.started !== undefined).length === 2, JSON.stringify(c.frames().map(f => f.in ?? `started ${f.started}`)))
  c.host.dispose()
}

console.log(`\nprove-companion-host-orders: ${checks} checks, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
