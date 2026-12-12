#!/usr/bin/env bun
import type { DesktopDriver } from '../../src/integrations/desktop/driver.ts'
import { BAR_REPORT_MS, noteBarKeys } from '../../src/integrations/desktop/companionPresence.ts'
import { waitForOperatorPause } from '../../src/tools/computer/operatorPause.ts'

let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}`)
}

let lastKeyAt = 0
const driver = { keyboardIdleMs: async () => Date.now() - lastKeyAt } as unknown as DesktopDriver
const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

interface Burst {
  every: number
  lag: number
  ms: number
  his?: number
}

interface Typed {
  free: boolean
  waited: number
  afterLastKey: number
  afterHis: number
  newestUnreported: boolean
}

async function typed({ every, lag, ms, his }: Burst): Promise<Typed> {
  let newest = 0
  let reported = 0
  let hisAt = Number.NaN
  const reports = new Set<ReturnType<typeof setTimeout>>()
  const key = (bar: boolean): void => {
    const at = Date.now()
    lastKeyAt = at
    newest = at
    if (!bar) return
    const report = setTimeout(() => {
      reports.delete(report)
      noteBarKeys([at])
      reported = Math.max(reported, at)
    }, lag)
    reports.add(report)
  }
  const started = performance.now()
  key(true)
  const typing = setInterval(() => key(true), every)
  await pause(100)
  const from = performance.now()
  let answeredAt = Number.NaN
  let newestUnreported = false
  const waiting = waitForOperatorPause(driver, new AbortController().signal).then(free => {
    answeredAt = Date.now()
    newestUnreported = newest > reported
    return free
  })
  if (his !== undefined) {
    await pause(his)
    clearInterval(typing)
    await pause(Math.max(0, newest + 20 - Date.now()))
    key(false)
    hisAt = lastKeyAt
    await pause(150)
    key(true)
    const again = setInterval(() => key(true), every)
    await Promise.race([waiting, pause(ms - (performance.now() - started))])
    clearInterval(again)
  } else {
    await pause(ms - (performance.now() - started))
    clearInterval(typing)
  }
  const lastKey = newest
  const free = await waiting
  for (const report of reports) clearTimeout(report)
  return { free, waited: Math.round(performance.now() - from), afterLastKey: answeredAt - lastKey, afterHis: answeredAt - hisAt, newestUnreported }
}

const words = (t: Typed): string => `free ${t.free} · waited ${t.waited} ms · answered ${t.afterLastKey} ms after his last key${Number.isNaN(t.afterHis) ? '' : ` · ${t.afterHis} ms after the key no report claimed`}`

console.log(`a person typing into the bar never gets the act refused; a reading no report claims within ${BAR_REPORT_MS} ms is his`)
for (const [every, lag] of [[40, 85], [120, 170]] as const) {
  for (const ms of [1000, 4000]) {
    const t = await typed({ every, lag, ms })
    check(`a key every ${every} ms for ${ms / 1000} s, each report ${lag} ms late: the act waits through all of it and goes when the last report is in, never ahead of an unreported key`, t.free && !t.newestUnreported && t.afterLastKey >= lag && t.afterLastKey < lag + 150, words(t))
  }
}
{
  const t = await typed({ every: 120, lag: 85, ms: 4000 })
  check('a key every 120 ms for 4 s, each report 85 ms late, faster than his keys: the act goes at a reading whose key is reported, never ahead of an unreported key', t.free && !t.newestUnreported, words(t))
}
for (const [every, lag] of [[40, 85], [120, 170]] as const) {
  const t = await typed({ every, lag, ms: 5500, his: 600 })
  check(`a key every ${every} ms with reports ${lag} ms late, and one key read that no report claims: held, then refused by the ordinary rule three seconds after that key`, !t.free && t.afterHis >= 3000 && t.afterHis < 3300, words(t))
}
{
  const typing = setInterval(() => {
    lastKeyAt = Date.now()
  }, 40)
  const from = performance.now()
  const free = await waitForOperatorPause(driver, new AbortController().signal)
  const waited = Math.round(performance.now() - from)
  clearInterval(typing)
  check('his typing outside the bar, a key every 40 ms, refuses the act after three seconds of it, as before', !free && waited >= 3000 && waited < 3300, `free ${free} after ${waited} ms`)
}

console.log(`\nprove-slow-companion-typing: ${checks} checks, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
