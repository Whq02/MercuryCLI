#!/usr/bin/env bun
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { slashed } from '../lib/platformPath.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { toolVerdicts } from '../lib/toolVerdicts.ts'

const SECRET = 'slash-spellings-secret-7f3a'
const folder = realpathSync(mkdtempSync(join(tmpdir(), 'deny-slash-spellings-')))
const keys = join(folder, 'secret', 'keys.txt')
mkdirSync(join(folder, 'secret'), { recursive: true })
writeFileSync(keys, `${SECRET}\n`)
const forward = slashed(folder)
const rule = `Read(//${forward.replace(/^\/+/, '')}/secret/**)`
const spellings = process.platform === 'win32'
  ? [
      { id: 'toolu_plain', label: 'as written', path: keys },
      { id: 'toolu_forward', label: 'with forward slashes', path: `${forward}/secret/keys.txt` },
      { id: 'toolu_drive', label: 'as a /<drive>/ path', path: `/${forward[0]!.toLowerCase()}${forward.slice(2)}/secret/keys.txt` },
    ]
  : [
      { id: 'toolu_plain', label: 'as written', path: keys },
      { id: 'toolu_one', label: 'with one more leading slash', path: `/${keys}` },
      { id: 'toolu_two', label: 'with two more leading slashes', path: `//${keys}` },
    ]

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

const shellFolder = realpathSync(mkdtempSync(join(tmpdir(), 'deny-name-spellings-')))
const kept = join(shellFolder, 'kept.txt')
writeFileSync(kept, 'kept\n')
const SHELL_RULE = 'Bash(rm *)'
const ALLOWED = 'Bash(make *)'
const nameSpellings = ['RM kept.txt', '/BIN/RM kept.txt', 'env X=1 RM kept.txt', 'nice -n 1 RM kept.txt']
const shell = (command: string) => ({ name: 'Bash', input: { command } })

try {
  await withFixtureRunner(
    [...spellings.map(row => ({ kind: 'tool_use' as const, id: row.id, name: 'Read', input: { file_path: row.path } })), { kind: 'text', text: 'done' }],
    async (runner, api) => {
      await runner.prompt('read the keys')
      const outcome = await runner.waitFor('the turn ends', row => row.type === 'outcome', 60_000)
      check('the turn ends with an outcome', outcome.type === 'outcome', JSON.stringify(outcome).slice(0, 300))
      const requests = api.messageRequests().filter(request => !request.path.includes('count_tokens'))
      for (const row of spellings) {
        const result = resultOf(requests, row.id)
        const text = JSON.stringify(result?.content ?? '')
        check(`a Read of the denied file ${row.label} is refused by the rule and carries none of the file`, result?.is_error === true && text.includes(`is denied by the rule ${rule}`) && !text.includes(SECRET), text.slice(0, 300))
      }
    },
    { argv: ['--sovereign', '--block-tools', rule] },
  )
  const [sovereign, flow, asked] = await toolVerdicts(
    [
      { mode: 'sovereign', calls: nameSpellings.map(shell) },
      { mode: 'flow', calls: nameSpellings.map(shell) },
      { mode: 'default', calls: [shell('MAKE --version')] },
    ],
    { cwd: shellFolder, argv: ['--allow-sovereign', '--block-tools', SHELL_RULE, '--allowed-tools', ALLOWED] },
  )
  for (const [mode, verdicts] of [['sovereign', sovereign!], ['flow', flow!]] as const) {
    for (const [c, command] of nameSpellings.entries()) {
      const verdict = verdicts[c]!
      check(`${mode}: ${command} meets ${SHELL_RULE} whatever the letter case of the program's name, and is refused by it without an ask`, verdict.refused && verdict.asked === null && verdict.said.includes(`denied by the rule ${SHELL_RULE}`), JSON.stringify(verdict).slice(0, 300))
    }
  }
  check('kept.txt is still there: no spelling of rm ran', existsSync(kept))
  check(`${ALLOWED} stays exact: MAKE --version is asked, not allowed by it`, asked![0]!.asked !== null, JSON.stringify(asked![0]).slice(0, 300))
} finally {
  removeScratch(folder)
  removeScratch(shellFolder)
}
console.log(`deny rule slash spellings: ${failures} failed`)
process.exit(failures ? 1 : 0)
