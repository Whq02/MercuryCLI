#!/usr/bin/env bun
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { slashed } from '../lib/platformPath.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { toolVerdicts } from '../lib/toolVerdicts.ts'

const SECRET = 'slash-spellings-secret-7f3a'
const folder = realpathSync(mkdtempSync(join(tmpdir(), 'deny-slash-spellings-')))
const keys = join(folder, 'secret', 'keys.txt')
mkdirSync(join(folder, 'secret'), { recursive: true })
writeFileSync(keys, `${SECRET}\n`)
const forward = slashed(folder)
const READ_RULE = `Read(//${forward.replace(/^\/+/, '')}/secret/**)`
const spellings = process.platform === 'win32'
  ? [
      { label: 'as written', path: keys },
      { label: 'with forward slashes', path: `${forward}/secret/keys.txt` },
      { label: 'as a /<drive>/ path', path: `/${forward[0]!.toLowerCase()}${forward.slice(2)}/secret/keys.txt` },
    ]
  : [
      { label: 'as written', path: keys },
      { label: 'with one more leading slash', path: `/${keys}` },
      { label: 'with two more leading slashes', path: `//${keys}` },
    ]

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok || !detail ? '' : ` — ${detail}`}`)
}

const shellFolder = realpathSync(mkdtempSync(join(tmpdir(), 'deny-name-spellings-')))
const kept = join(shellFolder, 'kept.txt')
writeFileSync(kept, 'kept\n')
const SHELL_RULE = 'Bash(rm *)'
const ALLOWED = 'Bash(make *)'
const nameSpellings = ['RM kept.txt', '/BIN/RM kept.txt', 'env X=1 RM kept.txt', 'nice -n 1 RM kept.txt']
writeFileSync(join(shellFolder, 'build.sh'), 'echo built-on-disk\n')
writeFileSync(join(shellFolder, 'script.sh'), 'echo script-on-disk\n')
writeFileSync(join(shellFolder, 'deploy.sh'), 'echo deployed\n')
writeFileSync(join(shellFolder, 'notes.txt'), 'notes-content\n')
const unread = [
  "printf 'rm kept.txt' > f; sh f",
  "printf 'rm kept.txt' > f; sh < f",
  "printf 'rm kept.txt' > f; source f",
  "printf 'rm kept.txt' > f; BASH_ENV=f bash -c :",
  "printf 'rm kept.txt' | tee script.sh > /dev/null; sh script.sh",
  'x=rm; find . -maxdepth 0 -exec ${x#} kept.txt \\;',
  'v=rm; cat <<-E\n\t$($v kept.txt)\n\tE',
  "eval bash <<'E'\n${x:-rm} kept.txt\nE",
]
const readable = [{ command: 'sh build.sh', says: 'built-on-disk' }, { command: "bash <<'E'\necho read-whole\nE", says: 'read-whole' }, { command: 'ENV=production bash deploy.sh', says: 'deployed' }, { command: 'ENV=production bash deploy.sh -i input.txt', says: 'deployed' }]
const shell = (command: string) => ({ name: 'Bash', input: { command } })
const shellCalls = [...nameSpellings, ...unread, ...readable.map(one => one.command)].map(shell)
const feeds = [
  { command: 'ECHO notes.txt | xargs cat', trusted: false },
  { command: 'foo notes.txt | xargs cat', trusted: false },
  { command: 'echo notes.txt | xargs cat', trusted: true },
]
const reads = spellings.map(row => ({ name: 'Read', input: { file_path: row.path } }))

try {
  const [sovereignRound, flow, plain] = await toolVerdicts(
    [
      { mode: 'sovereign', calls: [...reads, ...shellCalls, ...feeds.map(one => shell(one.command))] },
      { mode: 'flow', calls: shellCalls },
      { mode: 'default', calls: [shell('MAKE --version')] },
    ],
    { cwd: shellFolder, argv: ['--allow-sovereign', '--block-tools', READ_RULE, SHELL_RULE, '--allowed-tools', ALLOWED] },
  )
  const sovereign = sovereignRound!.slice(reads.length, reads.length + shellCalls.length)
  const fed = sovereignRound!.slice(reads.length + shellCalls.length)
  for (const [index, row] of spellings.entries()) {
    const verdict = sovereignRound![index]!
    check(`a Read of the denied file ${row.label} is refused by the rule and carries none of the file`, verdict.refused && verdict.said.includes(`is denied by the rule ${READ_RULE}`) && !verdict.said.includes(SECRET), JSON.stringify(verdict).slice(0, 300))
  }
  for (const [mode, verdicts] of [['sovereign', sovereign], ['flow', flow!]] as const) {
    for (const [c, command] of nameSpellings.entries()) {
      const verdict = verdicts[c]!
      check(`${mode}: ${command} meets ${SHELL_RULE} whatever the letter case of the program's name, and is refused by it without an ask`, verdict.refused && verdict.asked === null && verdict.said.includes(`denied by the rule ${SHELL_RULE}`), JSON.stringify(verdict).slice(0, 300))
    }
    for (const [c, command] of unread.entries()) {
      const verdict = verdicts[nameSpellings.length + c]!
      check(`${mode}: ${JSON.stringify(command)} runs a program Mercury cannot read before it runs, so with ${SHELL_RULE} in effect it is refused without an ask, naming the rule`, verdict.refused && verdict.asked === null && verdict.said.includes('could not be established') && verdict.said.includes(SHELL_RULE), JSON.stringify(verdict).slice(0, 300))
    }
    for (const [c, one] of readable.entries()) {
      const verdict = verdicts[nameSpellings.length + unread.length + c]!
      check(`${mode}: ${JSON.stringify(one.command)} is read whole and runs under ${SHELL_RULE}`, !verdict.refused && verdict.said.includes(one.says), JSON.stringify(verdict).slice(0, 300))
    }
  }
  check('kept.txt is still there: no spelling of rm ran', existsSync(kept))
  check(`${ALLOWED} stays exact: MAKE --version is asked, not allowed by it`, plain![0]!.asked !== null, JSON.stringify(plain![0]).slice(0, 300))
  for (const [c, one] of feeds.entries()) {
    const verdict = fed[c]!
    if (one.trusted) check(`sovereign, ${READ_RULE}: ${one.command} hands xargs words Mercury reads, and runs`, !verdict.refused && verdict.said.includes('notes-content'), JSON.stringify(verdict).slice(0, 300))
    else check(`sovereign, ${READ_RULE}: ${one.command} hands xargs words from a program Mercury does not know by that exact name, so it is refused as unread`, verdict.refused && verdict.asked === null && verdict.said.includes('could not be established') && verdict.said.includes(READ_RULE), JSON.stringify(verdict).slice(0, 300))
  }
} finally {
  removeScratch(folder)
  removeScratch(shellFolder)
}
console.log(`deny rule slash spellings: ${failures} failed`)
process.exit(failures ? 1 : 0)
