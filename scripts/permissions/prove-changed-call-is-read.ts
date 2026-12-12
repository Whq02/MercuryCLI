#!/usr/bin/env bun
import { existsSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const FIX = 'an input the model did not write is a new call: readOfferedInput in src/engine/tool-dispatch/offeredInput.ts, called from readAnsweredInput in src/daemon/runner/runnerAsks.ts and resolveHookPermissionDecision in src/engine/tool-dispatch/toolHooks.ts'
const RULE = 'Bash(rm *)'
const folder = realpathSync(mkdtempSync(join(tmpdir(), 'changed-call-')))
const kept = join(folder, 'kept.txt')
writeFileSync(kept, 'kept\n')

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 400)} — ${FIX}`}`)
}

type Block = { type?: string; tool_use_id?: string; content?: unknown; is_error?: boolean }

function resultOf(requests: Array<{ body: unknown }>, id: string): Block | undefined {
  for (const request of requests) {
    for (const message of (request.body as { messages?: Array<{ content?: unknown }> } | null)?.messages ?? []) {
      if (!Array.isArray(message.content)) continue
      const found = (message.content as Block[]).find(block => block.type === 'tool_result' && block.tool_use_id === id)
      if (found) return found
    }
  }
  return undefined
}

const answers: Record<string, Record<string, unknown>> = {
  toolu_denied: { command: 'rm kept.txt' },
  toolu_shape: { command: 'touch shaped.txt', sandbox: 'off' },
  toolu_same: { command: 'touch same.txt' },
  toolu_changed: { command: 'touch changed.txt' },
}

try {
  await withFixtureRunner(
    [
      { kind: 'tool_use', id: 'toolu_denied', name: 'Bash', input: { command: 'touch asked.txt' } },
      { kind: 'tool_use', id: 'toolu_shape', name: 'Bash', input: { command: 'touch asked.txt' } },
      { kind: 'tool_use', id: 'toolu_same', name: 'Bash', input: { command: 'touch same.txt' } },
      { kind: 'tool_use', id: 'toolu_changed', name: 'Bash', input: { command: 'touch asked.txt' } },
      { kind: 'text', text: 'done' },
    ],
    async (runner, api) => {
      const asked: string[] = []
      runner.onAsk(params => {
        asked.push(params.tool_use_id)
        const input = answers[params.tool_use_id]
        return input === undefined ? { outcome: 'deny' } : { outcome: 'allow', input }
      })
      await runner.prompt('make the files')
      const outcome = await runner.waitFor('the turn ends', row => row.type === 'outcome', 60_000)
      check('the turn ends with an outcome', outcome.type === 'outcome', JSON.stringify(outcome).slice(0, 300))
      const requests = api.messageRequests().filter(request => !request.path.includes('count_tokens'))
      const text = (id: string): string => JSON.stringify(resultOf(requests, id)?.content ?? '')
      check('each of the four calls is asked once', ['toolu_denied', 'toolu_shape', 'toolu_same', 'toolu_changed'].every(id => asked.filter(one => one === id).length === 1), JSON.stringify(asked))
      const denied = resultOf(requests, 'toolu_denied')
      check(`an answer that changes the call to one ${RULE} denies is refused in words that name the rule, and nothing runs`, denied?.is_error === true && text('toolu_denied').includes(RULE) && existsSync(kept) && !existsSync(join(folder, 'asked.txt')), text('toolu_denied'))
      const shaped = resultOf(requests, 'toolu_shape')
      check('an answer that changes the call to an input the tool does not take is refused before it runs', shaped?.is_error === true && text('toolu_shape').includes('changed call was refused') && !existsSync(join(folder, 'shaped.txt')), text('toolu_shape'))
      check('an answer that hands back the call as asked runs it', resultOf(requests, 'toolu_same')?.is_error !== true && existsSync(join(folder, 'same.txt')), text('toolu_same'))
      check('an answer that changes the call to one no rule denies runs the changed call, approved by that answer', resultOf(requests, 'toolu_changed')?.is_error !== true && existsSync(join(folder, 'changed.txt')) && !existsSync(join(folder, 'asked.txt')), text('toolu_changed'))
    },
    { cwd: folder, argv: ['--block-tools', RULE] },
  )
} finally {
  removeScratch(folder)
}
console.log(`changed call is read: ${failures} failed`)
process.exit(failures ? 1 : 0)
