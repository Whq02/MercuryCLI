#!/usr/bin/env bun
import type { DesktopDriver } from '../../src/integrations/desktop/driver.ts'
import { noteBarKeys } from '../../src/integrations/desktop/companionPresence.ts'
import { COMPANION_KEY_MATCH_MS } from '../../src/integrations/desktop/companionWire.ts'
import { operatorIsTyping, waitForOperatorPause } from '../../src/tools/computer/operatorPause.ts'

let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}

let lastKeyAt = 0
const driver = { keyboardIdleMs: async () => Date.now() - lastKeyAt } as unknown as DesktopDriver
const base = Date.now() - 1000
let row = 0
const keyAt = (): number => base + 40 * row++

console.log('the Computer tool waits for every key but the ones the bar says it took, judged at each reading')
{
  const key = keyAt()
  lastKeyAt = key
  noteBarKeys([key + 10])
  check('a key 10 ms before the bar took its first key holds the tool', await operatorIsTyping(driver))
}
{
  const key = keyAt()
  lastKeyAt = key
  noteBarKeys([key])
  check('a key the bar says it took at that instant does not hold the tool', !(await operatorIsTyping(driver)))
}
{
  const key = keyAt()
  lastKeyAt = key
  const before = await operatorIsTyping(driver)
  noteBarKeys([key])
  const after = await operatorIsTyping(driver)
  check('a key of the bar whose report has not come yet holds the tool, and the reading after its report lets it act', before && !after, `before ${before} · after ${after}`)
}
{
  const key = keyAt()
  noteBarKeys([key])
  lastKeyAt = key + 10
  check('a key 10 ms after the bar took its last one, before word of its closing could arrive, holds the tool', await operatorIsTyping(driver))
}
{
  const key = keyAt()
  noteBarKeys([key])
  lastKeyAt = key + 30
  check('a key after the bar\'s process has gone, with no report since, holds the tool at once', await operatorIsTyping(driver))
}
{
  const key = keyAt()
  noteBarKeys([key])
  lastKeyAt = key + COMPANION_KEY_MATCH_MS
  const at = await operatorIsTyping(driver)
  lastKeyAt = key + COMPANION_KEY_MATCH_MS + 1
  const past = await operatorIsTyping(driver)
  check(`the contract's match is ${COMPANION_KEY_MATCH_MS} ms: a key that far from a reported one is the bar's, one 1 ms further holds the tool`, !at && past, `at ${at} · past ${past}`)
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
  await new Promise(resolve => setTimeout(resolve, 200))
  const from = performance.now()
  const free = await waitForOperatorPause(driver, new AbortController().signal)
  const waited = performance.now() - from
  clearInterval(typing)
  for (const report of pending) clearTimeout(report)
  check(`while he types steadily in the bar and each report comes ${lag} ms late, the tool waits no longer than a report's delay and a reading`, free && waited < lag + 250, `free ${free} after ${Math.round(waited)} ms`)
}

console.log(`\nprove-companion-keys: ${checks} checks, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
