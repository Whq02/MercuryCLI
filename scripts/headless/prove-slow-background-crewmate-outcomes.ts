#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { handoffTurn, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { promptOutcome, type Frame } from '../lib/rows.ts'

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
  const ran = rows.filter(opened).map(row => row.turn_id)
  check(`${order}: three turns ran and each has one outcome, written in the order the turns ran`, ran.length === 3 && rows.filter(ended).map(row => row.turn_id).join() === ran.join(), said)
  check(`${order}: no outcome is written while the helper runs`, rows.some(helperEnded) && rows.findIndex(helperEnded) < rows.findIndex(ended), said)
  check(`${order}: the runner leaves with 0 when the host closes its end`, exit === 0, `exit ${String(exit)}`)
}

await drive('the follow-up ends first')
await drive('the helper ends first')
console.log(`background crewmate outcomes: ${failures} failed`)
process.exit(failures ? 1 : 0)
