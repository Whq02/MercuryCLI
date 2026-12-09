#!/usr/bin/env bun
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { ruleRoot, slashed } from '../lib/platformPath.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const folder = realpathSync(mkdtempSync(join(tmpdir(), 'copy-source-read-')))
const readme = join(folder, 'README.md')
const other = join(folder, 'other.txt')
const copy = join(folder, 'copy.txt')
writeFileSync(readme, '# kept readme\n')
writeFileSync(other, 'other words\n')
const rule = `Edit(${ruleRoot(readme)})`

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok || !detail ? '' : ` — ${detail}`}`)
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

try {
  await withFixtureRunner(
    [
      { kind: 'tool_use', id: 'toolu_copy_from', name: 'Bash', input: { command: `cp '${slashed(readme)}' '${slashed(copy)}'`, description: 'copy the readme' } },
      { kind: 'tool_use', id: 'toolu_copy_onto', name: 'Bash', input: { command: `cp '${slashed(other)}' '${slashed(readme)}'`, description: 'copy onto the readme' } },
      { kind: 'text', text: 'done' },
    ],
    async (runner, api) => {
      await runner.prompt('copy the files')
      const outcome = await runner.waitFor('the turn ends', row => row.type === 'outcome', 60_000)
      check('the turn ends with an outcome', outcome.type === 'outcome', JSON.stringify(outcome).slice(0, 300))
      const requests = api.messageRequests().filter(request => !request.path.includes('count_tokens'))
      const from = resultOf(requests, 'toolu_copy_from')
      check('a copy whose source has an Edit deny rule runs: the source is only read', from !== undefined && from.is_error !== true && existsSync(copy) && readFileSync(copy, 'utf8') === '# kept readme\n', JSON.stringify(from?.content ?? '').slice(0, 300))
      const onto = resultOf(requests, 'toolu_copy_onto')
      check('a copy onto the denied file is refused and leaves it as it was', onto !== undefined && onto.is_error === true && readFileSync(readme, 'utf8') === '# kept readme\n', JSON.stringify(onto?.content ?? '').slice(0, 300))
    },
    { argv: ['--sovereign', '--block-tools', rule] },
  )
} finally {
  removeScratch(folder)
}
console.log(`copy source is read: ${failures} failed`)
process.exit(failures ? 1 : 0)
