#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { once } from 'node:events'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { restsWithNothingDue } from '../../src/daemon/concourse-workers/windowHold.ts'
import { type HoldSeen, phoneHolds } from '../../src/daemon/phone-door/hold.ts'
import { standInTailscale } from '../lib/standInTailscale.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const HINT = 'what the phone holds is kept by src/daemon/phone-door/hold.ts, a machine the daemon’s keeper (src/daemon/run/phoneDoor.ts) hands its record, its reading of rest, its beat and its settling; restsWithNothingDue is in src/daemon/concourse-workers/windowHold.ts'

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${HINT}`}`)
}
const j = (value: unknown): string => JSON.stringify(value)

const CLOSES = ['a-command-runs', 'nothing-runs', 'no-word-in-time', 'a-turn-settles-meanwhile', 'a-live-session-whose-channel-is-closed', 'no-live-worker', 'the-last-holder-leaves-two-that-do-not-answer'] as const
type Close = (typeof CLOSES)[number]
const SWEEPS_THE_HOME: readonly Close[] = ['the-last-holder-leaves-two-that-do-not-answer']

async function theDoorClosesJustAfterATurnSettled(closes: readonly Close[]): Promise<void> {
  const { publishSessionFacts, readSessionFacts } = await import('../../src/engine/connector/seatProjections.ts')
  const { sessionFactsToWire } = await import('../../src/engine/connector/seatWire.ts')
  const { readSessionWorkers, updateConcourseWorkers } = await import('../../src/daemon/concourse-workers/store.ts')
  const { daemonDir } = await import('../../src/daemon/control/controlSocket.ts')
  const { completeFencedRetirement } = await import('../../src/daemon/concourse-workers/park.ts')
  const { thePhoneLetGo } = await import('../../src/daemon/run/owner.ts')
  const folder = join(process.env.MERCURY_CONFIG_DIR ?? '', 'work')
  mkdirSync(folder, { recursive: true })
  mkdirSync(daemonDir(), { recursive: true })
  const ended = spawnSync(process.execPath, ['-e', '']).pid
  const answered = { model: { effective: 'claude-opus-5-5', setting: null }, usage: { totalCostUSD: 0 }, identity: {}, skills: [], mcp: [], permissionMode: 'default', workspace: {}, queue: [] }
  const aCommandRuns = [{ kind: 'shell', id: 'b1', name: 'the command', status: 'running', startTime: 1 }]
  const says = (work: readonly object[]): unknown => sessionFactsToWire({ ...answered, work } as never)
  const closesOf = closes.map(async how => {
    const runner = (n: number): string => `concourse-${how}-w${n}`
    const named = (id: string): string => id.replace(`concourse-${how}-`, 'concourse-')
    const ours = (id: string): boolean => id.startsWith(`concourse-${how}-`)
    const children = new Map<string, ReturnType<typeof spawn>>()
    const exited: Promise<unknown>[] = []
    const workerPid = (short: string): number => {
      if (how === 'no-live-worker') return ended
      const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'ignore', 'ignore'] })
      children.set(short, child)
      exited.push(once(child, 'exit').then(() => completeFencedRetirement(short)))
      return child.pid!
    }
    const recordOf = (n: number): Record<string, unknown> & { runnerId: string; sessionId: string } => ({
      schema: 1,
      runnerId: runner(n),
      sessionId: `session-${how}-${n}`,
      workspaceId: folder,
      title: `Chat ${n}`,
      modelKey: 'claude-opus-5-5',
      spawnedAt: n,
      lastLiveAt: n,
      pid: workerPid(runner(n)),
      lastDeliveryAt: 1,
      lastTurnSettledAt: 2,
      activity: { state: 'idle', subagents: 0, description: 'idle', lastTurnAt: 2 },
    })
    const two = how === 'a-turn-settles-meanwhile' || how === 'the-last-holder-leaves-two-that-do-not-answer'
    const records = two ? [recordOf(1), recordOf(2)] : [recordOf(1)]
    updateConcourseWorkers(workers => {
      for (const record of records) workers[record.runnerId] = record as never
    })
    for (const record of records) publishSessionFacts({ schema: 1, sessionId: record.sessionId, atMs: Date.now(), ...answered, busy: false, work: [] } as never)
    const published = records.map(record => readSessionFacts(record.sessionId)).map(facts => (facts === null ? null : { busy: facts.busy, work: facts.work?.length }))
    const held = new Map<string, (told: unknown) => void>()
    const asked: string[] = []
    const killed: string[] = []
    const roster = {
      door: (short: string) =>
        how === 'no-live-worker'
          ? undefined
          : {
              closed: how === 'a-live-session-whose-channel-is-closed',
              request: (): Promise<unknown> => {
                asked.push(short)
                if (how === 'a-turn-settles-meanwhile' && short === runner(1)) return Promise.resolve(says(asked.filter(one => one === short).length === 1 ? [] : aCommandRuns))
                return new Promise(told => void held.set(short, told))
              },
            },
      kill: (short: string): boolean => {
        killed.push(short)
        return children.get(short)?.kill() ?? false
      },
    }
    const left: string[] = []
    const lastHolder = how === 'the-last-holder-leaves-two-that-do-not-answer'
    const daemon = { roster, planeServedByOther: lastHolder ? null : { pid: 1 }, persist: false, currentOwnerPid: ended, shuttingDown: false }
    const closing = thePhoneLetGo(daemon as never, { shutdown: signal => void left.push(signal) }, 'door-closed', lastHolder ? [records[0]!.sessionId] : records.map(record => record.sessionId))
    await new Promise<void>(turn => setImmediate(turn))
    const whileTheyAreAsked = { parked: Object.values(readSessionWorkers()).filter(record => ours(record.runnerId) && (record.parkedAt !== undefined || record.parkIntent !== undefined)).length, ended: killed.length }
    if (how === 'a-command-runs') held.get(runner(1))?.(says(aCommandRuns))
    if (how === 'nothing-runs') held.get(runner(1))?.(says([]))
    if (how === 'a-turn-settles-meanwhile') {
      updateConcourseWorkers(workers => {
        workers[runner(1)] = { ...workers[runner(1)]!, lastDeliveryAt: 3, lastTurnSettledAt: 4, effort: 'high' }
      })
      held.get(runner(2))?.(says([]))
    }
    const stopped = await closing.finally(async () => {
      for (const child of children.values()) if (!child.killed) child.kill()
      await Promise.all(exited)
    })
    const reasons = Object.fromEntries(Object.values(readSessionWorkers()).flatMap(record => (ours(record.runnerId) ? [[named(record.runnerId), record.parkedAt === undefined ? 'not parked' : (record.parkReason ?? null)]] : [])))
    return { how, told: { published, whileTheyAreAsked, asked: asked.map(named), ended: killed.map(named), atWork: stopped.atWork.map(record => named(record.runnerId)), unanswered: stopped.unanswered.map(record => named(record.runnerId)), reasons, left } }
  })
  for (const closed of await Promise.all(closesOf)) console.log(j(closed))
}

if (process.argv[2] === '--the-door-closes') {
  await theDoorClosesJustAfterATurnSettled(process.argv.slice(3) as Close[])
  process.exit(0)
}

function world() {
  const marks = new Map<string, number>()
  const toldToLetGo = new Map<string, 'door-closed' | 'unpaired'>()
  const living = new Set<number>()
  let releasesOfTheHome = 0
  let between: (() => void) | null = null
  const oneWordIsOut = (): void => {
    const run = between
    between = null
    run?.()
  }
  const settled: Array<{ by: number; why: string; sessions: string[] }> = []
  const daemon = (pid: number, settling: () => Promise<void> = async () => undefined) => {
    living.add(pid)
    const reads = new Map<string, HoldSeen>()
    const beating = new Set<() => void>()
    let turn: Promise<unknown> = Promise.resolve()
    const serially = <T>(run: () => Promise<T>): Promise<T> => {
      const next = turn.then(run, run)
      turn = next.catch(() => undefined)
      return next
    }
    const holds = phoneHolds({
      markAsOurs: (session, unlessHeldElsewhere, asOfRelease) => {
        if (asOfRelease !== releasesOfTheHome) return false
        const other = marks.get(session)
        if (unlessHeldElsewhere && other !== undefined && other !== pid && !toldToLetGo.has(session) && living.has(other)) return false
        marks.set(session, pid)
        toldToLetGo.delete(session)
        return true
      },
      unmark: session => {
        if (marks.get(session) !== pid) return
        marks.delete(session)
        toldToLetGo.delete(session)
      },
      seen: session => (marks.get(session) === pid ? (toldToLetGo.get(session) ?? reads.get(session) ?? 'works') : 'gone'),
      releasesOfTheHome: () => releasesOfTheHome,
      countRelease: async () => {
        releasesOfTheHome += 1
        oneWordIsOut()
      },
      tellTheOthers: why => {
        const theirs = [...marks].filter(([, holder]) => holder !== pid)
        for (const [session] of theirs) toldToLetGo.set(session, why)
        oneWordIsOut()
        return theirs.length
      },
      beat: look => {
        beating.add(look)
        return () => void beating.delete(look)
      },
      serially,
      settle: async (why, sessions) => {
        await settling()
        settled.push({ by: pid, why, sessions: [...sessions] })
        return { stopped: sessions.map(session => `stopped ${session}`), unanswered: [] }
      },
    })
    const looks = async (session: string, reading: HoldSeen, times: number): Promise<void> => {
      reads.set(session, reading)
      for (let n = 0; n < times; n++) await holds.look()
    }
    const beat = (): void => {
      for (const look of beating) look()
    }
    return { holds, looks, beats: () => beating.size, beat, serially }
  }
  return { marks, toldToLetGo, settled, daemon, betweenTheTwoWordsOfARelease: (run: () => void): void => void (between = run) }
}

console.log('a line said on a phone, from its mark to its rest')
{
  const { marks, settled, daemon } = world()
  const mac = daemon(11)
  const line = mac.holds.line('s')
  const before = { mark: marks.get('s'), beats: mac.beats() }
  line.taken()
  const taken = { mark: marks.get('s'), beats: mac.beats() }
  await mac.looks('s', 'works', 4)
  await mac.looks('s', 'rests', 2)
  const resting = { mark: marks.get('s'), beats: mac.beats(), settled: settled.length }
  await mac.looks('s', 'works', 1)
  await mac.looks('s', 'rests', 2)
  const again = { mark: marks.get('s'), settled: settled.length }
  await mac.looks('s', 'rests', 1)
  check(
    'the session is marked before the line is answered, with no beat yet; taken, one beat runs; it is let go as idle only at the third look in a row that finds it at rest, and then the mark is off and no beat runs',
    j(before) === j({ mark: 11, beats: 0 }) && j(taken) === j({ mark: 11, beats: 1 }) && j(resting) === j({ mark: 11, beats: 1, settled: 0 }) && j(again) === j({ mark: 11, settled: 0 }) && j(settled) === j([{ by: 11, why: 'idle', sessions: ['s'] }]) && !marks.has('s') && mac.beats() === 0,
    j({ before, taken, resting, again, settled, mark: marks.get('s'), beats: mac.beats() }),
  )
}
{
  const { marks, settled, daemon } = world()
  const mac = daemon(11)
  const dropped = mac.holds.line('s')
  dropped.dropped()
  const afterDrop = { mark: marks.get('s'), beats: mac.beats() }
  mac.holds.line('s').taken()
  const stopped = await mac.holds.release('unpaired')
  const afterUnpair = { mark: marks.get('s'), beats: mac.beats(), settled: [...settled] }
  const stoppedByNothing = await mac.holds.release('door-closed')
  check(
    'a line the daemon did not take leaves no mark; the last phone unpaired, what is held is let go at once with that reason, no beat runs, and the release hands back what the settling says it stopped; a release with nothing held is still settled, so a daemon nothing keeps may leave',
    j(afterDrop) === j({ beats: 0 }) && j(afterUnpair) === j({ beats: 0, settled: [{ by: 11, why: 'unpaired', sessions: ['s'] }] }) && j(stopped) === j({ stopped: ['stopped s'], unanswered: [], heldElsewhere: 0 }) && j(settled[1]) === j({ by: 11, why: 'door-closed', sessions: [] }) && j(stoppedByNothing) === j({ stopped: [], unanswered: [], heldElsewhere: 0 }),
    j({ afterDrop, afterUnpair, stopped, stoppedByNothing, settled }),
  )
}

console.log('the last phone unpaired while a session that came to rest is still being settled')
{
  const { marks, settled, daemon } = world()
  const turnOf = (): Promise<void> => new Promise(wake => setImmediate(wake))
  let settles = 0
  let goOn: () => void = () => undefined
  const firstSettleWaits = new Promise<void>(wake => {
    goOn = wake
  })
  const mac = daemon(11, () => (settles++ === 0 ? firstSettleWaits : Promise.resolve()))
  mac.holds.line('rested').taken()
  mac.holds.line('working').taken()
  await mac.looks('rested', 'rests', 2)
  mac.beat()
  await turnOf()
  const whileItSettles = { rested: marks.get('rested'), working: marks.get('working'), settled: settled.length }
  const unpaired = mac.serially(() => mac.holds.release('unpaired'))
  await turnOf()
  const unpairedMeanwhile = { working: marks.get('working'), settled: settled.length }
  goOn()
  const stopped = await unpaired
  check(
    'the unpairing waits its turn behind the settling in flight; then each session is let go once, the rested one as idle and the working one as unpaired, no mark is left and no beat runs',
    j(whileItSettles) === j({ working: 11, settled: 0 }) && j(unpairedMeanwhile) === j({ working: 11, settled: 0 }) && j(settled) === j([{ by: 11, why: 'idle', sessions: ['rested'] }, { by: 11, why: 'unpaired', sessions: ['working'] }]) && j(stopped) === j({ stopped: ['stopped working'], unanswered: [], heldElsewhere: 0 }) && marks.size === 0 && mac.beats() === 0,
    j({ whileItSettles, unpairedMeanwhile, settled, stopped, marks: [...marks], beats: mac.beats() }),
  )
}

console.log('a release while a line is still in flight')
{
  const { marks, settled, daemon } = world()
  const mac = daemon(11)
  const late = mac.holds.line('s')
  const begun = mac.holds.begin()
  await mac.holds.release('door-closed')
  const released = { mark: marks.get('s'), beats: mac.beats(), settled: [...settled] }
  late.taken()
  begun('t')
  const afterLate = { s: marks.get('s'), t: marks.get('t'), beats: mac.beats() }
  mac.holds.line('s').taken()
  mac.holds.begin()('t')
  check(
    'the session only marked for a line in flight is let go with the rest; that line’s late acceptance, and a chat begun under the released opening and named late, mark nothing and start no beat; a line and a beginning handed out after it hold as usual',
    j(released) === j({ beats: 0, settled: [{ by: 11, why: 'door-closed', sessions: ['s'] }] }) && j(afterLate) === j({ beats: 0 }) && marks.get('s') === 11 && marks.get('t') === 11 && mac.beats() === 1,
    j({ released, afterLate, s: marks.get('s'), t: marks.get('t'), beats: mac.beats() }),
  )
}

console.log('a second line into a session the phone already holds')
{
  const { marks, settled, daemon } = world()
  const mac = daemon(11)
  mac.holds.line('s').taken()
  await mac.looks('s', 'rests', 2)
  const second = mac.holds.line('s')
  await mac.looks('s', 'rests', 3)
  const inFlight = { mark: marks.get('s'), settled: settled.length, beats: mac.beats() }
  second.taken()
  await mac.looks('s', 'rests', 2)
  const afterTwo = { mark: marks.get('s'), settled: settled.length }
  await mac.looks('s', 'rests', 1)
  check(
    'while that line is in flight no look lets the session go, however long it has rested; taken, the mark stands and the count of resting looks starts again',
    j(inFlight) === j({ mark: 11, settled: 0, beats: 1 }) && j(afterTwo) === j({ mark: 11, settled: 0 }) && j(settled) === j([{ by: 11, why: 'idle', sessions: ['s'] }]),
    j({ inFlight, afterTwo, settled }),
  )
}
{
  const { marks, daemon } = world()
  const mac = daemon(11)
  const first = mac.holds.line('u')
  const other = mac.holds.line('u')
  first.dropped()
  const oneLeft = marks.get('u')
  other.dropped()
  check('of two lines in flight into a session nobody holds, the mark stays until the last of them is dropped, whichever wrote it', oneLeft === 11 && !marks.has('u') && mac.beats() === 0, j({ oneLeft, mark: marks.get('u') }))
}

console.log('two daemons of one home')
{
  const { marks, settled, daemon } = world()
  const earlier = daemon(11)
  const newer = daemon(22)
  earlier.holds.line('s').taken()
  const duplicate = newer.holds.line('s')
  const whileInFlight = marks.get('s')
  duplicate.dropped()
  await earlier.looks('s', 'works', 2)
  const kept = { mark: marks.get('s'), earlier: earlier.beats(), newer: newer.beats() }
  newer.holds.line('s').taken()
  await earlier.looks('s', 'works', 1)
  check(
    'a line the newer daemon hands over and drops leaves the earlier daemon’s hold as it was; a line it takes moves the hold to it, and the earlier daemon’s next look finds the hold gone and stops its beat without settling anything',
    whileInFlight === 11 && j(kept) === j({ mark: 11, earlier: 1, newer: 0 }) && marks.get('s') === 22 && earlier.beats() === 0 && newer.beats() === 1 && settled.length === 0,
    j({ whileInFlight, kept, mark: marks.get('s'), earlier: earlier.beats(), newer: newer.beats(), settled }),
  )
  await earlier.looks('s', 'door-closed', 1)
  await newer.looks('s', 'door-closed', 1)
  check('a hold marked to be let go by /phone off typed at another daemon is let go by the daemon that keeps it, with that reason', j(settled) === j([{ by: 22, why: 'door-closed', sessions: ['s'] }]) && !marks.has('s') && newer.beats() === 0, j({ settled, mark: marks.get('s') }))
}
for (const answered of ['between the count of the release and the word to the other daemons', 'after the door has been opened again'] as const) {
  const { marks, toldToLetGo, settled, daemon, betweenTheTwoWordsOfARelease } = world()
  const earlier = daemon(11)
  const newer = daemon(22)
  earlier.holds.line('held').taken()
  const intoTheHeld = earlier.holds.line('held')
  const intoTheUnheld = earlier.holds.line('only-marked')
  const begun = earlier.holds.begin()
  const theThreeAreAnswered = (): void => {
    intoTheHeld.taken()
    intoTheUnheld.taken()
    begun('named-late')
  }
  if (answered.startsWith('between')) betweenTheTwoWordsOfARelease(theThreeAreAnswered)
  const told = (await newer.holds.release('door-closed')).heldElsewhere
  newer.holds.line('after-the-reopening').taken()
  if (answered.startsWith('after')) theThreeAreAnswered()
  const answeredLate = { held: marks.get('held'), told: toldToLetGo.get('held'), onlyMarked: marks.get('only-marked'), namedLate: marks.get('named-late'), settled: settled.filter(one => one.by === 11).length }
  await earlier.looks('held', 'works', 1)
  check(
    `/phone off typed at the newer daemon while the earlier one has a line out into a session it holds, one into a session it only marked, and a chat being begun, the three answered ${answered}: none of them holds anything, the word to let go is not written over, the mark that was only for the line is taken off, and the earlier daemon’s next look lets the held session go as the door’s closing, its beat stopped; what the newer daemon holds since the reopening stands`,
    j(answeredLate) === j({ held: 11, told: 'door-closed', settled: 0 }) && told === (answered.startsWith('between') ? 1 : 2) && j(settled.filter(one => one.by === 11)) === j([{ by: 11, why: 'door-closed', sessions: ['held'] }]) && !marks.has('held') && earlier.beats() === 0 && marks.get('after-the-reopening') === 22 && newer.beats() === 1,
    j({ answeredLate, told, settled, marks: [...marks], earlier: earlier.beats(), newer: newer.beats() }),
  )
}
{
  const { marks, daemon } = world()
  const mac = daemon(11)
  mac.holds.line('s').taken()
  mac.holds.end()
  const late = mac.holds.line('t')
  late.taken()
  check('a daemon that is leaving stops its beat and marks nothing more', mac.beats() === 0 && !marks.has('t'), j({ beats: mac.beats(), t: marks.get('t') }))
}

console.log('at rest with nothing due')
{
  type Rec = Parameters<typeof restsWithNothingDue>[0]
  type Facts = NonNullable<Parameters<typeof restsWithNothingDue>[1]>
  const rec = { lastDeliveryAt: 1, lastTurnSettledAt: 2, activity: { state: 'idle' } } as Rec
  const facts = { busy: false, queue: [], work: [], notices: [] } as unknown as Facts
  const rests = (over: { rec?: object; facts?: object | null; asks?: number }): boolean =>
    restsWithNothingDue({ ...rec, ...over.rec } as Rec, over.facts === null ? null : ({ ...facts, ...over.facts } as Facts), over.asks ?? 0)
  const keeps: Record<string, boolean> = {
    'a turn in flight': rests({ rec: { lastDeliveryAt: 3 } }),
    'an activity that is not idle': rests({ rec: { activity: { state: 'working' } } }),
    'a schedule': rests({ rec: { schedules: [{}] } }),
    'a held fire': rests({ rec: { heldFires: [{}] } }),
    'an ask that stands': rests({ asks: 1 }),
    'no published facts': rests({ facts: null }),
    'a busy session': rests({ facts: { busy: true } }),
    'a queued line': rests({ facts: { queue: [{}] } }),
    'work that runs': rests({ facts: { work: [{ status: 'running' }] } }),
    'work that waits to run': rests({ facts: { work: [{ status: 'pending' }] } }),
    'an unread notice': rests({ facts: { notices: [{ state: 'unread' }] } }),
    'a notice it was nudged about': rests({ facts: { notices: [{ state: 'nudged' }] } }),
  }
  const atRest = { nothing: rests({}), 'work that has ended': rests({ facts: { work: [{ status: 'completed' }] } }), 'a notice it has taken': rests({ facts: { notices: [{ state: 'consumed' }] } }) }
  check(
    'a session rests when nothing runs and nothing is due, and each of these alone keeps it from rest: a turn in flight, an activity that is not idle, a schedule, a held fire, an ask, missing facts, a busy session, a queued line, work that runs or waits to run, a notice unread or nudged',
    Object.values(keeps).every(resting => !resting) && Object.values(atRest).every(resting => resting),
    j({ keeps, atRest }),
  )
}

console.log('the door closes in the moment after a turn settles: the facts last published say nothing runs, and the session itself is asked')
{
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'phone-door-hold-')))
  const closed = async (closes: readonly Close[], name: string): Promise<Array<readonly [Close, string]>> => {
    const home = join(scratch, name)
    mkdirSync(home, { recursive: true })
    const child = spawn(process.execPath, [import.meta.path, '--the-door-closes', ...closes], { env: { PATH: process.env.PATH, HOME: home, TMPDIR: process.env.TMPDIR, MERCURY_CONFIG_DIR: home, ...standInTailscale(home).env }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.setEncoding('utf8').on('data', text => (out += text))
    child.stderr.setEncoding('utf8').on('data', text => (err += text))
    const limit = setTimeout(() => child.kill('SIGKILL'), 60_000)
    const status = await new Promise<number | null>(done => child.on('close', done))
    clearTimeout(limit)
    if (status !== 0) return closes.map(how => [how, `exit ${status}: ${err.slice(-800)}`] as const)
    const lines = out.trim().split('\n').flatMap(line => (line.startsWith('{"how":') ? [JSON.parse(line) as { how: Close; told: unknown }] : []))
    return closes.map(how => [how, j(lines.find(line => line.how === how)?.told ?? null)] as const)
  }
  const homes = [CLOSES.filter(how => !SWEEPS_THE_HOME.includes(how)), SWEEPS_THE_HOME]
  const told = Object.fromEntries((await Promise.all(homes.map((closes, n) => closed(closes, `home-${n + 1}`)))).flat()) as Record<Close, string>
  removeScratch(scratch)
  const STALE = { busy: false, work: 0 }
  const NONE_YET = { parked: 0, ended: 0 }
  const BY_THE_DOOR = 'stopped: phone’s door closed'
  const one = { published: [STALE], whileTheyAreAsked: NONE_YET, asked: ['concourse-w1'], ended: ['concourse-w1'] }
  check(
    'the turn has settled and the facts published at its edge are the session’s answer from before its command began; /phone off arrives then: nothing is parked while the session is asked, and when it answers that a command runs the chat is stopped as work, named, its record reading that the phone’s door closed',
    told['a-command-runs'] === j({ ...one, atWork: ['concourse-w1'], unanswered: [], reasons: { 'concourse-w1': BY_THE_DOOR }, left: [] }),
    told['a-command-runs'],
  )
  check('when the session answers that nothing runs it is parked without a word, as a session at rest is', told['nothing-runs'] === j({ ...one, atWork: [], unanswered: [], reasons: { 'concourse-w1': null }, left: [] }), told['nothing-runs'])
  check(
    'when the session does not answer in time it is stopped all the same, and said to have been stopped without knowing whether work was running: never in silence',
    told['no-word-in-time'] === j({ ...one, atWork: [], unanswered: ['concourse-w1'], reasons: { 'concourse-w1': BY_THE_DOOR }, left: [] }),
    told['no-word-in-time'],
  )
  check(
    'an answer establishes that nothing runs only for the settlement it was taken after: of two sessions asked at once, the first answers nothing and the second’s answer is held; the first settles a turn anew meanwhile; the second answers; the first is asked again, says a command runs, and is stopped as work, the second parked without a word',
    told['a-turn-settles-meanwhile'] ===
      j({ published: [STALE, STALE], whileTheyAreAsked: NONE_YET, asked: ['concourse-w1', 'concourse-w2', 'concourse-w1'], ended: ['concourse-w1', 'concourse-w2'], atWork: ['concourse-w1'], unanswered: [], reasons: { 'concourse-w1': BY_THE_DOOR, 'concourse-w2': null }, left: [] }),
    told['a-turn-settles-meanwhile'],
  )
  check(
    'a live session whose channel is closed cannot say, so it is stopped and said to have been stopped without knowing; a session with no live worker has nothing to stop and is parked without a word',
    told['a-live-session-whose-channel-is-closed'] === j({ published: [STALE], whileTheyAreAsked: { parked: 1, ended: 1 }, asked: [], ended: ['concourse-w1'], atWork: [], unanswered: ['concourse-w1'], reasons: { 'concourse-w1': BY_THE_DOOR }, left: [] }) &&
      told['no-live-worker'] === j({ published: [STALE], whileTheyAreAsked: { parked: 1, ended: 1 }, asked: [], ended: ['concourse-w1'], atWork: [], unanswered: [], reasons: { 'concourse-w1': null }, left: [] }),
    j([told['a-live-session-whose-channel-is-closed'], told['no-live-worker']]),
  )
  check(
    'the bound on asking is one for the whole close: the last holder lets go of a session that does not answer, and with no window left the sweep of everything else finds another that would not either; the first is waited for, the second is not asked at all, both are stopped and said to be so without knowing, and the daemon leaves once',
    told['the-last-holder-leaves-two-that-do-not-answer'] ===
      j({ published: [STALE, STALE], whileTheyAreAsked: NONE_YET, asked: ['concourse-w1'], ended: ['concourse-w1', 'concourse-w2'], atWork: [], unanswered: ['concourse-w1', 'concourse-w2'], reasons: { 'concourse-w1': BY_THE_DOOR, 'concourse-w2': BY_THE_DOOR }, left: ['phone-door-closed'] }),
    told['the-last-holder-leaves-two-that-do-not-answer'],
  )
}

console.log(failures === 0 ? '\nprove-phone-door-hold: ALL LAWS HOLD' : `\nprove-phone-door-hold: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
