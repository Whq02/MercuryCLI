import { logForDebugging } from '../../platform/logs/debugLog.js'
import type { makeConcourseDispatchHandler } from '../concourse-workers/concourseDispatch.js'
import type { makeConcourseAdmitHandler } from '../concourse-workers/concourseWorkers.js'
import { listConcourseWorkers, readSessionWorkers, settleConcourseWorker } from '../concourse-workers/concourseWorkers.js'
import type { ControlServerDeps } from '../control/controlServer.js'
import { currentVersion } from '../control/controlSocket.js'
import type { HandoverStateV1 } from '../control/handover.js'
import { forwardFrame, handoverRoadOf } from '../control/handover.js'
import { predecessorSockPath } from '../control/controlSocket.js'
import { isProcessAlive } from '../control/ownerWatch.js'
import type { TaskRoster } from '../roster/roster.js'
import { requestSessionFacts, rewindSession, relayToLongLivedRunners } from '../session-seat/sessionSeat.js'
import { SESSION_VERBS } from '../runner-wire/sessionVerbs.js'
import { composeSignInView } from '../session-seat/signInView.js'
import type { WarmRunnerDeps } from '../runner-link/warmRunner.js'
import { ensureWarmRunner, warmRunnerCount } from '../runner-link/warmRunner.js'
import { makeConcourseControl } from './concourseControl.js'
import { phoneDoorOf } from './phoneDoor.js'
import { restartWhenIdle } from './restart.js'
import { stopVerb } from './shutdown.js'
import type { DaemonRunState } from './state.js'
import { processSweep } from './sweep.js'

const PREDECESSOR_RELAY_MS = 3_000

interface ControlServerNeeds {
  roster: TaskRoster
  handover: HandoverStateV1 | null
  handoverRef: HandoverStateV1 | null
  controlKey: string
  countBirth: <T>(door: () => Promise<T>) => Promise<T>
  concourseAdmitHandler: ReturnType<typeof makeConcourseAdmitHandler>
  concourseDispatchHandler: ReturnType<typeof makeConcourseDispatchHandler>
  warmDeps: WarmRunnerDeps
  liveWorkers: () => { live: number; liveSessions: number }
  requestShutdown: (signal: string) => void
  restartNeeds: Parameters<typeof restartWhenIdle>[1]
  bootStartInstant: Parameters<typeof processSweep>[1]['bootStartInstant']
}

export function controlServerDeps(state: DaemonRunState, { roster, handover, handoverRef, controlKey, countBirth, concourseAdmitHandler, concourseDispatchHandler, warmDeps, liveWorkers, requestShutdown, restartNeeds, bootStartInstant }: ControlServerNeeds): ControlServerDeps {
  const { breaker, dir, startedAt, maxInflight: MAX_INFLIGHT, readyPromise, foreground, bootBuildTree } = state
  const relayToPredecessors = (row: { op: string; bornAt: number }, fields: Record<string, unknown> = {}) => {
    const frame = JSON.stringify({ ...fields, op: row.op, proto: row.bornAt, auth: controlKey, forwarded: true })
    return Promise.all((handover?.predecessorPids() ?? []).map(pid => forwardFrame(predecessorSockPath(pid), frame, PREDECESSOR_RELAY_MS)))
  }
  return {
    ...(handoverRef !== null
      ? {
          handover: {
            roadOf: (op, raw) => handoverRoadOf(op, raw, handoverRef),
            gatedHostOf: raw => handoverRef.gatedHostOf(raw),
            forward: line => handoverRef.forward(line),
          },
        }
      : {}),
    roster,
    breaker,
    dir,
    startedAt,
    maxInflight: MAX_INFLIGHT,
    controlKey,
    isReady: () => state.ready,
    whenReady: () => readyPromise,
    concourseAdmit: (...args) => countBirth(() => concourseAdmitHandler(...args)),
    concourseDispatch: (request, phone) => countBirth(() => concourseDispatchHandler(request, phone === undefined ? undefined : session => phoneDoorOf(state, requestShutdown).siblingLine(session, phone))),
    concourseWithdraw: clientMessageId => concourseDispatchHandler.withdraw(clientMessageId),
    concourseWarm: req => ensureWarmRunner(req, warmDeps),
    warmRunnerCount: () => warmRunnerCount(),
    concourseList: () => {
      if (!state.roster) return []
      const entries = state.roster.list().filter(j => !j.outcome)
      const live = new Set([...entries.map(j => j.short), ...(handover?.heldRunners() ?? [])])
      const livePid = new Map(entries.map(j => [j.short, j.pid]))
      return listConcourseWorkers(live).map(r => ({
        ...r,
        workerId: r.runnerId,
        ...(livePid.get(r.runnerId) !== undefined ? { pid: livePid.get(r.runnerId) } : {}),
      }))
    },
    concourseRelease: runnerId => {
      const killed = state.roster ? state.roster.release(runnerId) : false
      if (!killed) {
        const rec = readSessionWorkers()[runnerId]
        if (rec?.endedAt === undefined && rec?.pid !== undefined && isProcessAlive(rec.pid)) {
          return { settled: false, killed: false }
        }
      }
      const settled = settleConcourseWorker(runnerId)
      return { settled, killed }
    },
    sessionFileRestore: async req => {
      if (state.roster === null) return { outcome: 'refused' as const, mode: 'code' as const, refusal: 'no-channel' as const, detail: 'daemon roster not ready' }
      return rewindSession(req.sessionId, { mode: 'code', userMessageId: req.userMessageId }, state.roster, undefined, { fileRestore: req })
    },
    sessionRewind: async req => {
      if (state.roster === null) {
        return { outcome: 'refused' as const, mode: req.mode, refusal: 'no-channel' as const, detail: 'daemon roster not ready' }
      }
      return rewindSession(req.sessionId, { mode: req.mode, userMessageId: req.userMessageId, ...(req.dryRun === true ? { dryRun: true } : {}) }, state.roster)
    },
    concourseControl: makeConcourseControl(state, { concourseDispatchHandler, requestShutdown: signal => requestShutdown(signal) }),
    onShutdown: reapWorkers => stopVerb(state, { requestShutdown: signal => requestShutdown(signal) }, reapWorkers),
    hello: () => ({
      version: currentVersion(),
      buildTree: bootBuildTree,
      pid: process.pid,
      startedAt,
      ownerPid: state.currentOwnerPid,
      foreground,
      ...liveWorkers(),
      warm: warmRunnerCount(),
      restartArmed: state.restartArmed,
      predecessorPid: handover?.predecessorPids()[0] ?? null,
      predecessorPids: handover?.predecessorPids() ?? [],
    }),
    signIns: opts => {
      const view = composeSignInView(opts)
      if (opts.readOnly) return view
      if (opts?.refresh === true && state.roster !== null) {
        const told = relayToLongLivedRunners(state.roster, SESSION_VERBS.credentialsChanged.runner.name)
        for (const short of told) requestSessionFacts(short, state.roster, { immediate: true })
        if (told.length > 0) logForDebugging(`[daemon] a credential moved in the screen: told ${told.length} runner(s) to read the account again — ${told.join(', ')}`)
      }
      if (opts.refresh && !opts.forwarded) void relayToPredecessors(SESSION_VERBS.signIns.daemon, { refresh: true })
      return view
    },
    extensionsChanged: async forwarded => {
      const told = state.roster === null ? [] : relayToLongLivedRunners(state.roster, SESSION_VERBS.extensionsChanged.runner.name)
      if (told.length > 0) logForDebugging(`[daemon] extensions were reloaded in the screen: told ${told.length} runner(s) to reload theirs — ${told.join(', ')}`)
      if (forwarded) return told.length
      const relayed = await relayToPredecessors(SESSION_VERBS.extensionsChanged.daemon)
      return relayed.reduce((sum, reply) => sum + (reply.ok && reply.op === SESSION_VERBS.extensionsChanged.daemon.op ? reply.told : 0), told.length)
    },
    restartWhenIdle: by => restartWhenIdle(state, restartNeeds, by),
    phoneDoor: request => phoneDoorOf(state, signal => requestShutdown(signal)).ask(request),
    phoneDoorStandby: () => phoneDoorOf(state, signal => requestShutdown(signal)).standby(),
    processSweep: request => processSweep(state, { liveWorkers, requestShutdown: signal => requestShutdown(signal), bootStartInstant }, request),
  }
}
