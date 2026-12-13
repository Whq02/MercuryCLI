#!/usr/bin/env bun
import type { DesktopDriver } from '../../src/integrations/desktop/driver.ts'
import { noteBarKeys } from '../../src/integrations/desktop/companionPresence.ts'
import { waitForOperatorPause } from '../../src/tools/computer/operatorPause.ts'

let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}`)
}

const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
async function burst(every: number, lag: number, ms: number, outside: 'none' | 'once' | 'continuous'): Promise<void> {
  let last = Date.now()
  let delivered = outside === 'none' ? 0 : last
  let reads = 0
  let count = 0
  let reports = 0
  const driver = {
    keyboardIdleMs: async () => {
      reads++
      return { idleMs: Date.now() - last, keyAt: last, operatorIdleMs: Date.now() - delivered }
    },
  } as unknown as DesktopDriver
  const pending = new Set<ReturnType<typeof setTimeout>>()
  const stroke = (): void => {
    const at = Date.now()
    last = at
    if (outside === 'continuous') delivered = at
    count++
    const report = setTimeout(() => {
      pending.delete(report)
      reports++
      noteBarKeys([at])
    }, lag)
    pending.add(report)
  }
  const start = performance.now()
  stroke()
  const timer = setInterval(stroke, every)
  const waiting = waitForOperatorPause(driver, new AbortController().signal).then(free => ({ free, waited: performance.now() - start, reports, reads }))
  await pause(ms)
  clearInterval(timer)
  const result = await waiting
  for (const report of pending) clearTimeout(report)
  const detail = `${count} keys, ${result.reads} readings, ${result.reports} reports by decision, ${Math.round(result.waited)} ms`
  if (outside === 'none') {
    check(`a key every ${every} ms for ${ms} ms, reports ${lag} ms late: no hold even on the first key`, result.free && result.reads === 1 && result.reports === 0, detail)
  } else if (outside === 'once') {
    check('a key delivered outside, then bar repeats: only the outside key holds the act for 1400 ms', result.free && result.waited >= 1390 && result.waited < 1700, detail)
  } else {
    check('outside typing alongside bar reports still refuses the act after three seconds', !result.free && result.waited >= 2990 && result.waited < 3300, detail)
  }
}

for (const [every, lag] of [[40, 85], [120, 170], [33, 300], [40, 1300]] as const) {
  for (const ms of [1000, 4100]) await burst(every, lag, ms, 'none')
}
await burst(33, 300, 2100, 'once')
await burst(40, 300, 3300, 'continuous')
console.log(`\nprove-slow-companion-typing: ${checks} checks, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
