#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const WHERE = 'nested instructions are gathered by getNestedInstructionAttachmentsForFile in src/engine/attachments/nestedInstructions.ts, gated by pathInAllowedWorkingPath in src/permissions/rules/filesystem.ts'
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 500)} — ${WHERE}`}`)
}
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'phase-delivery-')))
const project = join(scratch, 'project')
const outside = join(scratch, 'outside')
const home = join(scratch, 'home')
const config = join(home, '.mercury')
for (const dir of [join(project, 'sub', 'deep'), outside]) mkdirSync(dir, { recursive: true })
writeFileSync(join(project, 'MERCURY.md'), 'ROOT-RULE-NEEDLE\n')
writeFileSync(join(project, 'sub', 'MERCURY.md'), 'SUB-RULE-NEEDLE\n')
writeFileSync(join(project, 'sub', 'deep', 'MERCURY.md'), 'DEEP-RULE-NEEDLE\n')
writeFileSync(join(project, 'sub', 'deep', 'file.ts'), 'export const deep = 1\n')
writeFileSync(join(project, 'sub', 'other.ts'), 'export const other = 2\n')
writeFileSync(join(outside, 'MERCURY.md'), 'OUTSIDE-RULE-NEEDLE\n')
writeFileSync(join(outside, 'file.ts'), 'export const outside = 3\n')
seedFirstRun(config, [project])
const read = (file: string, said: string): ScriptedTurn => ({ kind: 'tool_use', name: 'Read', input: { file_path: file }, whenSaid: said })
const count = (text: string, needle: string): number => text.split(needle).length - 1

try {
  await withFixtureRunner(
    [
      read(join(project, 'sub', 'deep', 'file.ts'), 'Read the deep file.'), { kind: 'text', text: 'Deep read.', whenBody: 'export const deep' },
      read(join(project, 'sub', 'other.ts'), 'Read the other file.'), { kind: 'text', text: 'Other read.', whenBody: 'export const other' },
      read(join(outside, 'file.ts'), 'Read the outside file.'), { kind: 'text', text: 'Outside read.', whenBody: 'export const outside' },
    ],
    async (runner, api) => {
      const last = (): string => api.messageRequests().filter(request => !request.path.includes('count_tokens')).map(request => request.raw ?? JSON.stringify(request.body)).at(-1) ?? ''
      const turn = async (n: number, words: string): Promise<string> => {
        await runner.prompt(words)
        await runner.waitFor(`turn ${n} ends`, row => row.type === 'outcome' && row.turn === n, 60_000)
        return last()
      }
      const first = await turn(1, 'Read the deep file.')
      check('a read of a deep file brings each folder\'s instructions on its way down, once each', count(first, 'SUB-RULE-NEEDLE') === 1 && count(first, 'DEEP-RULE-NEEDLE') === 1, `sub ${count(first, 'SUB-RULE-NEEDLE')}, deep ${count(first, 'DEEP-RULE-NEEDLE')}`)
      check('the folder nearer the project comes first', first.indexOf('SUB-RULE-NEEDLE') < first.indexOf('DEEP-RULE-NEEDLE'))
      check('the project root\'s own instructions are not delivered again with the nested ones', count(first, 'ROOT-RULE-NEEDLE') === 1, `${count(first, 'ROOT-RULE-NEEDLE')} copies`)
      const second = await turn(2, 'Read the other file.')
      check('a read in a folder already delivered brings no second copy', count(second, 'SUB-RULE-NEEDLE') === 1 && count(second, 'DEEP-RULE-NEEDLE') === 1, `sub ${count(second, 'SUB-RULE-NEEDLE')}, deep ${count(second, 'DEEP-RULE-NEEDLE')}`)
      const third = await turn(3, 'Read the outside file.')
      check('a read outside the working folders brings none of that folder\'s instructions', third.includes('export const outside') && !third.includes('OUTSIDE-RULE-NEEDLE'), third.slice(-400))
    },
    { cwd: project, argv: ['--allowed-tools', 'Read'], env: { HOME: home, MERCURY_CONFIG_DIR: config } },
  )
} finally {
  removeScratch(scratch)
}
console.log(`phase delivery: ${failures} failed`)
process.exit(failures ? 1 : 0)
