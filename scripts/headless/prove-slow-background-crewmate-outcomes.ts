#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { handoffTurn, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { outcomesInTurnOrder, promptOutcome, type Frame } from '../lib/rows.ts'

const WHERE = 'a turn that ends while a background crewmate runs holds its outcome, and the held outcomes are written in turn order when the hold ends, in deliver and releaseHeldResults of src/daemon/runner/turnDriver.ts'
const LAUNCH = 'HELD-OUTCOME: launch the helper in the background.'
const FOLLOW_UP = 'HELD-OUTCOME: answer this meanwhile.'
const BRIEF = 'HELD-OUTCOME-HELPER: report back.'
const HELPER_REPORT = 'HELD-OUTCOME-HELPER-REPORT'
const LAUNCHED = 'HELD-OUTCOME-LAUNCHED'
const MEANWHILE = 'HELD-OUTCOME-MEANWHILE'
const REPORTED = 'HELD-OUTCOME-REPORTED'
const BOUND_MS = 60_000
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${WHERE}`}`)
}
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const own = (row: Frame): boolean => row.parent_call_id === undefined
const opened = (row: Frame): boolean => own(row) && row.type === 'turn' && row.state === 'started'
const ended = (row: Frame): boolean => own(row) && row.type === 'outcome'
const heldFor = (row: Frame): boolean => own(row) && row.type === 'turn' && row.state === 'waiting' && Number(row.agents) > 0
const helperEnded = (row: Frame): boolean => own(row) && row.type === 'task' && row.state === 'ended'
const spine = (rows: Frame[]): string[] => {
  const turns = rows.filter(opened).map(row => row.turn_id)
  return rows.filter(row => opened(row) || ended(row) || helperEnded(row)).map(row => (helperEnded(row) ? 'helper ends' : `${row.type === 'turn' ? 'opens' : 'ends'} ${turns.indexOf(row.turn_id) + 1}`))
}

async function drive(order: 'the follow-up ends first' | 'the helper ends first'): Promise<void> {
  let release = (): void => {}
  const helper = new Promise<void>(resolve => {
    release = resolve
  })
  const turns: ScriptedTurn[] = [
    { kind: 'tool_use', id: 'launch-helper', name: 'Crewmate', input: { description: 'the helper', prompt: BRIEF, crewmate_type: 'mercury-crew', run_in_background: true }, whenSaid: LAUNCH },
    { kind: 'paced', deltas: [HELPER_REPORT], gapMs: 1, gate: helper, whenSaid: BRIEF },
    { kind: 'text', text: MEANWHILE, whenSaid: FOLLOW_UP },
    { kind: 'text', text: REPORTED, whenBody: HELPER_REPORT },
    { kind: 'text', text: LAUNCHED, whenBody: 'launch-helper' },
    handoffTurn(),
  ]
  const launch = randomUUID()
  const followUp = randomUUID()
  let rows: Frame[] = []
  let exit: number | null | 'still running'
  try {
    exit = await withFixtureRunner(
      turns,
      async runner => {
        rows = runner.rows
        await runner.prompt(LAUNCH, { id: launch })
        const first = await runner.waitFor('the launching turn waits on its helper', heldFor, BOUND_MS)
        if (order === 'the follow-up ends first') {
          await runner.prompt(FOLLOW_UP, { id: followUp })
          await runner.waitFor('the follow-up turn waits on the helper too', row => heldFor(row) && row.turn_id !== first.turn_id, BOUND_MS)
          release()
        } else {
          release()
          await runner.waitFor('the helper ends', helperEnded, BOUND_MS)
          await runner.prompt(FOLLOW_UP, { id: followUp })
        }
        await runner.waitFor('the third turn ends', row => ended(row) && row.turn_id === rows.filter(opened)[2]?.turn_id, BOUND_MS)
        runner.end()
        return Promise.race([runner.exited, sleep(BOUND_MS).then(() => 'still running' as const)])
      },
      { argv: ['--allowed-tools', 'Crewmate'] },
    )
  } catch (error) {
    check(`${order}: the run reached its end`, false, `${String(error)} · rows ${spine(rows).join(', ')}`)
    return
  }
  const said = `rows: ${spine(rows).join(', ')} · answers: ${JSON.stringify(rows.filter(ended).map(row => row.answer))}`
  check(`${order}: the launching prompt's own turn ends with its outcome, though that outcome waited for the helper`, promptOutcome(rows, launch)?.answer === LAUNCHED, said)
  check(`${order}: the follow-up prompt's own turn ends with its outcome`, promptOutcome(rows, followUp)?.answer === MEANWHILE, said)
  check(`${order}: three turns ran and each has one outcome, written in the order the turns ran`, rows.filter(opened).length === 3 && rows.filter(ended).length === 3 && outcomesInTurnOrder(rows), said)
  check(`${order}: no outcome is written while the helper runs`, rows.some(helperEnded) && rows.findIndex(helperEnded) < rows.findIndex(ended), said)
  check(`${order}: the runner leaves with 0 when the host closes its end`, exit === 0, `exit ${String(exit)}`)
}

const CELL_WHERE = 'cellCallRowsOf in src/engine/rows/turn/messageRows.ts writes each call a cell makes as a tool_call row and a tool_result row under the Eval call, beside the turn\'s own rows and outside its count of open calls'

async function cell(): Promise<void> {
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'cell-rows-')))
  const small = join(project, 'small.txt')
  const long = join(project, 'long.txt')
  writeFileSync(small, 'old words\n')
  writeFileSync(long, `${Array.from({ length: 400 }, (_, i) => `line ${i + 1} of the long file, with words enough to fill it`).join('\n')}\n`)
  const edit = { file_path: small, old_string: 'old', new_string: 'new' }
  const code = `{ await read_file(${JSON.stringify(small)}); await tool.Edit(${JSON.stringify(edit)}); const text = await tool.Read({ file_path: ${JSON.stringify(long)} }); console.log('CELL-DONE', text.length) }`
  const asked: string[] = []
  let rows: Frame[] = []
  try {
    await withFixtureRunner(
      [{ kind: 'tool_use', id: 'the-cell', name: 'Eval', input: { language: 'js', code }, whenSaid: 'CELL-ROWS: run the cell.' }, { kind: 'text', text: 'CELL-ROWS-DONE', whenBody: 'the-cell' }, handoffTurn()],
      async runner => {
        rows = runner.rows
        runner.onAsk(params => {
          asked.push(`${params.tool_name} ${params.tool_use_id}`)
          return { outcome: 'allow' }
        })
        await runner.prompt('CELL-ROWS: run the cell.')
        await runner.waitFor('the turn of the cell ends', ended, BOUND_MS)
        runner.end()
        return Promise.race([runner.exited, sleep(BOUND_MS)])
      },
      { cwd: project },
    )
  } catch (error) {
    failures++
    console.log(`[FAIL] a cell: the run reached its end — ${String(error)} — ${CELL_WHERE}`)
    return
  } finally {
    removeScratch(project)
  }
  const held = (label: string, ok: boolean, detail: string): void => {
    if (!ok) failures++
    console.log(`[${ok ? 'PASS' : 'FAIL'}] a cell: ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${CELL_WHERE}`}`)
  }
  const calls = rows.filter(row => row.type === 'tool_call' || row.type === 'tool_result')
  const under = calls.filter(row => row.parent_call_id === 'the-cell')
  const spineOf = (list: Frame[]): string => list.map(row => `${row.type === 'tool_call' ? `${String(row.tool)} called` : `answered ${String(row.status)}`}${own(row) ? '' : ' under the cell'}`).join(', ')
  const paired = under.every((row, at) => (at % 2 === 0 ? row.type === 'tool_call' : row.type === 'tool_result' && row.call_id === under[at - 1]?.call_id))
  const edited = under.find(row => row.type === 'tool_call' && row.tool === 'Edit')
  const output = String(under.at(-1)?.output ?? '')
  held(
    "each of its three calls is a call row and a result row under the Eval call, in their order, between that call's own two rows",
    paired && spineOf(calls) === 'Eval called, Read called under the cell, answered ok under the cell, Edit called under the cell, answered ok under the cell, Read called under the cell, answered ok under the cell, answered ok',
    `rows: ${spineOf(calls)}`,
  )
  const begun = rows.filter(row => row.type === 'tool_start')
  held(
    'the row that says a call has begun names a call that has a call row, and stands under the Eval call when its call row does',
    begun.length === 4 && begun.every(row => calls.some(call => call.type === 'tool_call' && call.call_id === row.call_id && call.parent_call_id === row.parent_call_id)),
    `begun: ${begun.map(row => `${String(row.call_id)}${own(row) ? '' : ' under the cell'}`).join(', ')} · calls: ${calls.filter(row => row.type === 'tool_call').map(row => `${String(row.call_id)}${own(row) ? '' : ' under the cell'}`).join(', ')} — runToolUse in src/engine/tool-dispatch/toolExecution.ts names the Eval call when a cell's call begins, and the runner's tool_start row carries it (src/daemon/runner/boot/sourceRows.ts)`,
  )
  held("the turn's own rows hold one call, the Eval call, and no step is written for a call the cell made", calls.filter(row => own(row) && row.type === 'tool_call').length === 1 && !rows.some(row => row.type === 'step' && !own(row)), `rows: ${spineOf(calls)} · steps under a call: ${rows.filter(row => row.type === 'step' && !own(row)).length}`)
  held(
    "a call row carries the input the cell passed, whole, and a long result's row carries its first and last text around the mark a cut tool result carries",
    JSON.stringify(edited?.input) === JSON.stringify(edit) && output.startsWith('1\tline 1 of the long file') && /\[… [\d,]+ chars \(\d+ lines\) omitted \([\d,]+ of [\d,]+ shown\)\]/.test(output) && output.includes('line 400 of the long file') && output.length < 4_200,
    `input ${JSON.stringify(edited?.input)} · output of ${output.length} chars: ${output.slice(0, 80)} … ${output.slice(-160)}`,
  )
  held("the ask for the cell's edit names the call id its call row carries", edited !== undefined && asked.includes(`Edit ${String(edited.call_id)}`), `asked ${JSON.stringify(asked)} · the edit's row ${String(edited?.call_id)}`)
}

async function shellOnly(): Promise<void> {
  const first = 'Start one background command.'
  const next = 'Answer while it runs.'
  await withFixtureRunner(
    [
      { kind: 'tool_use', id: 'shell-only', name: 'Bash', input: { command: 'sleep 40.0177', description: 'one background command', run_in_background: true }, whenSaid: first },
      { kind: 'text', text: 'ANSWERED', whenSaid: next },
      { kind: 'text', text: 'STARTED', whenSaid: first },
    ],
    async runner => {
      await runner.prompt(first)
      const launch = await runner.waitFor('the launching turn ends', ended, BOUND_MS)
      await runner.prompt(next)
      const followUp = await runner.waitFor('the follow-up turn ends', row => ended(row) && row.turn_id !== launch.turn_id, BOUND_MS)
      const shell = runner.rows.find(row => row.type === 'task' && row.task_type === 'local_bash' && row.state === 'started')
      const running = shell !== undefined && !runner.rows.some(row => row.type === 'task' && row.task_id === shell.task_id && row.state === 'ended')
      check('both turns end while the shell still runs', running && launch.answer === 'STARTED' && followUp.answer === 'ANSWERED', spine(runner.rows).join(', '))
      runner.end()
      const code = await Promise.race([runner.exited, sleep(BOUND_MS).then(() => 'still running' as const)])
      const agents = runner.rows.filter(heldFor).map(row => row.agents)
      check('a background command is not a crewmate: neither turn reports waiting on an agent', agents.length === 0, `agents: ${JSON.stringify(agents)}`)
      check('the runner leaves with 0 when the host closes its end with a background command', code === 0, `exit ${code}`)
    },
    { argv: ['--allowed-tools', 'Bash(sleep *)'] },
  )
}

await drive('the follow-up ends first')
await drive('the helper ends first')
await shellOnly()
await cell()
console.log(`background crewmate outcomes: ${failures} failed`)
process.exit(failures ? 1 : 0)
