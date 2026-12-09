#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixtureCli } from '../lib/builtProduct.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'login-fn-')))
const SAID = 'the login function ran'
const DEFINES = `fixture_login_fn() { printf '${SAID}\\n'; }\nprintf 'read\\n' >> "$HOME/login-reads"\n`
const COUNT = 'fixture_login_fn; wc -l < "$HOME/login-reads" 2>/dev/null || echo 0'

type Part = { type?: string; tool_use_id?: string; content?: unknown; is_error?: boolean }
const textOf = (content: unknown): string => (typeof content === 'string' ? content : Array.isArray(content) ? content.map(part => String((part as { text?: unknown }).text ?? '')).join('') : '')

async function throughTheTool(name: string, files: string[]): Promise<{ first: string; second: string; detail: string }> {
  const home = join(SCRATCH, name)
  mkdirSync(home)
  for (const file of files) writeFileSync(join(home, file), DEFINES)
  const turn = await fixtureCli(
    [
      { kind: 'tool_use', id: 'toolu_first', name: 'Bash', input: { command: COUNT } },
      { kind: 'tool_use', id: 'toolu_second', name: 'Bash', input: { command: COUNT } },
      { kind: 'text', text: 'Both ran.' },
    ],
    ['run', '--sovereign', 'call the login function twice'],
    { env: { HOME: home, USERPROFILE: home }, timeoutMs: 120_000 },
  )
  const parts = turn.api.messageRequests().flatMap(request => ((request.body as { messages?: Array<{ content?: unknown }> }).messages ?? []).flatMap(message => (Array.isArray(message.content) ? (message.content as Part[]) : [])))
  const result = (id: string): string => textOf(parts.find(part => part.type === 'tool_result' && part.tool_use_id === id)?.content)
  return { first: result('toolu_first'), second: result('toolu_second'), detail: `the run ended ${String(turn.status)}: ${turn.stderr.trim().slice(-300)}` }
}

let failures = 0
const check = (label: string, ok: boolean, detail: string): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — the snapshot the Bash tool runs under is written by createAndSaveSnapshot in src/platform/shell/bash/shellSnapshot.ts: it must carry the functions its login run defined whether or not a ~/.bashrc stands`}`)
}
const carried = (said: string): boolean => said.split('\n')[0] === SAID
const reads = (said: string): number => Number(said.split('\n')[1]?.trim())

console.log('============================================================')
console.log(` a function of the login files reaches the bash the Bash tool runs${process.platform === 'win32' ? ' on Windows' : ` (on ${process.platform}, the bash of this platform's own road; on Windows the same proof walks the Windows road)`}`)
console.log('============================================================')
try {
  const [control, profileOnly, dotProfileOnly, bare] = await Promise.all([
    throughTheTool('with-bashrc', ['.bashrc']),
    throughTheTool('only-bash_profile', ['.bash_profile']),
    throughTheTool('only-profile', ['.profile']),
    throughTheTool('no-login-file', []),
  ])
  check('the control: a function of ~/.bashrc is carried, and a second command does not read the login files again (the snapshot stands in for them)', carried(control.first) && carried(control.second) && reads(control.first) >= 1 && reads(control.second) === reads(control.first), `${JSON.stringify([control.first, control.second])} ${control.detail}`)
  for (const [file, alone] of [['.bash_profile', profileOnly], ['.profile', dotProfileOnly]] as const) {
    check(`a function defined only in ~/${file}, with no ~/.bashrc, is known to that shell, command after command`, carried(alone.first) && carried(alone.second), `${JSON.stringify([alone.first, alone.second])} ${alone.detail}`)
  }
  check('a home with none of those files is as it was: the function is unknown to the shell, and the command still runs', bare.first.includes('fixture_login_fn') && /command not found|not found/.test(bare.first) && !bare.first.includes(SAID), `${JSON.stringify(bare.first)} ${bare.detail}`)
} finally {
  removeScratch(SCRATCH)
}

console.log(failures === 0 ? '\nprove-windows-login-functions-reach-the-tool: ALL HOLD' : `\nprove-windows-login-functions-reach-the-tool: ${failures} FAIL`)
process.exit(failures === 0 ? 0 : 1)
