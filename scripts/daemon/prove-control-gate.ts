#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { noteProofSkip } from '../lib/captureDriver.ts'
import { GATE_HINT, NODE, SESSION, ask, askFromChild, askFromUnder, frameOf, passedTheGate, startGateDaemon, stopGateDaemon, type GateDaemon, type Reply } from '../lib/controlGateDaemon.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const NO_SUCH_SCENE_ON_WINDOWS = 'its scene is a session the home knows by a record on disk alone, whose child asks the daemon. On Windows a file places no process; a process job of the home that holds the caller does, and every session there holds one. So the scene cannot be made there, and the child stands outside every session. On Windows the claim is held by scripts/daemon/prove-slow-control-gate-home.ts, with real sessions, and by the first three checks of scripts/switchboard/prove-slow-control-door.ts'

const NO_PROCESS_HAS = 4_200_000
const PLACED_BY_A_RECORD_OFF_WINDOWS = 'its four rows among the 5,000 records place a process by a record on disk: a tool shell’s record by the process group the shell leads, and a session’s record by its child. On Windows a file places no process and there are no process groups; the process job of the session holds every process its shells start. The timing row above runs there and holds the job road’s cost'
const HISTORY_COSTS_AT_MOST_MS = 5
const OPERATOR_OPS = ['shutdown', 'dispatch', 'reply', 'kill', 'reconfigure', 'sessionAdmit', 'concourseAdmit', 'concourseWithdraw', 'concourseWarm', 'sessionDispatch', 'concourseDispatch', 'sessionFileRestore', 'sessionRewind', 'sessionRelease', 'concourseRelease', 'restart-when-idle', 'processSweep', 'screen-presence']
const KEYHOLDER_OPS = ['list', 'has', 'status', 'sessionList', 'concourseList', 'signIns', 'extensionsChanged', 'process-session']
const OPERATOR_ACTIONS = ['answer-permission', 'answer-cloud-seat', 'set-permission-mode', 'grant-workflows', 'revoke-workflows', 'set-spawn-switch', 'send-now', 'board-post', 'set-model', 'set-effort', 'set-kit', 'set-schedule', 'set-title', 'focus', 'blur', 'pause', 'resume', 'attach', 'detach', 'park', 'park-all', 'window-leaves', 'stop', 'interrupt', 'stop-agent', 'resume-agent', 'withdraw-send', 'background-shell', 'pause-gate', 'screen-companion', 'mcp-action']
const KEYHOLDER_ACTIONS = ['session-facts', 'mcp-tools']
const UNADVERTISED_ACTIONS = ['mcp-action', 'mcp-tools']

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${GATE_HINT}`}`)
}

const refusedAsInside = (reply: Reply): boolean => reply.ok === false && reply.code === 'EOPERATOR' && /acts for the operator, so the daemon did not take it: process \d+ cannot be the operator — it runs under Mercury session \d+\. Do it at the session’s screen, or from a terminal of your own outside any Mercury session/.test(reply.error ?? '')

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'control-gate-')))
let plain: GateDaemon | undefined
try {
  plain = await startGateDaemon(join(scratch, 'plain'))
  mkdirSync(join(plain.home, 'sessions'), { recursive: true, mode: 0o700 })
  writeFileSync(join(plain.home, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: SESSION, cwd: plain.cwd, startedAt: Date.now(), kind: 'interactive' }), { mode: 0o600 })

  if (process.platform === 'win32') {
    noteProofSkip('control-gate', NO_SUCH_SCENE_ON_WINDOWS)
  } else {
    const reads = [...KEYHOLDER_OPS.map(op => frameOf(plain!, op)), ...KEYHOLDER_ACTIONS.map(action => frameOf(plain!, 'sessionControl', action)), { ...frameOf(plain, 'processSweep'), action: 'facts' }]
    const replies = askFromChild(plain.sock, [...OPERATOR_OPS.map(op => frameOf(plain!, op)), ...OPERATOR_ACTIONS.map(action => frameOf(plain!, 'sessionControl', action)), ...reads])
    const insideOps = replies.slice(0, OPERATOR_OPS.length)
    const insideActions = replies.slice(OPERATOR_OPS.length, OPERATOR_OPS.length + OPERATOR_ACTIONS.length)
    const insideReads = replies.slice(OPERATOR_OPS.length + OPERATOR_ACTIONS.length)
    const leakedOps = OPERATOR_OPS.filter((_, at) => !refusedAsInside(insideOps[at]!))
    check(`a child of a recorded session is refused every one of the ${OPERATOR_OPS.length} operator ops, its own written pid fields notwithstanding`, leakedOps.length === 0, leakedOps.map(op => `${op}: ${JSON.stringify(insideOps[OPERATOR_OPS.indexOf(op)])}`).join(' | '))
    const leakedActions = OPERATOR_ACTIONS.filter((_, at) => !refusedAsInside(insideActions[at]!))
    check(`a child of a recorded session is refused every one of the ${OPERATOR_ACTIONS.length} operator session-control actions`, leakedActions.length === 0, leakedActions.map(action => `${action}: ${JSON.stringify(insideActions[OPERATOR_ACTIONS.indexOf(action)])}`).join(' | '))
    check('the same child still reads: every keyholder op and action passes the gate, processSweep facts among them', insideReads.length === reads.length && insideReads.every(passedTheGate), JSON.stringify(insideReads))

    unlinkSync(join(plain.home, 'sessions', `${process.pid}.json`))
    const gate = plain
    const verbs = [frameOf(gate, 'sessionControl', 'answer-permission'), { ...frameOf(gate, 'sessionControl', 'set-title'), title: 'x' }]
    const profileTwo = `${gate.home}2`
    const elsewhere = join(scratch, 'elsewhere', 'home')
    const listed = (ids: number[]): void => writeFileSync(join(gate.home, 'profiles.json'), JSON.stringify({ profiles: ids.map(id => ({ id })) }))
    const recordedIn = (home: string) => (pid: number): void => {
      mkdirSync(join(home, 'sessions'), { recursive: true, mode: 0o700 })
      writeFileSync(join(home, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: SESSION, cwd: gate.cwd, startedAt: Date.now(), kind: 'interactive' }), { mode: 0o600 })
    }
    const underARecordOf = (home: string, at: string): Promise<Reply[]> => askFromUnder(join(scratch, at), gate.sock, verbs, { name: 'holder.mjs', words: [], env: {} }, recordedIn(home))
    listed([2, 3])
    const ofProfileTwo = await underARecordOf(profileTwo, 'family')
    check('with profiles 2 and 3 listed after the daemon started, and profile 3’s home not on disk, a child of a session that profile 2 records is refused the operator’s verbs, as a child of this home’s own session is', ofProfileTwo.length === verbs.length && ofProfileTwo.every(refusedAsInside), JSON.stringify(ofProfileTwo))
    const ofRunnerTwo = await askFromUnder(join(scratch, 'runner'), gate.sock, verbs, { name: 'mercury.mjs', words: ['runner'], env: { MERCURY_CONFIG_DIR: profileTwo } }, () => undefined)
    check('a child of a runner of profile 2 that outlived its daemon, with no record of it on any home, is refused by the runner it runs under, named as profile 2’s', ofRunnerTwo.length === verbs.length && ofRunnerTwo.every(reply => reply.code === 'EOPERATOR' && / it runs under Mercury command \d+ of profile 2\./.test(reply.error ?? '')), JSON.stringify(ofRunnerTwo))
    const ofElsewhere = await underARecordOf(elsewhere, 'elsewhere-knock')
    check('a child of a session that a home of another family records is the operator: the same verbs pass the gate', ofElsewhere.length === verbs.length && ofElsewhere.every(passedTheGate), JSON.stringify(ofElsewhere))
    listed([3])
    const afterTwoLeft = await underARecordOf(profileTwo, 'family-left')
    check('profile 2 taken off the list while the daemon runs: a child of its session is judged as another family’s, and passes the gate', afterTwoLeft.length === verbs.length && afterTwoLeft.every(passedTheGate), JSON.stringify(afterTwoLeft))

  }

  const { judgePeer } = await import('../../src/platform/processes/operatorCaller.ts')
  const first = join(scratch, 'history', 'm')
  const homes = [first, `${first}2`, `${first}3`]
  for (const home of homes) mkdirSync(join(home, 'sessions'), { recursive: true, mode: 0o700 })
  writeFileSync(join(first, 'profiles.json'), JSON.stringify({ profiles: [{ id: 2 }, { id: 3 }] }))
  let kept = 0
  const keep = (count: number): void => {
    for (; kept < count; kept++) {
      for (const home of homes) {
        const pid = NO_PROCESS_HAS + kept
        writeFileSync(join(home, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: SESSION, cwd: scratch, startedAt: Date.now() - 86_400_000, kind: 'interactive' }))
        if (kept % 10 === 0) writeFileSync(join(home, 'sessions', `${pid}.shells`), `${pid} ${Date.now() - 86_400_000} ${pid}\n`)
      }
    }
  }
  const holding = (detached: boolean) => spawn(NODE, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', detached })
  const peer = holding(false)
  const peerAt = Date.now()
  const asHome = process.env.MERCURY_CONFIG_DIR
  process.env.MERCURY_CONFIG_DIR = first
  const judged = (pid: number, startedAtMs: number) => judgePeer({ pid, startedAtMs }, () => undefined)
  const medianMs = async (): Promise<number> => {
    const took: number[] = []
    for (let run = 0; run < 9; run++) {
      const at = performance.now()
      await judged(peer.pid!, peerAt)
      took.push(performance.now() - at)
    }
    return took.sort((a, b) => a - b)[4]!
  }
  keep(20)
  await judged(peer.pid!, peerAt)
  const few = await medianMs()
  keep(5000)
  const many = await medianMs()
  check(`one judgement in a family of three homes that hold 5,000 records each of sessions that ended costs no more than with 20 each, within ${HISTORY_COSTS_AT_MOST_MS} ms: ${few.toFixed(1)} ms with 20, ${many.toFixed(1)} ms with 5,000`, many <= few + HISTORY_COSTS_AT_MOST_MS, JSON.stringify({ few, many }))
  if (process.platform === 'win32') {
    noteProofSkip('control-gate', PLACED_BY_A_RECORD_OFF_WINDOWS)
  } else {
    const shell = holding(true)
    const shellAt = Date.now()
    writeFileSync(join(homes[1]!, 'sessions', `${shell.pid}.shells`), `${shell.pid} ${Date.now()} ${NO_PROCESS_HAS}\n`)
    const ofShell = await judged(shell.pid!, shellAt)
    const earlier = holding(true)
    const earlierAt = Date.now()
    const cutLoose = spawn('/bin/sh', ['-c', '/bin/sleep 60 >/dev/null 2>&1 & echo $!'], { stdio: ['ignore', 'pipe', 'ignore'], detached: true })
    const cutLooseAt = Date.now()
    let loose = ''
    cutLoose.stdout.setEncoding('utf8').on('data', text => (loose += text))
    await new Promise(done => cutLoose.once('close', done))
    const left = Number(loose.trim())
    writeFileSync(join(homes[1]!, 'sessions', `${process.pid}.shells`), `${earlier.pid} ${Date.now()}\n${cutLoose.pid} ${Date.now()}\n`)
    const [ofEarlier, ofLeft] = [await judged(earlier.pid!, earlierAt), await judged(left, cutLooseAt)]
    earlier.kill()
    process.kill(left)
    unlinkSync(join(homes[1]!, 'sessions', `${process.pid}.shells`))
    writeFileSync(join(homes[2]!, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: SESSION, cwd: scratch, startedAt: Date.now(), kind: 'interactive' }))
    const ofSession = await judged(peer.pid!, peerAt)
    shell.kill()
    check('among those 5,000, a tool shell that profile 2 records, whose session has ended, still places the process it leads inside', ofShell.inside === `it was started from Mercury tool shell ${shell.pid}`, JSON.stringify(ofShell))
    check('and a session that profile 3 records still places its child inside', ofSession.inside === `it runs under Mercury session ${process.pid}`, JSON.stringify(ofSession))
    check('a tool shell that a session of an earlier build recorded under the session’s own name, with that session still running, places the process it leads inside', ofEarlier.inside === `it was started from Mercury tool shell ${earlier.pid}`, JSON.stringify(ofEarlier))
    check('so does it when that shell has ended and the process it left is cut off from the session, while the session runs', Number.isInteger(left) && ofLeft.inside === `it was started from Mercury tool shell ${cutLoose.pid}`, JSON.stringify({ left, ofLeft }))
  }
  peer.kill()
  if (asHome === undefined) delete process.env.MERCURY_CONFIG_DIR
  else process.env.MERCURY_CONFIG_DIR = asHome

  const keyless = await ask(plain.sock, { ...frameOf(plain, 'status'), auth: 'not-the-key' })
  check('a keyholder op without the control key is refused as before', keyless.code === 'EAUTH', JSON.stringify(keyless))

  const bornAt = Date.now()
  const underRecord = spawn(NODE, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' })
  await Bun.sleep(300)
  const placed = await ask(plain.sock, { ...frameOf(plain, 'process-session'), pid: underRecord.pid, startedAtMs: bornAt })
  underRecord.kill()
  check('a session record on disk places no process: asked which session a child of the recorded process runs in, the daemon answers none, since no runner of its own is among its forebears', placed.ok === true && placed.session === null, JSON.stringify(placed))

  const unknown = await ask(plain.sock, { ...frameOf(plain, 'sessionControl'), action: 'no-such-action' })
  const advertised = new Set([...(/action: ([a-z|-]+)/.exec(unknown.error ?? '')?.[1]?.split('|') ?? []), ...UNADVERTISED_ACTIONS])
  const declared = new Set([...OPERATOR_ACTIONS, ...KEYHOLDER_ACTIONS])
  const undeclared = [...advertised].filter(action => !declared.has(action))
  check('every session-control action the daemon serves has its caller named in this proof, and every action named here is served', undeclared.length === 0 && [...declared].every(action => advertised.has(action)), `served but not named: ${undeclared.join(', ') || '-'} · named but not served: ${[...declared].filter(action => !advertised.has(action)).join(', ') || '-'}`)

  const outside = await Promise.all([ask(plain.sock, frameOf(plain, 'sessionControl', 'answer-permission')), ask(plain.sock, { ...frameOf(plain, 'sessionControl', 'set-title'), title: 'x' })])
  check('a process outside every session passes the gate with the same operator verbs (each then meets its own handler)', outside.every(passedTheGate) && outside[0]!.outcome === 'refused', JSON.stringify(outside))
} finally {
  if (plain !== undefined) await stopGateDaemon(plain)
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-control-gate: ALL LAWS HOLD' : `\nprove-control-gate: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
