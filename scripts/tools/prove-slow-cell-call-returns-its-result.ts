#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { handoffTurn } from '../lib/fixtureApi.ts'
import { toolVerdicts, type ToolCall, type ToolVerdict } from '../lib/toolVerdicts.ts'

const distAt = process.argv.indexOf('--dist')
if (distAt !== -1) process.env.MERCURY_PROOF_DIST = resolve(process.argv[distAt + 1] ?? '')

const RECORD = 'evalCall in src/tools/eval/call.ts keeps each call a cell makes (tool, target, outcome, ms) in the result under bridgeTools.made, and nestedCallsLine in src/tools/engines/eval-kernels/kernelManager.ts lists them, each with its target, only for a cell that did not end well'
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

  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cell-call-home-')))
  try {
    const [fine, gone, unlike] = ['fine.txt', 'gone.txt', 'unlike.txt'].map(name => join(project, name))
    const [first, second] = ['first.txt', 'second.txt'].map(name => join(project, name))
    for (const path of [fine, gone, first, second]) writeFileSync(path, 'old words\n')
    writeFileSync(unlike, 'other words\n')
    const editing = (paths: string[]): ToolCall => ({
      name: 'Eval',
      input: { language: 'js', code: `{ for (const file_path of ${JSON.stringify(paths)}) { await read_file(file_path); await tool.Edit({ file_path, old_string: 'old', new_string: 'new' }) } console.log('EDITED-ALL') }` },
    })
    const [[well], [failed]] = await toolVerdicts([{ calls: [editing([first, second])] }, { calls: [editing([fine, gone, unlike])] }], { cwd: project, argv: ['--sovereign'], env: { MERCURY_CONFIG_DIR: home } })
    const text = (path: string): string => { try { return readFileSync(path, 'utf8') } catch { return '' } }
    check('a cell that makes two edits and ends well adds nothing to its result but its own print and the count', well !== undefined && !well.refused && well.said.startsWith('EDITED-ALL') && !well.said.includes('nested calls') && text(first) === 'new words\n' && text(second) === 'new words\n', `${well?.said} — ${RECORD}`)
    const listed = failed?.said.split('\n').find(line => line.startsWith('[note] nested calls (')) ?? ''
    check('a cell that fails after two edits lists the two it finished, each as tool and target, and the one that failed', failed !== undefined && failed.refused && listed.startsWith('[note] nested calls (3, 1 failed): ') && listed.includes(`1 Edit ${fine} ok · 2 Edit ${gone} ok · 3 Edit ${unlike} failed (`), `${listed || failed?.said.slice(-600)} — ${RECORD}`)
    check('…and the two edits it finished are on disk', text(fine) === 'new words\n' && text(gone) === 'new words\n' && text(unlike) === 'other words\n', `${JSON.stringify([text(fine), text(gone), text(unlike)])} — ${RECORD}`)
    const recorded = readdirSync(home, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('.jsonl')).flatMap(name => readFileSync(join(home, name), 'utf8').split('\n').filter(line => line.includes('"bridgeTools"')))
    const kept = recorded.map(line => /"made":(\[[^\]]*\])/.exec(line)?.[1]).filter((made): made is string => made !== undefined).map(made => JSON.parse(made) as Array<{ tool: string; target: string; outcome: string; ms: number }>)
    const ofFailed = kept.find(made => made.some(call => call.target === unlike))
    check("the session's record keeps every call of both cells with its tool, target, outcome and time, which the model is not sent", kept.length === 2 && ofFailed !== undefined && ofFailed.map(call => `${call.tool} ${call.outcome}`).join(', ') === 'Read ok, Edit ok, Read ok, Edit ok, Read ok, Edit error' && ofFailed.every(call => Number.isInteger(call.ms) && call.ms >= 0) && !(failed?.said ?? '').includes('"ms"'), `${JSON.stringify(kept)} — ${RECORD}`)

    const FRESH = 'getOrSpawn in src/tools/engines/eval-kernels/kernelManager.ts says a kernel is fresh when evalCall in src/tools/eval/call.ts finds an earlier cell of that language in the conversation and no other note says why the kernel is new'
    const session = randomUUID()
    const keeping: ToolCall = { name: 'Eval', input: { language: 'js', code: "globalThis.kept = 'KEPT'; console.log('SET')" } }
    const reading: ToolCall = { name: 'Eval', input: { language: 'js', code: "console.log(typeof globalThis.kept === 'string' ? 'STILL-KEPT' : 'NOT-KEPT')" } }
    const FRESH_NOTE = "[note] a fresh js kernel: earlier cells' variables are gone"
    const fresh = (verdict: ToolVerdict | undefined): boolean => verdict?.said.includes(FRESH_NOTE) === true
    const [[set], [same]] = await toolVerdicts([{ calls: [keeping] }, { calls: [reading] }], { cwd: project, argv: ['--sovereign', '--session-id', session], env: { MERCURY_CONFIG_DIR: home } })
    check("a session's first cell and the next one on the same kernel say nothing of a fresh kernel", set?.said.startsWith('SET') === true && same?.said.startsWith('STILL-KEPT') === true && !fresh(set) && !fresh(same), `${set?.said} | ${same?.said} — ${FRESH}`)
    const again = await withFixtureRunner(
      [{ kind: 'tool_use', id: 'cell-after-resume', name: 'Eval', input: reading.input, whenSaid: 'AFTER-RESUME: read it.' }, { kind: 'text', text: 'AFTER-RESUME-DONE', whenBody: 'cell-after-resume' }, handoffTurn()],
      async runner => {
        await runner.prompt('AFTER-RESUME: read it.')
        await runner.waitFor('the resumed turn ends', row => row.type === 'outcome', 60_000)
        return String(runner.rows.find(row => row.type === 'tool_result' && row.call_id === 'cell-after-resume')?.output ?? '')
      },
      { cwd: project, argv: ['--sovereign', '--resume', session], env: { MERCURY_CONFIG_DIR: home } },
    )
    check("resumed, the session's next cell starts a new kernel and its result says that earlier cells' variables are gone", again.startsWith('NOT-KEPT') && again.includes(FRESH_NOTE), `${again} — ${FRESH}`)
  } finally {
    removeScratch(home)
  }
} finally {
  removeScratch(project)
}
console.log(`a cell's call returns its result: ${failures} failed`)
process.exit(failures ? 1 : 0)
