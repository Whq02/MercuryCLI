#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { toolVerdicts, type ToolCall } from '../lib/toolVerdicts.ts'

const distAt = process.argv.indexOf('--dist')
if (distAt !== -1) process.env.MERCURY_PROOF_DIST = resolve(process.argv[distAt + 1] ?? '')

const FIX = 'buildArgs in src/tools/grep/call.ts asks ripgrep for --count-matches in count mode, so the number the answer calls matches is the number of matches; withholdEnvFileLines in the same file takes a withheld file\'s number from its row'
const project = realpathSync(mkdtempSync(join(tmpdir(), 'grep-count-')))
mkdirSync(join(project, 'notes'))
writeFileSync(join(project, 'notes', 'a.txt'), 'needle needle\nplain\nneedle needle\n')
writeFileSync(join(project, 'notes', 'b.txt'), 'needle needle needle\nplain\n')
writeFileSync(join(project, '.env'), 'needle=needle\nneedle\n')

let failures = 0
function check(label: string, ok: boolean, detail: string | undefined): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${(detail ?? 'no answer').slice(0, 700)} — ${FIX}`}`)
}
const count = (path: string, extra: Record<string, unknown> = {}): ToolCall => ({ name: 'Grep', input: { pattern: 'needle', output_mode: 'count', path, ...extra } })

try {
  const [[one, folder, multiline, lines, withheld]] = await toolVerdicts(
    [{ calls: [count(join(project, 'notes', 'a.txt')), count(join(project, 'notes')), count(join(project, 'notes', 'a.txt'), { multiline: true }), { name: 'Grep', input: { pattern: 'needle', output_mode: 'content', path: join(project, 'notes', 'a.txt') } }, count(project)] }],
    { cwd: project },
  )
  check('one file, four matches on two lines: the count is 4 matches', one !== undefined && !one.refused && one.said.includes('4 matches across 1 file') && !one.said.includes('2 matches'), one?.said)
  check('a folder: each file carries its matches and the total is theirs', folder !== undefined && folder.said.includes('a.txt:4') && folder.said.includes('b.txt:3') && folder.said.includes('7 matches across 2 files'), folder?.said)
  check('the count is the same with multiline on', multiline !== undefined && multiline.said.includes('4 matches across 1 file'), multiline?.said)
  check('content mode still prints the two matching lines', lines !== undefined && lines.said.includes('needle needle') && lines.said.split('\n').filter(line => line.includes('needle needle')).length === 2, lines?.said)
  check('a withheld .env file is named with its own number of matches', withheld !== undefined && withheld.said.includes('Withheld: .env (3 matches)') && withheld.said.includes('7 matches across 2 files'), withheld?.said)
} finally {
  removeScratch(project)
}
console.log(`grep counts matches: ${failures} failed`)
process.exit(failures ? 1 : 0)
