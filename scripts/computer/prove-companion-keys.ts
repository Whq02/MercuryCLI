#!/usr/bin/env bun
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
const driver = { keyboardIdleMs: async () => Date.now() - lastKeyAt } as unknown as DesktopDriver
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

console.log('the Computer tool waits for every reading no report of the bar claims, judged by the one wait both checks before an act use')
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
  lastKeyAt = key + COMPANION_KEY_MATCH_MS
  const at = await free()
  lastKeyAt = key + COMPANION_KEY_MATCH_MS + 1
  const past = await held()
  check(`the contract's match is ${COMPANION_KEY_MATCH_MS} ms: a key that far from a reported one is the bar's, one 1 ms further holds the act`, at.free && past, `at ${JSON.stringify(at)} · past held ${past}`)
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
  const pending = new Set<ReturnType<typeof setTimeout>>()
  const typing = setInterval(() => {
    const key = Date.now()
    lastKeyAt = key
    const report = setTimeout(() => {
      pending.delete(report)
      noteBarKeys([key])
    }, lag)
    pending.add(report)
  }, 40)
  await pause(200)
  const answer = await wait().done
  clearInterval(typing)
  for (const report of pending) clearTimeout(report)
  check(`while he types steadily in the bar and each report comes ${lag} ms late, the act waits no longer than a report's delay and a reading`, answer.free && answer.after < lag + 250, JSON.stringify(answer))
}

console.log(`\nprove-companion-keys: ${checks} checks, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
