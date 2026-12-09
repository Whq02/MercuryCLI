import net from 'node:net'
import { loadNativePack } from '../../platform/native/loader.js'
import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import { nativeBuildCommandFor } from '../../platform/native/pack.js'
import { judgePeer, processCommand } from '../../platform/processes/operatorCaller.js'
import { isOutsideReportOrigin, type OutsideReportOrigin } from '../../engine/message-shapes/outsideReport.js'
import { SESSION_VERBS, type DaemonCaller, type DaemonOp, type SessionVerbRow } from '../runner-wire/sessionVerbs.js'
import { readSessionWorkers } from '../concourse-workers/concourseWorkers.js'
import { controlSockPath, verifyControlAuth } from './controlSocket.js'

export type ControlPeer = { readonly pid: number; readonly startedAtMs: number } | { readonly unread: string }

type PeerReading = { pid?: number; uid?: number; startedAtMs?: number; reason?: string }
type PeerReader = (fd: number) => PeerReading

export type GateNeeds = {
  readonly controlKey: string
  readonly runnerOf: (pid: number) => string | undefined
  readonly serviceOf: (pid: number) => string | undefined
  readonly daemonPids: () => readonly number[]
}

export type GatePassage = { readonly pid: number; readonly session: string | null } | 'unread' | 'plane' | null
export type GateVerdict = { readonly admit: true; readonly passage: GatePassage } | { readonly admit: false; readonly code: 'EAUTH' | 'EOPERATOR'; readonly error: string }

const DOOR_ROWS = (Object.values(SESSION_VERBS) as readonly SessionVerbRow[]).flatMap(row => (row.daemon === undefined ? [] : [row.daemon]))
const CONTROL_OP = SESSION_VERBS.sessionControl.daemon.op

const OP_CALLERS: ReadonlyMap<string, DaemonCaller> = new Map(
  DOOR_ROWS.filter(face => face.action === undefined).flatMap(face => [[face.op, face.caller] as const, ...(face.legacyOp === undefined ? [] : [[face.legacyOp, face.caller] as const])]),
)
const ACTION_CALLERS: ReadonlyMap<string, DaemonCaller> = new Map(DOOR_ROWS.filter(face => face.op === CONTROL_OP && face.action !== undefined).map(face => [face.action!, face.caller]))

export function isServedOp(op: string): op is DaemonOp {
  return OP_CALLERS.has(op)
}

export function keyedOps(): ReadonlySet<string> {
  return new Set([...OP_CALLERS].filter(([, caller]) => caller !== 'anyone').map(([op]) => op))
}

export function callerOf(op: string, action: unknown): DaemonCaller | undefined {
  const opCaller = OP_CALLERS.get(op)
  if (op !== CONTROL_OP || typeof action !== 'string') return opCaller
  return ACTION_CALLERS.get(action) ?? opCaller
}

const PEER_ROADS = { darwin: 'kernel', linux: 'kernel', win32: 'key-only' } as const satisfies Partial<Record<NodeJS.Platform, 'kernel' | 'key-only'>>
type PeerRoad = (typeof PEER_ROADS)[keyof typeof PEER_ROADS] | 'none'

export function peerRoad(platform: NodeJS.Platform = process.platform): PeerRoad {
  return Object.hasOwn(PEER_ROADS, platform) ? PEER_ROADS[platform as keyof typeof PEER_ROADS] : 'none'
}

export const WINDOWS_PEER_WORDS = 'On Windows the daemon cannot yet tell which process is calling, so any process of this user that holds the control key may act for the operator'

let reader: PeerReader | string | undefined

function peerReader(): PeerReader | string {
  if (reader !== undefined) return reader
  if (peerRoad() === 'none') return (reader = `Mercury reads the process on the other end of a connection only on macOS and Linux, and this is ${process.platform}`)
  const load = loadNativePack('tty')
  if (load.state !== 'ok') return (reader = `Mercury's native pack could not be loaded: ${load.note}`)
  const read = load.addon.peerProcess
  if (read === undefined) return (reader = `Mercury's native pack at ${load.file} cannot read the process on the other end of a connection — rebuild it: ${nativeBuildCommandFor('tty')}`)
  return (reader = read)
}

export function peerReadingFault(): { status: 'ok' | 'warn' | 'fail'; words: string } {
  if (peerRoad() === 'key-only') return { status: 'warn', words: WINDOWS_PEER_WORDS }
  const read = peerReader()
  return typeof read === 'string' ? { status: 'fail', words: `${read}, so the daemon takes no verb that acts for the operator from any process` } : { status: 'ok', words: 'the daemon reads the process on the other end of each control connection from the system and refuses a verb that acts for the operator to a process inside a Mercury session' }
}

export function readControlPeer(sock: net.Socket): ControlPeer {
  if (peerRoad() === 'key-only') return { unread: WINDOWS_PEER_WORDS }
  const read = peerReader()
  if (typeof read === 'string') return { unread: read }
  const fd = (sock as unknown as { _handle?: { fd?: unknown } })._handle?.fd
  if (typeof fd !== 'number' || fd < 0) return { unread: 'the connection carries no descriptor to ask the kernel about' }
  const answer = read(fd)
  if (answer.pid === undefined) return { unread: `the kernel did not name the process that connected (${answer.reason ?? 'no reason given'})` }
  if (answer.uid !== process.getuid?.()) return { unread: `process ${answer.pid} runs as another user` }
  if (answer.startedAtMs === undefined) return { unread: `process ${answer.pid} ended before it could be read (${answer.reason ?? 'no reason given'})` }
  return { pid: answer.pid, startedAtMs: answer.startedAtMs + (Number(flagEnv('MERCURY_PEER_START_SHIFT_MS')) || 0) }
}

const OUTSIDE_KEPT = 256
const outside = new Map<string, true>()

function rememberOutside(key: string): void {
  outside.delete(key)
  outside.set(key, true)
  if (outside.size > OUTSIDE_KEPT) outside.delete(outside.keys().next().value!)
}

function planeServerPid(): Promise<number | null> {
  const read = peerReader()
  if (typeof read === 'string') return Promise.resolve(null)
  return new Promise(resolve => {
    const sock = net.connect(controlSockPath())
    const done = (pid: number | null): void => {
      sock.destroy()
      resolve(pid)
    }
    sock.once('connect', () => {
      const fd = (sock as unknown as { _handle?: { fd?: unknown } })._handle?.fd
      done(typeof fd === 'number' && fd >= 0 ? read(fd).pid ?? null : null)
    })
    sock.once('error', () => done(null))
  })
}

function refusal(verb: string, why: string, remedy: string): GateVerdict {
  return { admit: false, code: 'EOPERATOR', error: `${verb} acts for the operator, so the daemon did not take it: ${why}. ${remedy}` }
}

const AT_THE_SCREEN = 'Do it at the session’s screen, or from a terminal of your own outside any Mercury session'
const FROM_A_SESSION = `${AT_THE_SCREEN}; from inside a session, talk to the other seats on the crew board`

export async function gateControlRequest(needs: GateNeeds, peer: ControlPeer, op: string, raw: Record<string, unknown>): Promise<GateVerdict> {
  const caller = callerOf(op, raw.action)
  const unjudged: GateVerdict = { admit: true, passage: null }
  if (caller === undefined || caller === 'anyone') return unjudged
  if (!verifyControlAuth(typeof raw.auth === 'string' ? raw.auth : undefined, needs.controlKey)) {
    return { admit: false, code: 'EAUTH', error: `${op} rejected: this client didn't present the daemon control key` }
  }
  if (caller === 'keyholder') return unjudged
  if (peerRoad() === 'key-only') return { admit: true, passage: 'unread' }
  const verb = op === CONTROL_OP && typeof raw.action === 'string' ? `\`${raw.action}\`` : `\`${op}\``
  const remedy = caller === 'operator-or-own-session-report' ? FROM_A_SESSION : AT_THE_SCREEN
  if ('unread' in peer) return refusal(verb, `${peer.unread}, so it cannot be told apart from a Mercury session`, remedy)
  if (peer.pid === process.pid) return { admit: true, passage: { pid: peer.pid, session: null } }
  const runner = needs.runnerOf(peer.pid)
  if (runner !== undefined) {
    const own = caller === 'operator-or-own-runner' && typeof raw.sessionId === 'string' && readSessionWorkers()[runner]?.sessionId === raw.sessionId
    return own ? { admit: true, passage: { pid: peer.pid, session: raw.sessionId as string } } : refusal(verb, `it comes from runner ${runner} of this daemon, and that runner may not ${caller === 'operator-or-own-runner' ? 'act on another session' : 'send it'}`, remedy)
  }
  const service = needs.serviceOf(peer.pid)
  if (service !== undefined) {
    return caller === 'operator-or-own-runner' ? { admit: true, passage: { pid: peer.pid, session: null } } : refusal(verb, `it comes from ${service}, a service this daemon started, and a service may not send it`, remedy)
  }
  const key = `${peer.pid}:${peer.startedAtMs}`
  if (outside.has(key)) return { admit: true, passage: { pid: peer.pid, session: null } }
  const judged = await judgePeer(peer, new Set([process.pid, ...needs.daemonPids()]))
  if (judged.inside === null) {
    rememberOutside(key)
    return { admit: true, passage: { pid: peer.pid, session: null } }
  }
  if (caller === 'operator-or-own-session-report' && judged.session !== null && isOutsideReportOrigin(raw.origin) && raw.targetSessionId === judged.session) {
    return { admit: true, passage: { pid: peer.pid, session: judged.session } }
  }
  if ((await planeServerPid()) === peer.pid && peer.pid !== process.pid) return { admit: true, passage: 'plane' }
  return refusal(verb, `process ${peer.pid} cannot be the operator — ${judged.inside}`, remedy)
}

const SENDER_MAX = 200

export async function stampedReport(origin: OutsideReportOrigin, passage: GatePassage): Promise<OutsideReportOrigin> {
  if (passage === 'plane' || passage === null) return origin
  const clip = (words: string): string => words.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, SENDER_MAX)
  if (passage === 'unread') return { ...origin, sender: clip(`${origin.sender} via a process the daemon could not read`) }
  const command = (await processCommand(passage.pid)) ?? 'a process'
  return { ...origin, sender: clip(passage.session === null ? `${origin.sender} via ${command}, process ${passage.pid}` : `${command}, process ${passage.pid} of this session`) }
}
