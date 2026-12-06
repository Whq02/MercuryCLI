#!/usr/bin/env bun
// gate-class: heavy
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'session-semantics-')))
const home = join(SCRATCH, 'home')
const daemonDir = join(SCRATCH, 'daemon')
const work = join(SCRATCH, 'work')
const ws = join(SCRATCH, 'ws-sem')
const crewDir = join(SCRATCH, 'crew')
const draftDir = join(SCRATCH, 'draft')
for (const d of [home, daemonDir, work, ws, crewDir, draftDir]) mkdirSync(d, { recursive: true })
process.env.MERCURY_DAEMON_DIR = daemonDir
process.env.MERCURY_CONFIG_DIR = home
delete process.env.MERCURY_HOME

const DIST = join(process.cwd(), 'dist', 'mercury.mjs')
if (!existsSync(DIST)) {
  console.error('✗ dist/mercury.mjs missing — run `bun run build.ts` first')
  process.exit(1)
}

const { seedFirstRun } = await import('../lib/firstRunSeed.ts')
process.env.ANTHROPIC_API_KEY = 'fixture-key'
seedFirstRun(home, [work, ws])
const { startFixtureApi } = await import('../lib/fixtureApi.ts')
const { enableConfigs: __enableConfigs } = await import('../../src/platform/settings/config.ts')
__enableConfigs()
const __wm = await import('../../src/screen/concourse-model/workerModels.ts')
const RIG_MODEL = __wm.defaultWorkerModelId(await __wm.composeWorkerModelRegistry(), 'session')
const api = await startFixtureApi([
  { kind: 'text', text: 'pong — the first worker turn' },
  { kind: 'text', text: 'STEER-OK' },
  { kind: 'hang', deltas: ['working on something long…'] },
  { kind: 'text', text: 'AFTER-INTERRUPT-OK' },
  { kind: 'text', text: 'AFTER-RESUME-OK' },
])
const { daemonControlRpc } = await import('../../src/daemon/control/controlSocket.ts')

const guard = setTimeout(() => {
  console.log('\n❌ TIMEOUT — semantics journey exceeded 300s')
  process.exit(1)
}, 300_000)
guard.unref?.()

let failures = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
async function untilAsync(cond: () => Promise<boolean> | boolean, ms = 90_000): Promise<boolean> {
  const deadline = Date.now() + ms
  for (;;) {
    if (await cond()) return true
    if (Date.now() > deadline) return false
    await wait(250)
  }
}

console.log('session semantics — dispatch, redirect, interrupt, pause valve, answer, no shadows, one identity across board, peek and route')

const logFd = openSync(join(SCRATCH, 'daemon.log'), 'a')
const env = {
  ...process.env,
  MERCURY_CONFIG_DIR: home,
  MERCURY_DAEMON_DIR: daemonDir,
  ANTHROPIC_API_KEY: 'fixture-key',
  ANTHROPIC_BASE_URL: api.url,
  MERCURY_CACHE_CLOCK: '0',
}
const daemon = spawn(process.execPath.includes('bun') ? 'node' : process.execPath, [DIST, 'daemon', 'run', work], {
  cwd: work,
  env,
  stdio: ['ignore', logFd, logFd],
})

try {
  const up = await untilAsync(async () => {
    try {
      return ((await daemonControlRpc({ op: 'concourseList' } as never, { timeoutMs: 2000 })) as { ok?: boolean }).ok === true
    } catch {
      return false
    }
  }, 60_000)
  check('the daemon is up', up, 'the daemon did not answer concourseList in 60s; read ' + join(SCRATCH, 'daemon.log') + ' and rebuild dist/mercury.mjs with bun run build.ts')

  const dispatch = (await daemonControlRpc(
    {
      op: 'concourseDispatch',
      clientMessageId: 'sem-1',
      prompt: 'say pong',
      workspaceDir: ws,
      isolation: 'read-only',
      model: RIG_MODEL,
      title: 'Semantics worker',
    } as never,
    { timeoutMs: 30_000 },
  )) as { ok?: boolean; sessionId?: string; state?: string; error?: string }
  check('dispatch admits + delivers (state working)', dispatch.ok === true && dispatch.state === 'working', (dispatch.error ?? dispatch.state ?? '') + ' | makeConcourseDispatchHandler in src/daemon/concourse-workers/concourseDispatch.ts must admit a fresh dispatch and return state working')
  const sessionId = String(dispatch.sessionId ?? '')

  const { workerTranscriptPath, openWorkerTranscript } = await import('../../src/screen/concourse-model/workerTranscript.ts')
  const recOf = async (): Promise<{ workspaceId?: string; pid?: number; paused?: boolean } | undefined> => {
    const list = (await daemonControlRpc({ op: 'concourseList' } as never, { timeoutMs: 5000 })) as {
      workers?: Array<{ sessionId: string; workspaceId?: string; pid?: number; pausedAt?: number }>
    }
    const r = list.workers?.find(w => w.sessionId === sessionId)
    return r ? { workspaceId: r.workspaceId, pid: r.pid, paused: r.pausedAt !== undefined } : undefined
  }
  await untilAsync(async () => (await recOf()) !== undefined, 30_000)
  const rec0 = await recOf()
  const tpath = workerTranscriptPath({ sessionId, workspaceId: rec0?.workspaceId ?? ws })
  const inTranscript = (needle: string) => (): boolean => {
    try {
      return openWorkerTranscript(tpath).records.some(r => JSON.stringify(r).includes(needle))
    } catch {
      return false
    }
  }
  check('turn 1 landed in the worker transcript', await untilAsync(inTranscript('pong — the first worker turn')), tpath + ' | the worker never wrote the first turn there; read ' + join(SCRATCH, 'daemon.log'))
  const pidBefore = (await recOf())?.pid
  check('the worker has a live pid', typeof pidBefore === 'number', String(pidBefore) + ' | the concourseList row for the dispatched session has no pid; the worker did not start, read ' + join(SCRATCH, 'daemon.log'))

  const redirect = (await daemonControlRpc(
    {
      op: 'concourseDispatch',
      clientMessageId: 'sem-2',
      prompt: 'steer now',
      workspaceDir: ws,
      isolation: 'read-only',
      model: RIG_MODEL,
      targetSessionId: sessionId,
    } as never,
    { timeoutMs: 30_000 },
  )) as { ok?: boolean; state?: string; error?: string }
  check('redirect delivers into the live session (state working)', redirect.ok === true && redirect.state === 'working', (redirect.error ?? '') + ' | a dispatch with targetSessionId must deliver into the live session (makeConcourseDispatchHandler in src/daemon/concourse-workers/concourseDispatch.ts)')
  check('the steer turn landed', await untilAsync(inTranscript('STEER-OK')), 'the redirected prompt never produced a turn in ' + tpath + '; read ' + join(SCRATCH, 'daemon.log'))

  const hung = (await daemonControlRpc(
    {
      op: 'concourseDispatch',
      clientMessageId: 'sem-3',
      prompt: 'begin the long task',
      workspaceDir: ws,
      isolation: 'read-only',
      model: RIG_MODEL,
      targetSessionId: sessionId,
    } as never,
    { timeoutMs: 30_000 },
  )) as { ok?: boolean; error?: string }
  check('the hung-turn delivery is accepted', hung.ok === true, (hung.error ?? '') + ' | a dispatch to the live session was refused (makeConcourseDispatchHandler in src/daemon/concourse-workers/concourseDispatch.ts)')
  await api.messageRequestStarted(3)
  const interrupt = (await daemonControlRpc(
    { op: 'sessionControl', action: 'interrupt', sessionId, by: 'operator' } as never,
    { timeoutMs: 10_000 },
  )) as { ok?: boolean; outcome?: string; detail?: string }
  check('interrupt receipt: applied through the worker control channel', interrupt.outcome === 'applied', (interrupt.detail ?? '') + ' | the sessionControl interrupt in src/daemon/control/controlServer.ts must reach the worker control channel and return outcome applied')
  const afterInterrupt = (await daemonControlRpc(
    {
      op: 'concourseDispatch',
      clientMessageId: 'sem-4',
      prompt: 'confirm you are back',
      workspaceDir: ws,
      isolation: 'read-only',
      model: RIG_MODEL,
      targetSessionId: sessionId,
    } as never,
    { timeoutMs: 30_000 },
  )) as { ok?: boolean; error?: string }
  check('post-interrupt delivery is accepted', afterInterrupt.ok === true, (afterInterrupt.error ?? '') + ' | a dispatch after an interrupt must still be accepted (makeConcourseDispatchHandler in src/daemon/concourse-workers/concourseDispatch.ts)')
  check('the post-interrupt turn completed (the abort consequence)', await untilAsync(inTranscript('AFTER-INTERRUPT-OK'), 120_000), 'the interrupt did not abort the hung turn so the next turn could run; read ' + join(SCRATCH, 'daemon.log'))

  const pause = (await daemonControlRpc(
    { op: 'sessionControl', action: 'pause', sessionId, by: 'operator' } as never,
    { timeoutMs: 10_000 },
  )) as { outcome?: string; detail?: string }
  check('pause receipt: applied', pause.outcome === 'applied', (pause.detail ?? '') + ' | the sessionControl pause in src/daemon/control/controlServer.ts must return outcome applied')
  check('the record shows paused', await untilAsync(async () => (await recOf())?.paused === true, 15_000), 'the concourseList worker row never gained pausedAt after the pause receipt; read ' + join(SCRATCH, 'daemon.log'))
  const heldTry = (await daemonControlRpc(
    {
      op: 'concourseDispatch',
      clientMessageId: 'sem-5',
      prompt: 'deliver after resume',
      workspaceDir: ws,
      isolation: 'read-only',
      model: RIG_MODEL,
      targetSessionId: sessionId,
    } as never,
    { timeoutMs: 30_000 },
  )) as { ok?: boolean; error?: string; state?: string }
  check(
    'a redirect while paused is HELD with the typed reason (never failed)',
    heldTry.ok === false && (heldTry as { heldReason?: string }).heldReason === 'session-paused' && heldTry.state === 'queued',
    `ok=${heldTry.ok} state=${heldTry.state} err=${heldTry.error ?? ''} | a dispatch to a paused session must be held with heldReason session-paused and state queued (makeConcourseDispatchHandler in src/daemon/concourse-workers/concourseDispatch.ts)`,
  )
  const { readConcourseDispatches } = await import('../../src/daemon/concourse-workers/concourseDispatch.ts')
  const heldRow = readConcourseDispatches(daemonDir)['sem-5']
  check('the ledger row carries heldReason session-paused', heldRow?.heldReason === 'session-paused', JSON.stringify(heldRow ?? {}) + ' | the held dispatch row must be stored with heldReason session-paused (makeConcourseDispatchHandler in src/daemon/concourse-workers/concourseDispatch.ts)')
  const resume = (await daemonControlRpc(
    { op: 'sessionControl', action: 'resume', sessionId, by: 'operator' } as never,
    { timeoutMs: 10_000 },
  )) as { outcome?: string; detail?: string }
  check('resume receipt: applied', resume.outcome === 'applied', (resume.detail ?? '') + ' | the sessionControl resume in src/daemon/control/controlServer.ts must return outcome applied')
  const replay = (await daemonControlRpc(
    {
      op: 'concourseDispatch',
      clientMessageId: 'sem-5',
      prompt: 'deliver after resume',
      workspaceDir: ws,
      isolation: 'read-only',
      model: RIG_MODEL,
      targetSessionId: sessionId,
    } as never,
    { timeoutMs: 30_000 },
  )) as { ok?: boolean; state?: string; error?: string }
  check('the SAME-id replay after resume delivers (state working)', replay.ok === true && replay.state === 'working', (replay.error ?? '') + ' | after resume the held clientMessageId sem-5 must deliver on replay (makeConcourseDispatchHandler in src/daemon/concourse-workers/concourseDispatch.ts)')
  check('the held turn completed after resume', await untilAsync(inTranscript('AFTER-RESUME-OK'), 120_000), 'the replayed held prompt never produced a turn in ' + tpath + '; read ' + join(SCRATCH, 'daemon.log'))
  const replayAgain = (await daemonControlRpc(
    {
      op: 'concourseDispatch',
      clientMessageId: 'sem-5',
      prompt: 'deliver after resume',
      workspaceDir: ws,
      isolation: 'read-only',
      model: RIG_MODEL,
      targetSessionId: sessionId,
    } as never,
    { timeoutMs: 30_000 },
  )) as { ok?: boolean; replay?: string }
  check('a second replay of the same id returns the SAME receipt (no re-delivery)', replayAgain.replay === 'replayed', JSON.stringify(replayAgain) + ' | a repeated clientMessageId must return the stored receipt with replay replayed, not deliver again (makeConcourseDispatchHandler in src/daemon/concourse-workers/concourseDispatch.ts)')

  const obligations = await import('../../src/crew/crewmates/obligations.ts')
  const raised = await obligations.upsertObligation({
    ref: 'sem-permission-1',
    sessionId,
    question: 'Approve the demo permission?',
    owner: 'Mercury',
    dir: crewDir,
  } as never)
  const openBefore = await obligations.openObligations({ dir: crewDir })
  check('the obligation is a durable open needs-you row', openBefore.some(o => o.obligationId === raised.obligationId), 'upsertObligation in src/crew/crewmates/obligations.ts did not leave the row in openObligations')
  const settled = await obligations.resolveObligation(raised.obligationId, {
    kind: 'answered',
    by: 'operator',
    dir: crewDir,
  } as never)
  check('resolveObligation settles it answered', settled.settled === true && settled.status === 'answered', JSON.stringify(settled) + ' | resolveObligation in src/crew/crewmates/obligations.ts must settle an open row as answered')
  const openAfter = await obligations.openObligations({ dir: crewDir })
  check('no open row remains after the answer', !openAfter.some(o => o.obligationId === raised.obligationId), 'openObligations in src/crew/crewmates/obligations.ts still lists the answered row')

  const modelCalls = api.messageRequests().length
  check('the provider saw EXACTLY the five scripted worker turns', modelCalls === 5, `${modelCalls} calls | a dispatch was delivered twice or a turn never reached the fixture provider; compare the five scripted turns with the dispatch steps above`)
  const pidAfter = (await recOf())?.pid
  check('the worker pid never changed across every semantic', pidAfter === pidBefore, `${pidBefore} → ${pidAfter} | the worker was respawned by an interrupt, pause or resume; read ` + join(SCRATCH, 'daemon.log'))

  console.log('session identity — atomic board/peek/route naming + the §5.8 revision line')
  {
    const { buildConcourseSnapshot } = await import('../../src/screen/concourse-model/concourseSnapshot.ts')
    const { projectIdentity } = await import('../../src/screen/boot-face/bootCardFacts.ts')
    const snapOpts = { recordsDir: daemonDir, crewDir, draftDir, peekSessionId: sessionId, project: projectIdentity(ws) }
    const snapA = await buildConcourseSnapshot(snapOpts)
    const boardRow = snapA.groups.flatMap(g => g.rows).find(r => r.sessionId === sessionId)
    check('the board carries the session row', boardRow !== undefined, 'buildConcourseSnapshot in src/screen/concourse-model/concourseSnapshot.ts returned no row for the dispatched session in snapA.groups')
    check('board row and peek name the SAME session', snapA.peek?.sessionId === sessionId, `${String(snapA.peek?.sessionId)} — buildConcourseSnapshot in src/screen/concourse-model/concourseSnapshot.ts must build the peek for peekSessionId`)
    check('board row and peek carry the SAME title', boardRow?.title === 'Semantics worker' && snapA.peek?.title === 'Semantics worker', `${boardRow?.title} / ${snapA.peek?.title} — board row and peek in src/screen/concourse-model/concourseSnapshot.ts must read the same title`)
    const route = await import('../../src/screen/routes/surfaceRoute.ts')
    await import('../../src/screen/concourse/ConcourseRoute.tsx')
    const entered = route.enterSessionChat(sessionId)
    const now = route.currentSurfaceRoute() as { kind: string; sessionId?: string }
    check(
      "the retired 'session:<id>' route refuses honestly (surface-unregistered) — the swap is the enter path",
      entered.ok === false && (entered as { code?: string }).code === 'surface-unregistered' && now.kind === 'repl',
      `${JSON.stringify({ entered, now })} — enterSessionChat in src/screen/routes/surfaceRoute.ts must return ok false with code surface-unregistered and leave the route on repl`,
    )

    const workers = await import('../../src/daemon/concourse-workers/concourseWorkers.ts')
    const recBefore = Object.values(workers.readSessionWorkers(daemonDir)).find(r => r.sessionId === sessionId)
    const capBefore = recBefore?.settingsSnapshot?.profileRevision
    check('the admitted record carries the §5.8 capture', typeof capBefore === 'number', `${JSON.stringify(recBefore?.settingsSnapshot ?? null)} — the admitted worker record must carry settingsSnapshot.profileRevision; see resolveEffectiveSettingsSnapshot in src/platform/substrate/startupMenu.ts and the admit path in src/daemon/concourse-workers/concourseDispatch.ts`)
    check('the peek says the capture is CURRENT before any Boot edit', snapA.peek?.settings?.current === true && snapA.peek?.settings?.revisionLabel === `r${capBefore}`, `${JSON.stringify(snapA.peek?.settings ?? null)} — the peek settings in src/screen/concourse-model/concourseSnapshot.ts must report current true with label r<captured revision>`)

    const menu = await import('../../src/platform/substrate/startupMenu.ts')
    const row0 = menu.STARTUP_MENU[0]!
    const choice0 = menu.menuRowChoices(row0)[0]!
    const saved = menu.saveBootDefaultsProfile({ [row0.env]: choice0.value }, undefined, { existingSessionsUnchanged: 1 })
    check('saveBootDefaultsProfile applies (a declared row + declared choice)', saved.ok === true, saved.ok ? '' : `${saved.reason} — saveBootDefaultsProfile in src/platform/substrate/startupMenu.ts refused the first STARTUP_MENU row and its first choice`)
    const newRev = saved.ok ? saved.revision : -1
    check('the profile revision advanced', saved.ok && newRev === (capBefore ?? 0) + 1, `r${capBefore} → r${newRev} — saveBootDefaultsProfile in src/platform/substrate/startupMenu.ts must advance the profile revision by one`)

    const recAfter = Object.values(workers.readSessionWorkers(daemonDir)).find(r => r.sessionId === sessionId)
    check(
      'the EXISTING record’s capture is byte-unchanged after the Boot edit',
      JSON.stringify(recAfter?.settingsSnapshot) === JSON.stringify(recBefore?.settingsSnapshot),
      `before r${capBefore} after r${recAfter?.settingsSnapshot?.profileRevision} — saving boot defaults must not rewrite an existing worker record's settingsSnapshot (src/platform/substrate/startupMenu.ts)`,
    )
    const snapB = await buildConcourseSnapshot(snapOpts)
    check(
      'the peek DISTINGUISHES: the session keeps its capture while the profile moved on',
      snapB.peek?.settings?.current === false && snapB.peek?.settings?.revisionLabel === `r${capBefore}`,
      `${JSON.stringify(snapB.peek?.settings ?? null)} — after a Boot edit the peek settings in src/screen/concourse-model/concourseSnapshot.ts must report current false and keep the captured label`,
    )
    const probe = menu.resolveEffectiveSettingsSnapshot({ sessionId: 'probe-next' })
    check('the NEXT session’s resolve captures the NEW revision', probe.profileRevision === newRev, `r${probe.profileRevision} — resolveEffectiveSettingsSnapshot in src/platform/substrate/startupMenu.ts must read the newly saved profile revision`)
  }
} finally {
  try {
    await daemonControlRpc({ op: 'shutdown', reapWorkers: true } as never, { timeoutMs: 8000 })
  } catch {
  }
  daemon.kill('SIGTERM')
  await wait(500)
  try {
    daemon.kill('SIGKILL')
  } catch {
  }
  await api.close()
  if (failures === 0) rmSync(SCRATCH, { recursive: true, force: true })
  else console.log(`  [evidence] scratch kept: ${SCRATCH}`)
}


if (failures > 0) {
  console.log(`\n❌ prove-session-semantics — ${failures} check(s) failed`)
  process.exit(1)
}
console.log('\n✅ prove-session-semantics — all checks pass')
