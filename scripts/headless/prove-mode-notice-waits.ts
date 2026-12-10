#!/usr/bin/env bun
import { withFixtureRunner } from '../lib/builtProduct.ts'
import type { FixtureApi, ScriptedTurn } from '../lib/fixtureApi.ts'
import type { HostedRunner } from '../lib/runnerHost.ts'

const WHERE = 'the notice is built by permissionModeChangedReminder in src/engine/posture/runtimePosture.ts, held by the watchMode step in src/daemon/runner/boot/watchMode.ts and taken at a turn\'s begin by runTurn in src/daemon/runner/runnerTurn.ts'
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 500)} — ${WHERE}`}`)
}
const told = (mode: string, from: string): string => `Permission mode for this run: ${mode} (changed by the operator from ${from} after boot`
const toldAny = 'changed by the operator'
const count = (text: string, needle: string): number => text.split(needle).length - 1
const requests = (api: FixtureApi): string[] => api.messageRequests().filter(request => !request.path.includes('count_tokens')).map(request => request.raw ?? JSON.stringify(request.body))
const idle = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const turnText = (turn: number): ScriptedTurn => ({ kind: 'text', text: `Turn ${turn} done.`, whenSaid: `Turn ${turn}.` })
async function turn(runner: HostedRunner, n: number): Promise<void> {
  await runner.prompt(`Turn ${n}.`)
  await runner.waitFor(`turn ${n} ends`, row => row.type === 'outcome' && row.turn === n, 60_000)
}
const setMode = (runner: HostedRunner, mode: string) => runner.request('session/set_mode', { mode })

try {
  await Promise.all([withFixtureRunner(
    [1, 2, 3, 4, 5].map(turnText),
    async (runner, api) => {
      await turn(runner, 1)
      const before = requests(api).length
      const rowsBefore = runner.rows.filter(row => row.type === 'mode').length
      await setMode(runner, 'implement')
      await idle(300)
      check('an operator\'s change writes a mode row at once', runner.rows.filter(row => row.type === 'mode').length === rowsBefore + 1 && (runner.rows.filter(row => row.type === 'mode').at(-1) as { mode?: string }).mode === 'implement', JSON.stringify(runner.rows.filter(row => row.type === 'mode')))
      check('and sends nothing to the model by itself, not even later', requests(api).length === before, `${requests(api).length - before} requests`)
      await turn(runner, 2)
      const second = requests(api).at(-1)!
      check('the next turn is told once: the mode that stands, from the mode last told', count(second, told('implement', 'default')) === 1 && count(second, toldAny) === 1, `${count(second, toldAny)} notices`)
      await turn(runner, 3)
      check('the turn after carries no new notice', count(requests(api).at(-1)!, toldAny) === 1, `${count(requests(api).at(-1)!, toldAny)} notices in the request`)
      for (const mode of ['flow', 'default', 'sovereign']) await setMode(runner, mode)
      await turn(runner, 4)
      const fourth = requests(api).at(-1)!
      check('several changes between two turns: one notice, of the last mode, from the mode last told', count(fourth, told('sovereign', 'implement')) === 1 && count(fourth, toldAny) === 2, `${count(fourth, toldAny)} notices`)
      await setMode(runner, 'flow')
      await setMode(runner, 'sovereign')
      await turn(runner, 5)
      check('a change and a change back: no notice', count(requests(api).at(-1)!, toldAny) === 2, `${count(requests(api).at(-1)!, toldAny)} notices`)
    },
    { argv: ['--allow-sovereign'] },
  ), withFixtureRunner(
    [turnText(1)],
    async (runner, api) => {
      await setMode(runner, 'implement')
      await turn(runner, 1)
      const first = requests(api)[0] ?? ''
      check('a change before the session\'s first turn is not told as a change', count(first, toldAny) === 0, `${count(first, toldAny)} notices`)
      check('that first turn states the mode that stands in its posture', first.includes('Permission mode for this run: implement.'), first.slice(0, 200))
    },
  )])
} catch (error) {
  check('the sessions ran to their end', false, String(error))
}
console.log(failures === 0 ? '\nPASS mode notice waits for a turn' : `\nFAIL mode notice: ${failures} failed`)
process.exit(failures ? 1 : 0)
