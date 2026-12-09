import { peerRoad, type PeerRead } from '../../platform/processes/peerProcess.js'
import { judgePeer, processCommand, type PeerJudge, type PeerProcess } from '../../platform/processes/operatorCaller.js'
import { isOutsideReportOrigin, type OutsideReportOrigin } from '../../engine/message-shapes/outsideReport.js'
import { SESSION_VERBS, type DaemonCaller, type DaemonOp, type SessionVerbRow } from '../runner-wire/sessionVerbs.js'
import { verifyControlAuth } from './controlSocket.js'

export type GateNeeds = {
  readonly controlKey: string
  readonly runnerOf: (pid: number) => { readonly short: string; readonly session: string | undefined } | undefined
  readonly serviceOf: (pid: number) => { readonly name: string; readonly session: string | undefined } | undefined
  readonly daemonPids: () => readonly number[]
  readonly gatedHostOf: (raw: Record<string, unknown>) => number | null
}

export type GatePassage = { readonly pid: number; readonly session: string | null } | 'unread' | null
export type GateVerdict =
  | { readonly admit: true; readonly passage: GatePassage }
  | { readonly admit: false; readonly code: 'EAUTH' | 'EOPERATOR'; readonly error: string }
  | { readonly admit: false; readonly code: 'EREDIRECT'; readonly error: string; readonly host: number }

const DOOR_ROWS = (Object.values(SESSION_VERBS) as readonly SessionVerbRow[]).flatMap(row => (row.daemon === undefined ? [] : [row.daemon]))
const CONTROL_OP = SESSION_VERBS.sessionControl.daemon.op

const OP_CALLERS: ReadonlyMap<string, DaemonCaller> = new Map(
  DOOR_ROWS.filter(face => face.action === undefined).flatMap(face => [[face.op, face.caller] as const, ...(face.legacyOp === undefined ? [] : [[face.legacyOp, face.caller] as const])]),
)
const ACTION_CALLERS: ReadonlyMap<string, DaemonCaller> = new Map(DOOR_ROWS.filter(face => face.action !== undefined).map(face => [`${face.op}/${face.action}`, face.caller]))

export function isServedOp(op: string): op is DaemonOp {
  return OP_CALLERS.has(op)
}

function callerOf(op: string, action: unknown): DaemonCaller | undefined {
  const opCaller = OP_CALLERS.get(op)
  return typeof action === 'string' ? (ACTION_CALLERS.get(`${op}/${action}`) ?? opCaller) : opCaller
}

const OUTSIDE_KEPT = 256
const outside = new Map<string, true>()

function rememberOutside(key: string): void {
  outside.delete(key)
  outside.set(key, true)
  if (outside.size > OUTSIDE_KEPT) outside.delete(outside.keys().next().value!)
}

function refusal(verb: string, why: string, remedy: string): GateVerdict {
  return { admit: false, code: 'EOPERATOR', error: `${verb} acts for the operator, so the daemon did not take it: ${why}. ${remedy}` }
}

const AT_THE_SCREEN = 'Do it at the session’s screen, or from a terminal of your own outside any Mercury session'
const FROM_A_SESSION = `${AT_THE_SCREEN}; from inside a session, talk to the other seats on the crew board`

export async function gateControlRequest(needs: GateNeeds, peer: PeerRead, op: string, raw: Record<string, unknown>): Promise<GateVerdict> {
  const caller = callerOf(op, raw.action)
  const unjudged: GateVerdict = { admit: true, passage: null }
  if (caller === undefined || caller === 'anyone') return unjudged
  if (!verifyControlAuth(typeof raw.auth === 'string' ? raw.auth : undefined, needs.controlKey)) {
    return { admit: false, code: 'EAUTH', error: `${op} rejected: this client didn't present the daemon control key` }
  }
  if (caller === 'keyholder') return unjudged
  const host = needs.gatedHostOf(raw)
  if (host !== null) return { admit: false, code: 'EREDIRECT', host, error: `this session runs on an earlier Mercury daemon (process ${host}), which takes this from your terminal directly: restart Mercury in this terminal, and the session and its asks stay as they are` }
  if (peerRoad() === 'key-only') return { admit: true, passage: 'unread' }
  const verb = op === CONTROL_OP && typeof raw.action === 'string' ? `\`${raw.action}\`` : `\`${op}\``
  const remedy = caller === 'operator-or-own-session-report' ? FROM_A_SESSION : AT_THE_SCREEN
  if ('unread' in peer) return refusal(verb, `${peer.unread}, so it cannot be told apart from a Mercury session`, remedy)
  if (peer.pid === process.pid) return { admit: true, passage: { pid: peer.pid, session: null } }
  const runner = needs.runnerOf(peer.pid)
  if (runner !== undefined) {
    const own = caller === 'operator-or-own-runner' && runner.session !== undefined && raw.sessionId === runner.session
    return own ? { admit: true, passage: { pid: peer.pid, session: runner.session! } } : refusal(verb, `it comes from runner ${runner.short} of this daemon, and that runner may not ${caller === 'operator-or-own-runner' ? 'act on another session' : 'send it'}`, remedy)
  }
  const service = needs.serviceOf(peer.pid)
  if (service !== undefined) {
    const own = caller === 'operator-or-own-runner' && service.session !== undefined && raw.sessionId === service.session
    return own ? { admit: true, passage: { pid: peer.pid, session: service.session! } } : refusal(verb, `it comes from ${service.name}, a service this daemon started, and that service may not ${caller === 'operator-or-own-runner' ? 'act on a session other than the one that started it' : 'send it'}`, remedy)
  }
  const key = `${peer.pid}:${peer.startedAtMs}`
  if (outside.has(key)) return { admit: true, passage: { pid: peer.pid, session: null } }
  const judged = await judgePeer(peer, judgeOf(needs))
  if (judged.inside === null) {
    rememberOutside(key)
    return { admit: true, passage: { pid: peer.pid, session: null } }
  }
  if (caller === 'operator-or-own-session-report' && judged.session !== null && isOutsideReportOrigin(raw.origin) && raw.targetSessionId === judged.session) {
    return { admit: true, passage: { pid: peer.pid, session: judged.session } }
  }
  return refusal(verb, `process ${peer.pid} cannot be the operator — ${judged.inside}`, remedy)
}

function judgeOf(needs: GateNeeds): PeerJudge {
  return { helpers: new Set([process.pid, ...needs.daemonPids()]), runnerSession: pid => needs.runnerOf(pid)?.session }
}

export async function sessionOfProcess(needs: GateNeeds, peer: PeerProcess): Promise<string | null> {
  return (await judgePeer(peer, judgeOf(needs))).session
}

export async function stampedReport(origin: OutsideReportOrigin, passage: GatePassage): Promise<OutsideReportOrigin> {
  const { sentBy: _written, ...claimed } = origin
  if (passage === null) return claimed
  if (passage === 'unread') return { ...claimed, sentBy: 'a process the daemon could not read' }
  const command = ((await processCommand(passage.pid)) ?? 'a process').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 120)
  return { ...claimed, sentBy: passage.session === null ? `${command}, process ${passage.pid}` : `${command}, process ${passage.pid} of this session` }
}
