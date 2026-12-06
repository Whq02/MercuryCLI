#!/usr/bin/env bun
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.MERCURY_CONFIG_DIR = realpathSync(mkdtempSync(join(tmpdir(), 'checkpoint-rows-home-')))
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
process.env.NODE_ENV = 'test'

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok ? ' — ' + (detail ? detail + '; ' : '') + 'fix the tool in src/tools/checkpoint/CheckpointTool.tsx or src/tools/rewind/RewindTool.tsx (the shared contract is in src/tools/checkpoint/contextOnlyTool.tsx)' : ''}`)
  if (!ok) failures++
}
const section = (t: string): void => console.log('\n' + '─'.repeat(76) + '\n' + t)
const j = (v: unknown): string => JSON.stringify(v)

const { CheckpointTool } = await import('../../src/tools/checkpoint/CheckpointTool.js')
const { RewindTool } = await import('../../src/tools/rewind/RewindTool.js')

section('§1 THE SHARED CONTRACT — deferred, bounded, read-only, never concurrent, JSON to the model')
for (const tool of [CheckpointTool, RewindTool]) {
  check(`${tool.name} is deferred and bounded at 10000 characters`, tool.shouldDefer === true && tool.maxResultSizeChars === 10_000)
  check(`${tool.name} is read-only and never concurrent`, tool.isReadOnly({} as never) === true && tool.isConcurrencySafe({} as never) === false)
  const block = tool.mapToolResultToToolResultBlockParam!({ message: 'm', goal: 'g' } as never, 'toolu_x') as { type: string; tool_use_id: string; content: string }
  check(`${tool.name} hands the model the output as JSON`, block.type === 'tool_result' && block.tool_use_id === 'toolu_x' && JSON.parse(block.content).goal === 'g', j(block))
}

section('§2 THE REWIND HEADER')
const long = 'x'.repeat(81)
check('the rewind header cuts a report over 80 characters to 77 and an ellipsis', RewindTool.renderToolUseMessage!({ report: long } as never, {} as never) === `${'x'.repeat(77)}…` && RewindTool.renderToolUseMessage!({ report: 'x'.repeat(80) } as never, {} as never) === 'x'.repeat(80) && RewindTool.renderToolUseMessage!({} as never, {} as never) === '')

section('§3 THE CHECKPOINT RESULT — the count, the goal, an ISO stamp')
{
  const before = Date.now()
  const result = await CheckpointTool.call({ goal: 'first' } as never, { messages: [{ type: 'user' }, { type: 'assistant' }] } as never)
  const data = (result as { data: { message: string; goal: string; messageCount: number; takenAt: string } }).data
  check('the message counts the messages', data.message.includes('(2 messages)'), data.message)
  check('the goal and count ride along with an ISO stamp of now', data.goal === 'first' && data.messageCount === 2 && Date.parse(data.takenAt) >= before - 1000 && data.takenAt.endsWith('Z'), j(data))
  const none = await CheckpointTool.call({ goal: 'bare' } as never, {} as never)
  check('a context without messages counts zero', (none as { data: { messageCount: number } }).data.messageCount === 0)
}

console.log(failures === 0 ? '\nPASS checkpoint pair rows' : `\nFAIL ${failures} check(s)`)
process.exit(failures === 0 ? 0 : 1)
