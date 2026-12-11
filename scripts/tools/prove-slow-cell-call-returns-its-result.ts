#!/usr/bin/env bun
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { toolVerdicts, type ToolCall, type ToolVerdict } from '../lib/toolVerdicts.ts'

const distAt = process.argv.indexOf('--dist')
if (distAt !== -1) process.env.MERCURY_PROOF_DIST = resolve(process.argv[distAt + 1] ?? '')

const FIX = 'runToolUse in src/engine/tool-dispatch/toolExecution.ts keeps a call the Eval bridge marks calledByProgram out of the loop guard, so its result is never swapped for a pointer and never remembered for one'
const POINTER = 'Identical result:'
const project = realpathSync(mkdtempSync(join(tmpdir(), 'cell-call-')))
const notes = join(project, 'notes.txt')
writeFileSync(notes, `${Array.from({ length: 60 }, (_, i) => `needle on line ${i + 1} of the notes, with words enough to fill the line`).join('\n')}\n`)

let failures = 0
function check(label: string, ok: boolean, detail: string | undefined): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${(detail ?? 'no answer').slice(0, 700)} — ${FIX}`}`)
}

const input = { pattern: 'needle', output_mode: 'content', path: notes }
const grep: ToolCall = { name: 'Grep', input }
const cell = (times: number): ToolCall => ({
  name: 'Eval',
  input: { language: 'js', code: `{ const got = []; for (let i = 0; i < ${times}; i++) got.push(await tool.Grep(${JSON.stringify(input)})); console.log(JSON.stringify(got.map(text => [text.length, text.slice(0, 17)]))) }` },
})
const printed = (verdict: ToolVerdict | undefined): Array<[number, string]> => {
  try {
    return JSON.parse(verdict?.said.split('\n')[0] ?? '') as Array<[number, string]>
  } catch {
    return []
  }
}
const whole = (got: [number, string] | undefined, chars: number): boolean => got !== undefined && got[0] === chars && got[1] !== POINTER

try {
  const [sent] = await toolVerdicts([{ calls: [grep, grep] }], { cwd: project, argv: ['--sovereign'] })
  const kept = sent?.find(verdict => !verdict.said.startsWith(POINTER))
  const pointed = sent?.find(verdict => verdict.said.startsWith(POINTER))
  const result = kept?.said ?? ''
  check('the model sends one Grep twice in a message: one answer is whole', kept !== undefined && !kept.refused && result.length > 2000 && result.includes('needle on line 60'), sent?.map(verdict => verdict.said.slice(0, 200)).join(' | '))
  check('and the other is the pointer to it, which the model holds', pointed !== undefined && kept !== undefined && pointed.said.includes(kept.id), sent?.map(verdict => verdict.said.slice(0, 300)).join(' | '))

  const [[twice]] = await toolVerdicts([{ calls: [cell(2)] }], { cwd: project, argv: ['--sovereign'] })
  const [first, second] = printed(twice)
  check('a cell makes that Grep twice: it gets the whole result both times', whole(first, result.length) && whole(second, result.length), twice?.said.split('\n')[0])

  const [[, after]] = await toolVerdicts([{ calls: [grep, cell(1)] }], { cwd: project, argv: ['--sovereign'] })
  check('the model sends the Grep, then a cell makes it in the same message: the cell gets the whole result', whole(printed(after)[0], result.length), after?.said.split('\n')[0])

  const [[before, later]] = await toolVerdicts([{ calls: [cell(1), grep] }], { cwd: project, argv: ['--sovereign'] })
  check('a cell makes the Grep, then the model sends it in the same message: the cell gets the whole result', whole(printed(before)[0], result.length), before?.said.split('\n')[0])
  check('and the model gets the whole result too, never a pointer to a call it was not shown', later !== undefined && !later.refused && result !== '' && later.said.startsWith(result) && !later.said.includes('evalb_'), later?.said.slice(0, 260))
} finally {
  removeScratch(project)
}
console.log(`a cell's call returns its result: ${failures} failed`)
process.exit(failures ? 1 : 0)
