#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fakeDesktopDriverFromEnvironment } from '../../src/integrations/desktop/fakeDesktopDriver.ts'
import type { DesktopDriver } from '../../src/integrations/desktop/driver.ts'
import { BAR_REPORT_MS, barTookKeyAt, noteBarKeys } from '../../src/integrations/desktop/companionPresence.ts'
import { COMPANION_KEY_MATCH_MS } from '../../src/integrations/desktop/companionWire.ts'
import { waitForOperatorPause } from '../../src/tools/computer/operatorPause.ts'

let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}

let lastKeyAt = 0
const driver = { keyboardIdleMs: async () => ({ idleMs: Date.now() - lastKeyAt, keyAt: lastKeyAt }) } as unknown as DesktopDriver
const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const wait = (): { done: Promise<{ free: boolean; after: number }>; stop(): void } => {
  const abort = new AbortController()
  const from = performance.now()
  return { done: waitForOperatorPause(driver, abort.signal).then(free => ({ free, after: performance.now() - from })), stop: () => abort.abort() }
}
const held = async (ms = 150): Promise<boolean> => {
  const act = wait()
  const holding = await Promise.race([act.done.then(() => false), pause(ms).then(() => true)])
  act.stop()
  await act.done
  return holding
}
const free = async (): Promise<{ free: boolean; after: number }> => {
  const act = wait()
  const answer = await Promise.race([act.done, pause(150).then(() => ({ free: false, after: 150 }))])
  act.stop()
  return answer
}
const keyAt = async (): Promise<number> => {
  await pause(40)
  return Date.now() - 50
}

console.log('the compatibility clock for drivers that report unfiltered keyboard activity')
{
  const key = await keyAt()
  lastKeyAt = key
  noteBarKeys([key + 10])
  check('a key 10 ms before the bar took its first key holds the act', await held())
}
{
  const key = await keyAt()
  lastKeyAt = key
  noteBarKeys([key])
  const answer = await free()
  check('a key the bar says it took at that instant lets the act go at the first reading', answer.free && answer.after < 50, JSON.stringify(answer))
}
{
  const key = await keyAt()
  lastKeyAt = key
  const act = wait()
  const before = await Promise.race([act.done.then(() => 'done'), pause(150).then(() => 'holding')])
  noteBarKeys([key])
  const reported = performance.now()
  const answer = await act.done
  const after = performance.now() - reported
  check('a key of the bar whose report has not come yet holds the act, and the reading after its report lets it go', before === 'holding' && answer.free && after < 150, `${before} · free ${answer.free} ${Math.round(after)} ms after the report`)
}
{
  const key = await keyAt()
  noteBarKeys([key])
  lastKeyAt = key + 10
  check('a key 10 ms after the bar took its last one, before word of its closing could arrive, holds the act', await held())
}
{
  const key = await keyAt()
  noteBarKeys([key])
  lastKeyAt = key + 30
  check('a key after the bar\'s process has gone, with no report since, holds the act at once', await held())
}
{
  const key = await keyAt()
  noteBarKeys([key])
  const now = Date.now()
  const at = barTookKeyAt(key + COMPANION_KEY_MATCH_MS, now)
  const past = barTookKeyAt(key + COMPANION_KEY_MATCH_MS + 1, now)
  check(`the contract's match is ${COMPANION_KEY_MATCH_MS} ms: a key that far from a reported one is the bar's, one 1 ms further is not`, at && !past, `matched at ${at} · matched past ${past}`)
}
{
  const at = Date.now() - 60_000
  noteBarKeys([at], at)
  const kept = barTookKeyAt(at, at + 5000)
  const gone = !barTookKeyAt(at, at + 5001)
  check('a time the bar reported is the bar\'s for five seconds and no longer, though nothing new has come since', kept && gone, `at 5000 ms ${kept} · at 5001 ms ${!gone}`)
}
{
  const at = Date.now() - 30_000
  const late = at + 40
  noteBarKeys([at], at + BAR_REPORT_MS)
  noteBarKeys([late], late + BAR_REPORT_MS + 1)
  const reading = late + BAR_REPORT_MS + 50
  const onTime = barTookKeyAt(at, reading)
  const tooLate = barTookKeyAt(late, reading)
  check(`a report at ${BAR_REPORT_MS} ms counts but one a millisecond later cannot claim a reading between polls`, onTime && !tooLate, `on time ${onTime} · late ${tooLate}`)
}
{
  const his = Date.now()
  lastKeyAt = his
  const act = wait()
  await pause(150)
  const bar = Date.now()
  noteBarKeys([bar])
  lastKeyAt = bar
  const later = await Promise.race([act.done.then(() => 'done'), pause(250).then(() => 'holding')])
  const answer = await act.done
  const sinceHis = Date.now() - his
  check('a reading no report claims stays his though a later key is the bar\'s: the act holds, then goes when he has paused, not refused', later === 'holding' && answer.free && sinceHis >= 1400 && sinceHis < 1700, `${later} · free ${answer.free} ${sinceHis} ms after his key`)
}
{
  const lag = 30
  const every = 40
  const reports = 5
  const from = Date.now() - (reports - 1) * every - lag
  for (let i = 0; i < reports; i++) {
    lastKeyAt = from + i * every
    noteBarKeys([lastKeyAt], lastKeyAt + lag)
  }
  const answer = await wait().done
  check(`a reading at the fifth report, with keys every ${every} ms and reports ${lag} ms late, lets the act go within a report and a reading`, answer.free && answer.after < lag + 250, JSON.stringify(answer))
}
{
  const state = join(proofHome, 'bar.jsonl')
  const scene = join(proofHome, 'scene.json')
  writeFileSync(scene, JSON.stringify({ keyLagMs: 0, companion: { script: 'unused', state } }))
  process.env.MERCURY_DESKTOP_FAKE_SCENE = scene
  const wall = Date.now
  let key = wall()
  for (const [offset, newer] of [[0, false], [COMPANION_KEY_MATCH_MS + 1, false], [0, true]] as const) {
    const fake = fakeDesktopDriverFromEnvironment()
    if (fake.state !== 'ok') throw new Error(fake.note)
    key += 60_000
    writeFileSync(state, `${JSON.stringify({ keyAt: key })}\n`)
    const abort = new AbortController()
    const read = fake.driver.keyboardIdleMs.bind(fake.driver)
    let reads = 0
    let now = key - 11
    fake.driver.keyboardIdleMs = async () => {
      if (++reads === 2) {
        now = key + 100
        noteBarKeys([key - offset], now)
        if (newer) fake.driver.keyboard.pressOperatorKey()
      }
      if (reads === 3) abort.abort()
      return read()
    }
    Date.now = () => now
    try {
      const released = await waitForOperatorPause(fake.driver, abort.signal)
      const exact = offset === 0 && !newer
      check(`the simulated key read 11 ms ahead of the clock ${exact ? 'clears at its report' : newer ? 'cannot claim a newer operator key' : 'stays held for a report outside the match'}`, released === exact && reads === (exact ? 2 : 3), `released ${released} after ${reads} readings`)
    } finally {
      Date.now = wall
    }
  }
}

console.log('delivered keys, not the arrival of reports, decide a native act')
for (const [description, age] of [['first key 1 ms after the shortcut', 1], ['held key', 35], ['release after closing', 2], ['burst with no report', 270], ['repeated key', 16]] as const) {
  const at = Date.now() - age
  let reads = 0
  const abort = new AbortController()
  const source = {
    keyboardIdleMs: async () => {
      if (++reads > 1) abort.abort()
      return { idleMs: age, keyAt: at, operatorIdleMs: 60_000 }
    },
  } as unknown as DesktopDriver
  const free = await waitForOperatorPause(source, abort.signal)
  noteBarKeys([at], at + 300)
  check(`${description}: an act goes on its first reading, before a report 300 ms late`, free && reads === 1, `${reads} reads`)
}
for (const delta of [-1, 0, 1]) {
  const at = Date.now() - 50
  noteBarKeys([at + delta])
  const source = { keyboardIdleMs: async () => ({ idleMs: 50, keyAt: at, operatorIdleMs: 50 }) } as unknown as DesktopDriver
  const abort = new AbortController()
  const pending = waitForOperatorPause(source, abort.signal)
  const held = await Promise.race([pending.then(() => false), pause(120).then(() => true)])
  abort.abort()
  await pending
  check(`an outside key ${delta} ms from a reported bar key still holds the act`, held)
}

console.log(`\nprove-companion-keys: ${checks} checks, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
