#!/usr/bin/env bun
import { existsSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { builtWorld, withFixtureRunner } from '../lib/builtProduct.ts'
import { handoffTurn, type FixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import type { HostedRunner } from '../lib/runnerHost.ts'
import type { Frame } from '../lib/rows.ts'

const WHERE = "nextDue in src/daemon/runner/turnDriver.ts holds a queue of only notices for the settle window unless every one is a task's end notice and completionOwed of src/daemon/runner/runnerDriver.ts says nothing is running or still owes its notice; the mark is written by endNoticeOf in src/engine/command-queue/commandQueue.ts alone, from the debt a command (shellTask.ts) or a crewmate (crewmateLifecycle.ts) owes until its notice is queued"
const LONG_HOLD_MS = 20_000
const SHORT_HOLD_MS = 3_000
const AT_ONCE_MS = LONG_HOLD_MS / 2
const HOLD_SLACK_MS = 500
const BOUND_MS = 60_000
const OPEN = 'LONE-COMPLETION: start the background work.'

let failures = 0
let checks = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${WHERE}`}`)
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

async function until(cond: () => boolean, ms = BOUND_MS): Promise<boolean> {
  for (const deadline = Date.now() + ms; Date.now() < deadline; ) {
    if (cond()) return true
    await sleep(5)
  }
  return cond()
}

type Watch = {
  api: FixtureApi
  count(): number
  firstWith(mark: string): number
  arrivedAt(index: number): Promise<number>
  body(index: number): string
}

async function drive<T>(holdMs: number, turns: ScriptedTurn[], use: (runner: HostedRunner, watch: Watch, cwd: string) => Promise<T>, argv: string[] = []): Promise<T> {
  const world = builtWorld()
  return withFixtureRunner(
    [...turns, handoffTurn()],
    async (runner, api) => {
      const arrived: number[] = []
      const bodies = (): string[] => api.messageRequests().filter(request => !request.path.includes('count_tokens')).map(request => request.raw)
      const sample = (): void => {
        for (let seen = bodies().length; arrived.length < seen; ) arrived.push(Date.now())
      }
      const sampler = setInterval(sample, 5)
      try {
        return await use(
          runner,
          {
            api,
            count: () => bodies().length,
            firstWith: mark => bodies().findIndex(body => body.includes(mark)),
            arrivedAt: async index => {
              await until(() => arrived[index] !== undefined, 1_000)
              return arrived[index] ?? Number.NaN
            },
            body: index => bodies()[index] ?? '',
          },
          world.cwd,
        )
      } finally {
        clearInterval(sampler)
      }
    },
    { argv: ['--mode', 'sovereign', ...argv], env: { MERCURY_SETTLE_WINDOW_MS: String(holdMs), MERCURY_DESKTOP_DRIVER: 'none' }, world },
  )
}

const own = (row: Frame): boolean => row.parent_call_id === undefined
const turnEnded = (row: Frame): boolean => own(row) && row.type === 'outcome'
const waitsOnHelper = (row: Frame): boolean => own(row) && row.type === 'turn' && row.state === 'waiting' && Number(row.agents) > 0

type Job = { name: string; exit?: number }
const wordOf = (job: Job): string => `${job.name.toUpperCase()}-ENDED`
const heldCommand = (name: string, then: string): string => `until [ -f go-${name} ]; do sleep 1; done; ${then}`
const commandOf = (job: Job): string => heldCommand(job.name, `echo x > ${job.name}.ended; echo ${job.name.toUpperCase()}-"EN"DED${job.exit === undefined ? '' : `; exit ${job.exit}`}`)
const launchOf = (jobs: Job[]): ScriptedTurn[] => [
  { kind: 'paced_tool_use', preDeltas: ['.'], gapMs: 1, tools: jobs.map(job => ({ name: 'Bash', id: `launch-${job.name}`, input: { command: commandOf(job), description: `job ${job.name}`, run_in_background: true } })), whenSaid: OPEN },
  ...jobs.map(job => ({ kind: 'text', text: `HEARD-${job.name}`, whenBody: wordOf(job) }) as ScriptedTurn),
  { kind: 'text', text: 'STARTED', whenBody: `launch-${jobs.at(-1)!.name}` },
]

const letGo = (cwd: string, name: string): void => writeFileSync(join(cwd, `go-${name}`), '')

async function endOf(cwd: string, job: Job): Promise<number> {
  const file = join(cwd, `${job.name}.ended`)
  await until(() => existsSync(file))
  return Math.round(statSync(file).mtimeMs)
}

async function letEnd(cwd: string, groups: Job[][]): Promise<number[]> {
  const ends: number[] = []
  for (const [at, group] of groups.entries()) {
    if (at > 0) await sleep(HOLD_SLACK_MS)
    for (const job of group) letGo(cwd, job.name)
    for (const job of group) ends.push(await endOf(cwd, job))
  }
  return ends
}

type Told = { before: number; turnEndedAt: number; ends: number[]; requests: number[]; arrivals: number[]; bodies: string[] }

async function commands(holdMs: number, jobs: Job[], groups: Job[][], between?: (runner: HostedRunner) => Promise<void>): Promise<Told | null> {
  const ended = groups.flat()
  try {
    return await drive(holdMs, launchOf(jobs), async (runner, watch, cwd) => {
      await runner.prompt(OPEN)
      await runner.waitFor('the launching turn ends', turnEnded, BOUND_MS)
      const before = watch.count()
      const turnEndedAt = Date.now()
      if (between !== undefined) await between(runner)
      const ends = await letEnd(cwd, groups)
      await until(() => ended.every(job => watch.firstWith(wordOf(job)) >= 0))
      const requests = ended.map(job => watch.firstWith(wordOf(job)))
      const arrivals = await Promise.all(requests.map(index => watch.arrivedAt(index)))
      return { before, turnEndedAt, ends, requests, arrivals, bodies: requests.map(index => watch.body(index)) }
    })
  } catch (error) {
    check(`${jobs.map(job => job.name).join(', ')}: the run reached its end`, false, String(error))
    return null
  }
}

const afterTheTurn = (told: Told): boolean => told.requests.every(index => index >= told.before)
const afterLast = (told: Told): number => Math.max(...told.arrivals) - Math.max(...told.ends)
const said = (told: Told): string => `${told.before} requests when the launching turn ended · ends ${told.ends.map(end => end - told.turnEndedAt).join(', ')} ms after it · requests ${told.requests.join(', ')} · arrivals ${told.arrivals.map(arrival => arrival - told.turnEndedAt).join(', ')} ms`

{
  const alpha: Job = { name: 'alpha' }
  const told = await commands(LONG_HOLD_MS, [alpha], [[alpha]])
  if (told !== null) {
    check(`one background command that succeeds, ending between turns with nothing else running: its end notice starts its turn at once, inside a hold lengthened to ${LONG_HOLD_MS} ms`, afterTheTurn(told) && told.requests[0]! >= 0 && afterLast(told) < AT_ONCE_MS, said(told))
    console.log(`     the notice reached the model ${afterLast(told)} ms after the command's last write`)
  }
}

{
  const alpha: Job = { name: 'alpha', exit: 3 }
  const told = await commands(LONG_HOLD_MS, [alpha], [[alpha]])
  if (told !== null) {
    check('one background command that fails (exit 3), ending between turns with nothing else running: its end notice starts its turn at once', afterTheTurn(told) && told.requests[0]! >= 0 && afterLast(told) < AT_ONCE_MS, said(told))
    check('…and the notice says the command ended with exit code 3', told.bodies[0]!.includes('(exit code 3)'), told.bodies[0]!.slice(-600))
    console.log(`     the notice reached the model ${afterLast(told)} ms after the command's last write`)
  }
}

{
  const alpha: Job = { name: 'alpha' }
  const beta: Job = { name: 'beta', exit: 2 }
  const told = await commands(LONG_HOLD_MS, [alpha, beta], [[alpha], [beta]])
  if (told !== null) {
    check('two background commands, the second ending after the first one\'s notice is held, one of them failing: one request carries both end notices', afterTheTurn(told) && told.requests[0]! >= 0 && told.requests[0] === told.requests[1], said(told))
    check('…and that request goes when the second one lands, not when the hold runs out', afterLast(told) < AT_ONCE_MS, said(told))
    console.log(`     both notices reached the model ${afterLast(told)} ms after the second command's last write`)
  }
}

{
  const alpha: Job = { name: 'alpha' }
  const beta: Job = { name: 'beta', exit: 1 }
  const gamma: Job = { name: 'gamma' }
  const orders: [string, Job[][]][] = [
    ['all three together', [[alpha, beta, gamma]]],
    ['one by one in launch order', [[alpha], [beta], [gamma]]],
    ['one by one in reverse order', [[gamma], [beta], [alpha]]],
    ['the middle one, then the other two together', [[beta], [alpha, gamma]]],
    ['the first two together, then the last', [[alpha, beta], [gamma]]],
    ['the last two together, then the first', [[beta, gamma], [alpha]]],
  ]
  for (const [order, groups] of orders) {
    const told = await commands(LONG_HOLD_MS, [alpha, beta, gamma], groups)
    if (told !== null) {
      check(`three background commands ending ${order}: one request carries all three end notices and goes when the last one lands`, afterTheTurn(told) && told.requests[0]! >= 0 && new Set(told.requests).size === 1 && afterLast(told) < AT_ONCE_MS, said(told))
    }
  }
}

{
  const alpha: Job = { name: 'alpha' }
  const beta: Job = { name: 'beta' }
  const told = await commands(SHORT_HOLD_MS, [alpha, beta], [[alpha]])
  if (told !== null) {
    const waited = told.arrivals[0]! - told.ends[0]!
    check(`a command that ends while another still runs: its end notice waits out the hold (${SHORT_HOLD_MS} ms), as before`, afterTheTurn(told) && told.requests[0]! >= 0 && waited >= SHORT_HOLD_MS - HOLD_SLACK_MS, `${waited} ms · ${said(told)}`)
    check('…and then goes without the one still running', !told.bodies[0]!.includes(wordOf(beta)), told.bodies[0]!.slice(-600))
  }
}

{
  const alpha: Job = { name: 'alpha' }
  let accepted = false
  const told = await commands(SHORT_HOLD_MS, [alpha], [[alpha]], async runner => {
    accepted = (await runner.request('queue/add', { type: 'outside-report', content: 'LONE-COMPLETION-OUTSIDE-REPORT', sender: 'the proof' }, 10_000)).accepted
  })
  if (told !== null) {
    const waited = told.arrivals[0]! - told.ends[0]!
    check('a command that ends beside a queued notice that is no task end (an outside report): the queue takes the report', accepted)
    check(`…and the end notice waits out the hold (${SHORT_HOLD_MS} ms), as before`, afterTheTurn(told) && told.requests[0]! >= 0 && waited >= SHORT_HOLD_MS - HOLD_SLACK_MS, `${waited} ms · ${said(told)}`)
  }
}

{
  const WORDS = 'LONE-COMPLETION: these words were sent while a completion waited.'
  const alpha: Job = { name: 'alpha' }
  const beta: Job = { name: 'beta' }
  const [launch, ...rest] = launchOf([alpha, beta])
  try {
    const told = await drive(LONG_HOLD_MS, [launch!, { kind: 'text', text: 'ANSWERED', whenSaid: WORDS }, ...rest], async (runner, watch, cwd) => {
      await runner.prompt(OPEN)
      await runner.waitFor('the launching turn ends', turnEnded, BOUND_MS)
      await letEnd(cwd, [[alpha]])
      await sleep(HOLD_SLACK_MS)
      const sent = Date.now()
      await runner.prompt(WORDS)
      await until(() => watch.firstWith(wordOf(alpha)) >= 0)
      const words = watch.firstWith(WORDS)
      const notice = watch.firstWith(wordOf(alpha))
      return { words, notice, wordsAfter: (await watch.arrivedAt(words)) - sent, noticeAfter: (await watch.arrivedAt(notice)) - sent }
    })
    const seen = `request of the words ${told.words}, ${told.wordsAfter} ms after they were sent · request of the notice ${told.notice}, ${told.noticeAfter} ms`
    check('words sent while an end notice is held go first: their turn starts at once, and no request carries the notice before theirs', told.words >= 0 && told.wordsAfter < AT_ONCE_MS && told.notice >= told.words, seen)
    check('…and the held notice follows that turn without waiting out the hold', told.notice >= 0 && told.noticeAfter < AT_ONCE_MS, seen)
  } catch (error) {
    check('words sent while an end notice is held: the run reached its end', false, String(error))
  }
}

const LAUNCH = 'LONE-COMPLETION: launch the helper in the background.'

async function crewmate(label: string, brief: string, helper: (letHelperEnd: Promise<void>) => ScriptedTurn[], mark: string, endedAt: (watch: Watch) => Promise<number>): Promise<void> {
  let open = (): void => {}
  const letHelperEnd = new Promise<void>(resolve => {
    open = resolve
  })
  const turns: ScriptedTurn[] = [
    { kind: 'tool_use', id: 'launch-helper', name: 'Crewmate', input: { description: 'the helper', prompt: brief, crewmate_type: 'mercury-crew', run_in_background: true }, whenSaid: LAUNCH },
    ...helper(letHelperEnd),
    { kind: 'text', text: 'HEARD-THE-HELPER', whenBody: mark },
    { kind: 'text', text: 'LAUNCHED', whenBody: 'launch-helper' },
  ]
  try {
    const told = await drive(
      LONG_HOLD_MS,
      turns,
      async (runner, watch, cwd) => {
        await runner.prompt(LAUNCH)
        await runner.waitFor('the launching turn has ended and waits on its helper', waitsOnHelper, BOUND_MS)
        const before = watch.count()
        open()
        letGo(cwd, 'helper')
        await until(() => watch.firstWith(mark) >= 0)
        const request = watch.firstWith(mark)
        return { before, request, after: (await watch.arrivedAt(request)) - (await endedAt(watch)) }
      },
      ['--allowed-tools', 'Crewmate'],
    )
    check(`${label}, ending between turns with nothing else running: its end notice starts the lead's turn at once`, told.request >= told.before && told.after < AT_ONCE_MS, `${told.before} requests when the lead began to wait on its helper · request ${told.request}, ${told.after} ms after the crewmate's last answer`)
    console.log(`     the notice reached the lead ${told.after} ms after the crewmate's last answer`)
  } catch (error) {
    check(`${label}: the run reached its end`, false, String(error))
  }
}

const REPORT = 'LONE-COMPLETION-HELPER-REPORT'
const FINISHING = 'LONE-COMPLETION-HELPER: report back.'
await crewmate(
  'one background crewmate that finishes',
  FINISHING,
  letHelperEnd => [{ kind: 'paced', deltas: [REPORT], gapMs: 1, gate: letHelperEnd, whenSaid: FINISHING }],
  REPORT,
  async watch => watch.api.pacedEmits.find(emit => emit.text === REPORT)?.at ?? Number.NaN,
)

const REFUSAL = 'LONE-COMPLETION-HELPER-REFUSED'
const FAILING = 'LONE-COMPLETION-FAILING-HELPER: report back.'
const RELEASED = 'HELPER-RELEASED'
await crewmate(
  'one background crewmate whose request the provider refuses',
  FAILING,
  () => [
    { kind: 'tool_use', id: 'helper-waits', name: 'Bash', input: { command: heldCommand('helper', 'echo HELPER-"RE"LEASED') }, whenSaid: FAILING },
    { kind: 'error', status: 400, errorType: 'invalid_request_error', message: REFUSAL, whenBody: RELEASED },
  ],
  '<status>failed</status>',
  watch => watch.arrivedAt(watch.firstWith(RELEASED)),
)

console.log(`\n${checks} checks, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
