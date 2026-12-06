#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.MERCURY_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'notice-rows-operator-'))
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'

let failures = 0
let count = 0
const NOTICE_ROWS_FAILURE_HINT = ' | change isOperatorTurn and countOperatorTurns in src/engine/message-shapes/operatorTurns.ts, or operatorTextOf in src/engine/compaction-window/operatorMessages.ts, so a task-notification row is never read as an operator message'
function check(label: string, cond: boolean, detail = ''): void {
  count++
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail.slice(0, 400)}` : ''}${cond ? '' : NOTICE_ROWS_FAILURE_HINT}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}
const { createUserMessage, createAssistantMessage } = await import('../../src/engine/messages/messages.ts')
const { isOperatorTurn, countOperatorTurns } = await import('../../src/engine/message-shapes/operatorTurns.ts')
const { operatorTextOf } = await import('../../src/engine/compaction-window/operatorMessages.ts')
type AnyMsg = import('../../src/engine/message-shapes/message.ts').Message

const NOTICE = `<task-notification>\n<task-id>a1b2c3</task-id>\n<status>completed</status>\n<summary>Crewmate "builder" completed</summary>\n</task-notification>`
const HIS = 'carry on with the lane; fold the reviewed waves and ask me before any push'

section('§1 a notice row is never an operator turn, whichever way it was written (the field row M39-07)')
{
  const olderBuild = createUserMessage({ content: NOTICE }) as unknown as AnyMsg
  const currentBuild = createUserMessage({ content: `<system-reminder>\n${NOTICE}\n</system-reminder>`, origin: { kind: 'task-notification' } as never, isMeta: true }) as unknown as AnyMsg
  const originOnly = createUserMessage({ content: NOTICE, origin: { kind: 'task-notification' } as never }) as unknown as AnyMsg
  const his = createUserMessage({ content: HIS }) as unknown as AnyMsg
  check('an origin-less notice row (the shape an older build wrote into the transcript) is not an operator turn', !isOperatorTurn(olderBuild) && operatorTextOf(olderBuild) === null)
  check('a notice carrying its origin is not an operator turn even when it is not meta', !isOperatorTurn(originOnly) && operatorTextOf(originOnly) === null)
  check("the current build's wrapped notice is not an operator turn", !isOperatorTurn(currentBuild) && operatorTextOf(currentBuild) === null)
  check("the operator's own words are", isOperatorTurn(his) && operatorTextOf(his) === HIS)
  check('the turn counter counts his words only', countOperatorTurns([olderBuild, his, originOnly, currentBuild]) === 1)
}

console.log(`\n${count} checks, ${failures} failures`)
if (failures > 0) {
  console.log('NOTICE ROWS NEVER OPERATOR RED')
  process.exit(1)
}
console.log('NOTICE ROWS NEVER OPERATOR GREEN')
