#!/usr/bin/env bun
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixtureCli } from '../lib/builtProduct.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'login-reads-')))
const COMMANDS = 8

type Part = { type?: string; tool_use_id?: string; content?: unknown }
const textOf = (content: unknown): string => (typeof content === 'string' ? content : Array.isArray(content) ? content.map(part => String((part as { text?: unknown }).text ?? '')).join('') : '')

let failures = 0
const check = (label: string, ok: boolean, detail: string): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail}`}`)
}

try {
  const home = join(SCRATCH, 'home')
  mkdirSync(home)
  writeFileSync(join(home, '.bashrc'), 'printf "%s\\n" "$$" >> "$HOME/bashrc-reads"\n')
  writeFileSync(join(home, '.bash_profile'), '')
  const turns = Array.from({ length: COMMANDS }, (_, index) => ({ kind: 'tool_use' as const, id: `toolu_${index}`, name: 'Bash', input: { command: 'echo "shell $$"' } }))
  const stdinCall = { kind: 'tool_use' as const, id: 'toolu_stdin', name: 'Bash', input: { command: '{ [ -S /dev/stdin ] && echo "stdin is a socket" || echo "stdin is not a socket"; } <&0' } }
  const turn = await fixtureCli([...turns, stdinCall, { kind: 'text', text: 'All ran.' }], ['run', '--sovereign', 'run the commands'], { env: { HOME: home, USERPROFILE: home }, timeoutMs: 120_000 })
  const parts = turn.api.messageRequests().flatMap(request => ((request.body as { messages?: Array<{ content?: unknown }> }).messages ?? []).flatMap(message => (Array.isArray(message.content) ? (message.content as Part[]) : [])))
  const shells = turns.map(call => /shell (\d+)/.exec(textOf(parts.find(part => part.type === 'tool_result' && part.tool_use_id === call.id)?.content))?.[1]).filter((pid): pid is string => pid !== undefined)
  const reads = existsSync(join(home, 'bashrc-reads')) ? readFileSync(join(home, 'bashrc-reads'), 'utf8').split('\n').filter(line => line !== '') : []
  check(`the turn ran ${COMMANDS} Bash commands, each in its own shell`, turn.status === 0 && new Set(shells).size === COMMANDS, `status ${String(turn.status)}, shells ${JSON.stringify(shells)}: ${turn.stderr.trim().slice(-300)}`)
  const stdin = textOf(parts.find(part => part.type === 'tool_result' && part.tool_use_id === 'toolu_stdin')?.content)
  check("a command's shell starts with no socket for stdin, the one stdin that makes bash read ~/.bashrc unasked", stdin.includes('stdin is not a socket'), JSON.stringify(stdin))
  const readByACommand = reads.filter(pid => shells.includes(pid))
  check("with SHLVL unset, no command's shell reads ~/.bashrc: the login run, whose ~/.bash_profile does not load it, read it once for the snapshot", readByACommand.length === 0 && reads.length === 1, `reads by pid ${JSON.stringify(reads)}, command shells ${JSON.stringify(shells)}`)
} finally {
  removeScratch(SCRATCH)
}

console.log(failures === 0 ? '\nprove-tool-shells-read-no-login-files: ALL HOLD' : `\nprove-tool-shells-read-no-login-files: ${failures} FAIL`)
process.exit(failures === 0 ? 0 : 1)
