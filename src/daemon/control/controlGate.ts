import type { PeerRead } from '../../platform/processes/peerProcess.js'
import { judgePeer, processCommand, type PeerProcess } from '../../platform/processes/operatorCaller.js'
import { isOutsideReportOrigin, type OutsideReportOrigin } from '../../engine/message-shapes/outsideReport.js'
import { verifiedKeeper, type KeeperEpoch } from '../phone-door/keeperDispatch.js'
import { SESSION_VERBS, type DaemonCaller, type DaemonOp, type SessionVerbRow } from '../runner-wire/sessionVerbs.js'
import { verifyControlAuth } from './controlSocket.js'

export type GateNeeds = {
  readonly startedAt: number
  readonly controlKey: string
  readonly runnerOf: (pid: number) => { readonly short: string; readonly session: string | undefined } | undefined
  readonly holdsSession: (sessionId: string) => boolean
  readonly serviceOf: (pid: number) => { readonly name: string; readonly session: string | undefined } | undefined
  readonly gatedHostOf: (raw: Record<string, unknown>) => number | null
}

export type GatePassage = { readonly pid: number; readonly session: string | null } | null
export type GateVerdict =
  | { readonly admit: true; readonly passage: GatePassage; readonly phone?: KeeperEpoch }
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

export type PeerStanding =
  | { readonly stands: 'unread'; readonly why: string }
  | { readonly stands: 'daemon'; readonly pid: number }
  | { readonly stands: 'runner'; readonly pid: number; readonly short: string; readonly session: string | undefined }
  | { readonly stands: 'service'; readonly pid: number; readonly name: string; readonly session: string | undefined }
  | { readonly stands: 'outside'; readonly pid: number }
  | { readonly stands: 'inside'; readonly pid: number; readonly why: string; readonly session: string | null }

export async function standingOfPeer(needs: Pick<GateNeeds, 'runnerOf' | 'serviceOf'>, peer: PeerRead): Promise<PeerStanding> {
  if ('unread' in peer) return { stands: 'unread', why: peer.unread }
  if (peer.pid === process.pid) return { stands: 'daemon', pid: peer.pid }
  const runner = needs.runnerOf(peer.pid)
  if (runner !== undefined) return { stands: 'runner', pid: peer.pid, short: runner.short, session: runner.session }
  const service = needs.serviceOf(peer.pid)
  if (service !== undefined) return { stands: 'service', pid: peer.pid, name: service.name, session: service.session }
  const key = `${peer.pid}:${peer.startedAtMs}`
  if (outside.has(key)) return { stands: 'outside', pid: peer.pid }
  const judged = await judgePeer(peer, pid => needs.runnerOf(pid)?.session)
  if (judged.inside !== null) return { stands: 'inside', pid: peer.pid, why: judged.inside, session: judged.session }
  rememberOutside(key)
  return { stands: 'outside', pid: peer.pid }
}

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
  const verb = op === CONTROL_OP && typeof raw.action === 'string' ? `\`${raw.action}\`` : `\`${op}\``
  const remedy = caller === 'operator-or-own-session-report' ? FROM_A_SESSION : AT_THE_SCREEN
  const standing = await standingOfPeer(needs, peer)
  const sending = op === SESSION_VERBS.sendWords.daemon.op
  const candidate = standing.stands === 'inside' ? standing.session === null : standing.stands === 'outside' && sending && typeof raw.by === 'string' && raw.by.startsWith('operator:phone:')
  if (candidate && !('unread' in peer) && raw.op === op) {
    const keeper = await verifiedKeeper(peer, raw, needs.startedAt, needs.holdsSession)
    if (keeper !== null) return { admit: true, passage: null, ...(sending ? { phone: keeper } : {}) }
  }
  switch (standing.stands) {
    case 'unread':
      return refusal(verb, `${standing.why}, so it cannot be told apart from a Mercury session`, remedy)
    case 'daemon':
    case 'outside':
      return { admit: true, passage: { pid: standing.pid, session: null } }
    case 'runner': {
      const own = caller === 'operator-or-own-runner' && standing.session !== undefined && raw.sessionId === standing.session
      return own ? { admit: true, passage: { pid: standing.pid, session: standing.session! } } : refusal(verb, `it comes from runner ${standing.short} of this daemon, and that runner may not ${caller === 'operator-or-own-runner' ? 'act on another session' : 'send it'}`, remedy)
    }
    case 'service': {
      const own = caller === 'operator-or-own-runner' && standing.session !== undefined && raw.sessionId === standing.session
      return own ? { admit: true, passage: { pid: standing.pid, session: standing.session! } } : refusal(verb, `it comes from ${standing.name}, a service this daemon started, and that service may not ${caller === 'operator-or-own-runner' ? 'act on a session other than the one that started it' : 'send it'}`, remedy)
    }
    case 'inside':
      if (caller === 'operator-or-own-session-report' && standing.session !== null && isOutsideReportOrigin(raw.origin) && raw.targetSessionId === standing.session) {
        return { admit: true, passage: { pid: standing.pid, session: standing.session } }
      }
      return refusal(verb, `process ${standing.pid} cannot be the operator — ${standing.why}`, remedy)
  }
}

export async function sessionOfProcess(needs: GateNeeds, peer: PeerProcess): Promise<string | null> {
  return (await judgePeer(peer, pid => needs.runnerOf(pid)?.session)).session
}

export async function stampedReport(origin: OutsideReportOrigin, passage: GatePassage): Promise<OutsideReportOrigin> {
  const { sentBy: _written, ...claimed } = origin
  if (passage === null) return claimed
  const command = ((await processCommand(passage.pid)) ?? 'a process').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 120)
  return { ...claimed, sentBy: passage.session === null ? `${command}, process ${passage.pid}` : `${command}, process ${passage.pid} of this session` }
}
