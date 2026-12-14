import { agyExemptGeneration } from '../../platform/environment/agyRunGeneration.js'

import net from 'node:net'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs'
import {
  readFile,
  unlink,
  chmod,
  stat,
} from 'node:fs/promises'
import { loadavg, platform } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { durableAtomicPublish } from '../../platform/substrate/durablePublish.js'
import { acquirePidLock, noteLockRelease, releasePidLock } from '../../platform/substrate/pidLock.js'
import { daemonDir, daemonStatePath, readDaemonState, type DaemonState } from './daemonState.js'
import { directoryIdentity } from './directoryIdentity.js'
import { isProcessAlive } from './ownerWatch.js'
import { lockHeldByLivePidSync } from './planeRecords.js'
import { availableCores } from '../../platform/processes/availableCores.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { defaultMercuryTempBase, localIpcDoorKind, mercuryTempDirName, posixFileModesApply } from '../../platform/host-os/files.js'
import { errorMessage, getErrnoCode } from '../../platform/errors/errors.js'
import { recordSpawnExit } from '../roster/spawnLedger.js'
import { daemonHomeStands, ensureDaemonHomeDir, publishInDaemonHome } from './daemonHome.js'
import {
  MERCURY_DAEMON_PROTO,
  MIN_PROTO,
  encodeFrame,
  verbBornAt,
  type DaemonReply,
  type DaemonReplyTo,
  type DaemonRequest,
} from './protocol.js'
import { SESSION_VERBS, type SessionVerbRow } from '../runner-wire/sessionVerbs.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { peerKnock, type PeerKnock } from '../../platform/processes/peerDoor.js'
import type { PeerProcess } from '../../platform/processes/operatorCaller.js'
import { startTimeout, stopTimeout } from '../../platform/async/timers.js'

declare const MACRO: { VERSION: string }

export { daemonDir, daemonStatePath, readDaemonState, type DaemonState }

const SUN_PATH_SAFE_MAX = 100

function controlTempFolder(): string {
  const folder = join(defaultMercuryTempBase(), mercuryTempDirName())
  let entry
  try {
    entry = lstatSync(folder, { throwIfNoEntry: false })
    if (!entry) {
      try {
        mkdirSync(folder, { mode: 0o700 })
      } catch (error) {
        if (getErrnoCode(error) !== 'EEXIST') throw error
      }
      entry = lstatSync(folder)
    }
  } catch (error) {
    throw new Error(`Cannot prepare the control socket folder ${folder}: ${errorMessage(error)}`)
  }
  if (!entry.isDirectory()) throw new Error(`Cannot use the control socket folder ${folder}: it must be a real directory, not a link or a file.`)
  if (entry.uid !== process.getuid?.()) throw new Error(`Cannot use the control socket folder ${folder}: it belongs to another user.`)
  if ((entry.mode & 0o022) !== 0) throw new Error(`Cannot use the control socket folder ${folder}: other users can write to it.`)
  return folder
}

function controlPathIn(dir: string, hostPlatform: string): string {
  if (hostPlatform === 'win32') {
    const h = createHash('sha1').update(directoryIdentity(dir).key).digest('hex').slice(0, 12)
    return `\\\\.\\pipe\\hermes-daemon-${h}`
  }
  const preferred = join(dir, 'control.sock')
  if (Buffer.byteLength(preferred, 'utf8') <= SUN_PATH_SAFE_MAX) return preferred
  const h = createHash('sha1').update(dir).digest('hex').slice(0, 12)
  return join(controlTempFolder(), `hermes-daemon-${h}.sock`)
}

export function controlSockPath(hostPlatform: string = platform()): string {
  const dir = daemonDir()
  if (hostPlatform === 'win32') mkdirSync(dir, { recursive: true })
  return controlPathIn(dir, hostPlatform)
}

const PLANE_HOME_HASH = /^hermes-daemon-([0-9a-f]+)\.sock$/

function planeHomeHash(plane: string): string | null {
  return PLANE_HOME_HASH.exec(basename(plane))?.[1] ?? null
}

export function predecessorSockPath(pid: number, plane: string = controlSockPath()): string {
  const path = `${plane}.${pid}`
  if (localIpcDoorKind() === 'named-pipe' || Buffer.byteLength(path) <= SUN_PATH_SAFE_MAX) return path
  const hash = planeHomeHash(plane)
  return join(dirname(plane), hash === null ? `${pid}.sock` : `${hash}.${pid}.sock`)
}

function daemonSockPath(pid: number, plane: string = controlSockPath()): string {
  return localIpcDoorKind() === 'named-pipe' ? plane : predecessorSockPath(pid, plane)
}

export function ownControlSockPath(): string {
  return daemonSockPath(process.pid)
}

function recordedControlPath(dir: string, path: string, hostPlatform: string): string {
  return hostPlatform !== 'win32' && planeHomeHash(path) !== null ? controlPathIn(dir, hostPlatform) : path
}

function reachIn(dir: string): { path: string; key: string } | null {
  let path: string
  let key: string
  try {
    const state = JSON.parse(readFileSync(join(dir, 'daemon.json'), 'utf8')) as DaemonState
    if (typeof state.controlSock !== 'string' || !Number.isInteger(state.pid) || state.pid <= 0 || !isProcessAlive(state.pid)) return null
    path = state.controlSock
    key = readFileSync(join(dir, 'control.key'), 'utf8').trim()
  } catch (error) {
    passedOver(error)
    return null
  }
  return key === '' ? null : { path: recordedControlPath(dir, path, platform()), key }
}

export function predecessorSockPidOf(entry: string, plane: string = controlSockPath()): number | null {
  const name = basename(plane)
  if (entry.startsWith(`${name}.`)) {
    const tail = /^(\d+)$/.exec(entry.slice(name.length + 1))
    return tail === null ? null : Number(tail[1])
  }
  const hash = planeHomeHash(plane)
  const short = (hash === null ? /^(\d+)\.sock$/ : new RegExp(`^${hash}\\.(\\d+)\\.sock$`)).exec(entry)
  return short === null ? null : Number(short[1])
}

export function controlConnectPath(hostPlatform: string = platform()): string {
  let recorded: string | undefined
  try {
    const state = JSON.parse(readFileSync(daemonStatePath(), 'utf8')) as DaemonState
    const local = typeof state.controlSock === 'string' && (hostPlatform === 'win32'
      ? state.controlSock.startsWith('\\\\.\\pipe\\hermes-daemon-') && /^[0-9a-f]{12}$/.test(state.controlSock.slice('\\\\.\\pipe\\hermes-daemon-'.length))
      : state.controlSock.startsWith('/'))
    if (local && Number.isInteger(state.pid) && state.pid > 0 && isProcessAlive(state.pid)) recorded = state.controlSock
  } catch (error) {
    passedOver(error)
  }
  return recorded === undefined ? controlSockPath(hostPlatform) : recordedControlPath(daemonDir(), recorded, hostPlatform)
}

export function controlKeyPath(): string {
  return join(daemonDir(), 'control.key')
}



export async function writeDaemonState(
  state: DaemonState,
): Promise<void> {
  try {
    if (!daemonHomeStands('the daemon record')) return
    publishInDaemonHome('the daemon record', daemonStatePath(), JSON.stringify(state, null, 2))
  } catch (e) {
    logForDebugging(`[daemon] could not write the daemon record: ${e}`)
  }
}

export function markDaemonStoppingSync(now = Date.now()): boolean {
  if (!daemonHomeStands('the daemon record')) return false
  const path = daemonStatePath()
  let current: DaemonState
  try {
    current = JSON.parse(readFileSync(path, 'utf8')) as DaemonState
  } catch (error) {
    passedOver(error)
    return false
  }
  if (current?.pid !== process.pid) return false
  try {
    return publishInDaemonHome('the daemon record', path, JSON.stringify({ ...current, state: 'stopping', stoppingAt: now }, null, 2)) === 'published'
  } catch (e) {
    logForDebugging(`[daemon] could not mark the daemon record stopping: ${e}`)
    return false
  }
}

export function ownsControlPlaneSync(): boolean {
  try {
    const raw = JSON.parse(readFileSync(daemonStatePath(), 'utf8')) as { pid?: number }
    return raw?.pid === process.pid
  } catch (error) {
    passedOver(error)
    return false
  }
}

export async function reassertControlKey(key: string): Promise<void> {
  try {
    if (!daemonHomeStands('the control key')) return
    publishInDaemonHome('the control key', controlKeyPath(), key, { mode: 0o600 })
  } catch (e) {
    logForDebugging(`[daemon] control-key reassert failed: ${e}`)
  }
}

export async function clearDaemonState(): Promise<void> {
  if (!ownsControlPlaneSync()) return
  await unlink(daemonStatePath()).catch(passedOver)
}

export async function clearDeadDaemonRecords(): Promise<void> {
  await unlink(daemonStatePath()).catch(passedOver)
  await unlink(join(daemonDir(), 'daemon.lock')).catch(passedOver)
  await unlink(controlKeyPath()).catch(passedOver)
}

export async function clearControlKey(): Promise<void> {
  if (!ownsControlPlaneSync()) return
  await unlink(controlKeyPath()).catch(passedOver)
}

export function daemonExitTeardownSync(reason: string, exitCode?: number): void {
  const keptFiles: string[] = []
  const files = ownsControlPlaneSync() ? [controlKeyPath(), daemonStatePath()] : []
  if (lockHeldByLivePidSync() === process.pid) files.push(daemonLockPath())
  for (const p of files) {
    try {
      unlinkSync(p)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        keptFiles.push(`${basename(p)}:${(e as NodeJS.ErrnoException).code ?? 'EUNKNOWN'}`)
      }
    }
  }
  recordSpawnExit({
    kind: 'daemon',
    event: 'exit',
    id: 'daemon',
    pid: process.pid,
    reason: keptFiles.length > 0 ? `${reason} (sweep-failed: ${keptFiles.join(', ')})` : reason,
  })
  if (reason === 'exit-before-teardown') {
    try {
      process.stderr.write(
        `[daemon] exit (code ${exitCode ?? process.exitCode ?? '?'}) WITHOUT a shutdown road — no signal, no shutdown RPC, no crash handler spoke; records ${keptFiles.length > 0 ? `KEPT (${keptFiles.join(', ')})` : 'swept'}. Re-run under node --trace-exit to name the exit site.\n`,
      )
    } catch (error) {
      passedOver(error)
    }
  }
}


export async function mintControlKey(): Promise<string> {
  const key = randomBytes(32).toString('hex')
  ensureDaemonHomeDir(daemonDir())
  await durableAtomicPublish(controlKeyPath(), key, { mode: 0o600, parent: 'must-stand' })
  await chmod(controlKeyPath(), 0o600).catch(async (err: unknown) => {
    if (!posixFileModesApply()) return
    const path = controlKeyPath()
    const code = getErrnoCode(err) ?? errorMessage(err)
    let owner: number
    try {
      owner = (await stat(path)).uid
    } catch (statErr) {
      console.error(`[daemon] the control key ${path} could not be made private (${code}) and its owner could not be read (${getErrnoCode(statErr) ?? errorMessage(statErr)}), so it is used as it was written`)
      return
    }
    if (owner !== process.getuid?.()) {
      throw new Error(`the control key ${path} belongs to another user and could not be made private (${code}) — remove it and start the daemon again`)
    }
    console.error(`[daemon] the control key ${path} could not be made private (${code}): its filesystem takes no file mode`)
  })
  return key
}

export async function readControlKey(): Promise<string | null> {
  try {
    return (await readFile(controlKeyPath(), 'utf8')).trim() || null
  } catch (error) {
    passedOver(error)
    return null
  }
}

export async function readLiveControlKey(): Promise<string | null> {
  try {
    return (await readFile(controlKeyPath(), 'utf8')).trim() || null
  } catch (error) {
    if (getErrnoCode(error) === 'ENOENT') return null
    throw error
  }
}

let controlKeyMemo: string | null = null
export function clearControlKeyMemo(): void {
  controlKeyMemo = null
}
async function controlKeyForStamp(): Promise<string | null> {
  if (controlKeyMemo !== null) {
    controlSocketCensus.keyMemoHits++
    return controlKeyMemo
  }
  controlSocketCensus.keyReads++
  const key = await readControlKey()
  if (key !== null) controlKeyMemo = key
  return key
}
let lastUnreachableAt = 0
export function daemonLastUnreachableAt(): number {
  return lastUnreachableAt
}
export const controlSocketCensus = { keyReads: 0, keyMemoHits: 0, eauthRetries: 0, waitsExtended: 0, waitsEndedDead: 0, waitsEndedIdle: 0 }

let boxReadingForTesting: { load1: number; cores: number } | null = null

export function setBoxReadingForTesting(reading: { load1: number; cores: number } | null): void {
  boxReadingForTesting = reading
}

export function answerCeilingMs(timeoutMs: number, box: { load1: number; cores: number } = boxReadingForTesting ?? { load1: loadavg()[0] ?? 0, cores: availableCores() }): number {
  const perCore = box.cores > 0 && Number.isFinite(box.load1) ? box.load1 / box.cores : 0
  return Math.round(timeoutMs * Math.max(1, perCore))
}

export function verifyControlAuth(
  presented: string | undefined,
  serverKey: string | null,
): boolean {
  if (!presented || !serverKey) return false
  if (presented.length !== serverKey.length) return false
  let diff = 0
  for (let i = 0; i < serverKey.length; i++) {
    diff |= presented.charCodeAt(i) ^ serverKey.charCodeAt(i)
  }
  return diff === 0
}


const ALIASED_SESSION_ROWS = (Object.values(SESSION_VERBS) as readonly SessionVerbRow[])
  .filter(
    (row): row is SessionVerbRow & { daemon: { op: string; legacyOp: string; bornAt?: number; bornOrder?: number } } =>
      row.daemon?.legacyOp !== undefined,
  )
  .sort((a, b) => (a.daemon.bornOrder ?? 0) - (b.daemon.bornOrder ?? 0))

const AUTH_STAMPED_OPS: ReadonlySet<string> = new Set(
  (Object.values(SESSION_VERBS) as readonly SessionVerbRow[]).flatMap(row =>
    row.daemon === undefined || row.daemon.caller === 'anyone' ? [] : [row.daemon.op, ...(row.daemon.legacyOp === undefined ? [] : [row.daemon.legacyOp])],
  ),
)

const SESSION_OP_DOWNGRADES: Readonly<Record<string, { legacyOp: string; bornAt: number }>> = Object.fromEntries(
  ALIASED_SESSION_ROWS.map(row => [row.daemon.op, { legacyOp: row.daemon.legacyOp, bornAt: row.daemon.bornAt ?? 3 }]),
)

export const SESSION_OP_ALIASES: Readonly<Record<string, string>> = Object.fromEntries(
  ALIASED_SESSION_ROWS.map(row => [row.daemon.legacyOp, row.daemon.op]),
)

export function sessionOpWireFrame<T extends { op: string; proto?: number }>(outbound: T): T {
  const proto = outbound.proto ?? MERCURY_DAEMON_PROTO
  const downgrade = Object.hasOwn(SESSION_OP_DOWNGRADES, outbound.op) ? SESSION_OP_DOWNGRADES[outbound.op] : undefined
  const old = downgrade !== undefined && proto < downgrade.bornAt ? downgrade.legacyOp : undefined
  if (old === undefined) return outbound
  const frame = { ...outbound, op: old } as T & { workerId?: string; runnerId?: string }
  if (old === SESSION_VERBS.sessionRelease.daemon.legacyOp && typeof frame.runnerId === 'string') {
    frame.workerId = frame.runnerId
    delete frame.runnerId
  }
  return frame
}

export function normalizeSessionOpReply(reply: DaemonReply): DaemonReply {
  if (!('op' in reply) || typeof reply.op !== 'string') return reply
  let out: DaemonReply & { op: string } = reply
  if (Object.hasOwn(SESSION_OP_ALIASES, out.op)) {
    out = { ...out, op: SESSION_OP_ALIASES[out.op]! } as DaemonReply & { op: string }
  }
  const fielded = out as DaemonReply & { workerId?: string; runnerId?: string }
  if (typeof fielded.workerId === 'string' && fielded.runnerId === undefined) {
    return { ...fielded, runnerId: fielded.workerId } as DaemonReply
  }
  return out
}


let negotiated: { proto: number; version: string | null } | null = null

export function noteDaemonProto(proto: number, version?: string | null): void {
  if (!Number.isInteger(proto) || proto < MIN_PROTO) return
  negotiated = { proto, version: version ?? negotiated?.version ?? null }
}

export function negotiatedDaemonProto(): { proto: number; version: string | null } | null {
  return negotiated === null ? null : { ...negotiated }
}

export function forgetDaemonProtoForTesting(): void {
  negotiated = null
}

function protoToStamp(): number {
  if (negotiated === null) return MERCURY_DAEMON_PROTO
  return Math.max(MIN_PROTO, Math.min(MERCURY_DAEMON_PROTO, negotiated.proto))
}

export type DaemonRpcRequest = DaemonRequest extends infer R
  ? R extends { proto: number }
    ? Omit<R, 'proto'> & { proto?: number }
    : R
  : never

export async function daemonControlRpc<Op extends DaemonRpcRequest['op']>(
  req: DaemonRpcRequest & { op: Op },
  opts?: RpcOptions,
): Promise<DaemonReplyTo<Op> & Answered>
export async function daemonControlRpc(
  req: DaemonRpcRequest,
  opts: RpcOptions = {},
): Promise<DaemonReply & Answered> {
  const timeoutMs = opts.timeoutMs ?? 2000
  const elsewhere = opts.daemonDir === undefined ? undefined : reachIn(opts.daemonDir)
  if (elsewhere === null) return { ok: false, code: 'ENOCONN', error: `no Mercury daemon answers for ${opts.daemonDir}`, frameWritten: false }
  const asking = { ...(opts.host === undefined ? {} : { host: opts.host }), ...(opts.knowHost === true ? { knowHost: true } : {}) }
  const path = elsewhere?.path ?? opts.path ?? (opts.host === undefined ? undefined : daemonSockPath(opts.host.pid))
  let door: { path?: string; host?: PeerProcess; knowHost?: boolean } = { ...(path === undefined ? {} : { path }), ...asking }
  const outbound: DaemonRpcRequest & { proto?: number; auth?: string } = { ...req }
  if (outbound.op === SESSION_VERBS.sessionAdmit.daemon.op) outbound.agyGeneration = agyExemptGeneration()
  const oldest = opts.bornAt ?? MIN_PROTO
  const stamped = AUTH_STAMPED_OPS.has(req.op)
  if (stamped) {
    outbound.proto = Math.max(protoToStamp(), oldest)
    const key = elsewhere?.key ?? (await controlKeyForStamp())
    if (key) outbound.auth = key
  } else if (outbound.proto === undefined) {
    outbound.proto = Math.max(protoToStamp(), oldest)
  }

  let reply = await rpcOnce(sessionOpWireFrame(outbound), timeoutMs, door)
  if (!reply.ok && reply.code === 'ENOCONN') lastUnreachableAt = Date.now()
  if (stamped && elsewhere === undefined && !reply.ok && reply.code === 'EAUTH') {
    const stale = outbound.auth
    clearControlKeyMemo()
    const fresh = await controlKeyForStamp()
    if (fresh !== null && fresh !== stale) {
      controlSocketCensus.eauthRetries++
      outbound.auth = fresh
      reply = await rpcOnce(sessionOpWireFrame(outbound), timeoutMs, door)
      if (!reply.ok && reply.code === 'ENOCONN') lastUnreachableAt = Date.now()
    }
  }
  if (!reply.ok && reply.code === 'EREDIRECT' && Number.isInteger(reply.host) && reply.host! > 0) {
    door = { path: predecessorSockPath(reply.host!), ...asking }
    reply = await rpcOnce(sessionOpWireFrame(outbound), timeoutMs, door)
    if (!reply.ok && reply.code === 'EREDIRECT') reply = { ok: false, code: 'EREFUSED', error: `the earlier daemon (process ${reply.host ?? '?'}) sent this request on again; Mercury follows a daemon's redirect once` }
  }
  if (
    opts.protoRetry !== false &&
    !reply.ok &&
    reply.code === 'EPROTO' &&
    typeof reply.serverProto === 'number' &&
    Number.isInteger(reply.serverProto) &&
    reply.serverProto >= oldest &&
    reply.serverProto < (outbound.proto ?? MERCURY_DAEMON_PROTO)
  ) {
    if (door.path === undefined) noteDaemonProto(reply.serverProto, reply.serverVersion ?? null)
    logForDebugging(
      `[daemon] ${req.op}: daemon speaks proto ${reply.serverProto} (this build ${MERCURY_DAEMON_PROTO}) — re-sent in its dialect`,
    )
    return speakProtoGap(req, normalizeSessionOpReply(await rpcOnce(sessionOpWireFrame({ ...outbound, proto: reply.serverProto }), timeoutMs, door)))
  }
  return speakProtoGap(req, normalizeSessionOpReply(reply))
}


export function restartDaemonWords(binary = 'mercury'): string {
  return `restart the daemon: \`${binary} daemon restart\``
}

function isUnknownVerbShape(error: string, action?: string): boolean {
  if (/^unknown op\b/i.test(error)) return true
  return action !== undefined && /requires \{ action:/.test(error) && !error.includes(`|${action}|`) && !error.includes(`|${action},`) && !error.includes(`action: ${action}`)
}

export function olderDaemonRefusalLine(verb: string, needs: number, daemon: { proto: number; version: string | null } | null): string {
  const who =
    daemon === null
      ? 'the daemon is an older build'
      : `the daemon is an older build (protocol ${daemon.proto}${daemon.version !== null ? `, v${daemon.version}` : ''}; this Mercury speaks ${MERCURY_DAEMON_PROTO})`
  return `${who}: \`${verb}\` needs protocol ${needs} · ${restartDaemonWords()}`
}

function speakProtoGap(req: DaemonRpcRequest, reply: DaemonReply): DaemonReply {
  if (reply.ok || reply.code !== 'EUNKNOWN') return reply
  const action = typeof (req as { action?: unknown }).action === 'string' ? (req as { action: string }).action : undefined
  if (!isUnknownVerbShape(reply.error, action)) return reply
  const needs = verbBornAt(req.op, action)
  if (negotiated !== null && negotiated.proto >= needs) return reply
  const verb = action !== undefined ? `${req.op} ${action}` : req.op
  return { ...reply, error: olderDaemonRefusalLine(verb, needs, negotiated), refusal: 'daemon-older' }
}

export async function confirmsDaemonHost(dir: string, path: string, host: PeerProcess, state: DaemonState, predecessor: number | null): Promise<boolean> {
  const plane = controlPathIn(dir, platform())
  if (state.pid !== host.pid || state.controlSock !== plane || path !== daemonSockPath(host.pid, plane)) return false
  const op = SESSION_VERBS.hello.daemon.op
  const reply = await rpcOnce({ op, proto: MERCURY_DAEMON_PROTO }, 2000, { path, host, probe: true })
  return reply.ok === true && reply.op === op && reply.ready === true && reply.proto === state.proto && reply.proto >= SESSION_VERBS.phoneDoorStandby.daemon.bornAt &&
    reply.pid === host.pid && reply.startedAt === state.startedAt && reply.buildTree === state.buildTree && reply.version === state.version &&
    (predecessor === null || (Array.isArray(reply.predecessorPids) && reply.predecessorPids.includes(predecessor)))
}

function daemonServes(timeoutMs: number, path: string | undefined): Promise<{ serves: boolean; working: number | null }> {
  return rpcOnce({ op: 'ping', proto: protoToStamp() } as DaemonRequest & { proto?: number }, timeoutMs, { probe: true, ...(path === undefined ? {} : { path }) }).then(reply => {
    const working = (reply as { working?: unknown }).working
    return { serves: reply.ok === true, working: typeof working === 'number' && Number.isFinite(working) ? working : null }
  })
}

type RpcOptions = { timeoutMs?: number; protoRetry?: boolean; bornAt?: number; path?: string; host?: PeerProcess; knowHost?: boolean; daemonDir?: string }
type Answered = { frameWritten?: boolean; answeredBy?: PeerProcess }

const HOST_START_SLACK_MS = 1000

function rpcOnce(outbound: DaemonRpcRequest & { proto?: number; auth?: string }, timeoutMs: number, opts: { probe?: boolean; path?: string; host?: PeerProcess; knowHost?: boolean } = {}): Promise<DaemonReply & Answered> {
  return new Promise<DaemonReply & Answered>(resolve => {
    let settled = false
    let frameWritten = false
    let answeredBy: PeerProcess | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const startedAt = Date.now()
    const ceilingMs = opts.probe === true ? timeoutMs : answerCeilingMs(timeoutMs)
    let line: PeerKnock | undefined
    const finish = (reply: DaemonReply, transportFailure = false) => {
      if (settled) return
      settled = true
      if (timer !== undefined) stopTimeout(timer)
      try {
        line?.destroy()
      } catch (error) {
        passedOver(error)
      }
      resolve(transportFailure ? { ...reply, frameWritten } : reply)
    }
    const expired = (): void => {
      finish({ ok: false, code: 'ETIMEOUT', error: `daemon did not answer within ${Date.now() - startedAt}ms (ETIMEOUT)` }, true)
    }
    const arm = (ms: number): void => {
      timer = startTimeout(() => {
        if (settled) return
        if (opts.probe === true || !frameWritten) {
          expired()
          return
        }
        void daemonServes(timeoutMs, opts.path).then(pong => {
          if (settled) return
          if (!pong.serves) {
            controlSocketCensus.waitsEndedDead++
            expired()
            return
          }
          if (pong.working !== null) {
            if (pong.working === 0) {
              controlSocketCensus.waitsEndedIdle++
              expired()
              return
            }
            controlSocketCensus.waitsExtended++
            arm(timeoutMs)
            return
          }
          const left = ceilingMs - (Date.now() - startedAt)
          if (left <= 0) {
            expired()
            return
          }
          controlSocketCensus.waitsExtended++
          arm(Math.min(timeoutMs, left))
        })
      }, ms)
      timer.unref?.()
    }

    const collected: Buffer[] = []
    const unreachable = (err: Error): void => {
      logForDebugging(`[daemon] control RPC transport error: ${err}`)
      finish({
        ok: false,
        code: 'ENOCONN',
        error: `daemon unreachable (${(err as NodeJS.ErrnoException).code ?? 'ENOCONN'})`,
      }, true)
    }
    const hear = (sock: net.Socket): void => {
      sock.on('data', (chunk: Buffer) => {
        collected.push(chunk)
        const joined = Buffer.concat(collected)
        const nl = joined.indexOf(10)
        if (nl < 0) return
        const reply = joined.subarray(0, nl).toString('utf8')
        try {
          finish({ ...(JSON.parse(reply) as DaemonReply), ...(answeredBy === undefined ? {} : { answeredBy }) } as DaemonReply)
        } catch {
          finish({ ok: false, code: 'EBADMSG', error: 'malformed daemon reply' }, true)
        }
      })
      sock.on('error', unreachable)
      sock.on('close', () => {
        finish({ ok: false, code: 'ENOCONN', error: 'daemon closed without a reply (ENOCONN)' }, true)
      })
    }
    const send = (sock: net.Socket): void => {
      frameWritten = true
      sock.write(encodeFrame(outbound))
    }
    const path = opts.path ?? controlConnectPath()

    arm(timeoutMs)

    const host = opts.host
    if (host === undefined && opts.knowHost !== true) {
      const sock = net.connect(path)
      line = sock
      hear(sock)
      sock.on('connect', () => {
        if (!settled) send(sock)
      })
    } else {
      line = peerKnock(path, timeoutMs, (sock, read) => {
        if (settled) {
          sock.destroy()
          return
        }
        hear(sock)
        const named = 'unread' in read ? undefined : read
        if (host !== undefined && (named === undefined || named.pid !== host.pid || Math.abs(named.startedAtMs - host.startedAtMs) > HOST_START_SLACK_MS)) {
          finish({ ok: false, code: 'EHOST', error: 'the daemon that answered is not the one that hosts this session' })
          return
        }
        answeredBy = named
        send(sock)
      }, unreachable)
    }
  })
}


export function mintDaemonIdentity(): string {
  return `hermes-daemon-${randomUUID()}`
}

function daemonLockPath(): string {
  return join(daemonDir(), 'daemon.lock')
}

export interface DaemonLock {
  release: () => Promise<void>
}

export async function acquireDaemonLock(): Promise<DaemonLock | null> {
  ensureDaemonHomeDir(daemonDir())
  const lockPath = daemonLockPath()
  const owner = mintDaemonIdentity()
  const res = await acquirePidLock(lockPath, owner, {
    liveness: 'assume-alive',
    extra: { id: owner, startedAt: Date.now() },
  })
  if (!res.held) {
    if (!res.by) logForDebugging('[daemon] the daemon lock is unavailable')
    return null
  }
  return {
    release: async () => {
      noteLockRelease(`daemon lock ${lockPath}`, await releasePidLock(lockPath, owner))
    },
  }
}

export function currentVersion(): string {
  try {
    return typeof MACRO !== 'undefined' && typeof MACRO.VERSION === 'string'
      ? MACRO.VERSION
      : 'unknown'
  } catch (error) {
    passedOver(error)
    return 'unknown'
  }
}
