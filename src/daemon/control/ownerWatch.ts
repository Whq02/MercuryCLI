
import { execFile, spawnSync } from 'node:child_process'
import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import { subprocessEnv } from '../../platform/processes/subprocessEnv.js'
import { fstatSync, readFileSync } from 'node:fs'
import { Socket } from 'node:net'
import { passedOver, passedOverAs } from '../../platform/errors/passedOver.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'
import { startInterval, startTimeout, stopInterval, stopTimeout } from '../../platform/async/timers.js'
import { processStartProbeKind } from '../../platform/host-os/processes.js'
import { loadNativePack } from '../../platform/native/loader.js'

export const OWNER_PID_ENV = 'MERCURY_DAEMON_OWNER_PID'

export const OWNER_FD_ENV = 'MERCURY_DAEMON_OWNER_FD'

const START_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$/

export function isProcessStartInstant(token: string | null | undefined): boolean {
  return typeof token === 'string' && START_INSTANT.test(token.trim())
}

function windowsStart(pid: number, like?: string | null): string | null {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0xffffffff) return null
  const legacy = !!like && !isProcessStartInstant(like)
  if (pid === process.pid && !legacy) {
    const known = startTokenCache.get(pid)
    if (known !== undefined) return known.token
  }
  try {
    const pack = loadNativePack('tty')
    if (pack.state !== 'ok') return null
    const { gone, start, reason } = pack.addon.processStart(pid, legacy)
    if (reason !== undefined) return null
    if (gone === true && start === undefined) return ''
    if (gone !== false || typeof start !== 'string' || !start.trim()) return null
    if (legacy) return start.trim().replace(/\s+/g, ' ') === like.trim().replace(/\s+/g, ' ') ? like : start.trim()
    if (!isProcessStartInstant(start) || !/\.\d{7}Z$/.test(start) || !Number.isFinite(Date.parse(start))) return null
    const atCimPrecision = `${start.slice(0, -2)}0Z`
    return ownStartTokenNoted(pid, atCimPrecision)
  } catch (error) {
    passedOver(error)
    return null
  }
}

const LINUX_CLOCK_TICKS_PER_SECOND = 100
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
let linuxBootSeconds: number | null = null

function linuxBootTime(): number | null {
  if (linuxBootSeconds !== null) return linuxBootSeconds
  try {
    const line = readFileSync('/proc/stat', 'utf8').split('\n').find(row => row.startsWith('btime '))
    const seconds = line === undefined ? Number.NaN : Number(line.slice(6).trim())
    if (!Number.isFinite(seconds)) return null
    linuxBootSeconds = seconds
    return seconds
  } catch (error) {
    passedOver(error)
    return null
  }
}

function lstartWords(at: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${WEEKDAYS[at.getDay()]} ${MONTH_NAMES[at.getMonth()]} ${String(at.getDate()).padStart(2, ' ')} ${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())} ${at.getFullYear()}`
}

function linuxProcessStartToken(pid: number, read: (path: string) => string = path => readFileSync(path, 'utf8'), bootSeconds: number | null = linuxBootTime()): string | null {
  let stat: string
  try {
    stat = read(`/proc/${pid}/stat`)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ESRCH' ? '' : null
  }
  const closing = stat.lastIndexOf(')')
  if (closing < 0 || bootSeconds === null) return null
  const fields = stat.slice(closing + 1).trim().split(/\s+/)
  const startTicks = Number(fields[19])
  if (!Number.isFinite(startTicks)) return null
  return lstartWords(new Date((bootSeconds + Math.floor(startTicks / LINUX_CLOCK_TICKS_PER_SECOND)) * 1000))
}

export function getProcessStartToken(pid: number, like?: string | null): string | null {
  if (processStartProbeKind() === 'win32-native') return windowsStart(pid, like)
  return ownStartTokenNoted(pid, readStartToken(pid))
}

export function getProcessStartInstant(pid: number): string | null {
  return getProcessStartToken(pid)
}

function readStartToken(pid: number): string | null {
  try {
    const probe = processStartProbeKind()
    if (probe === 'linux-proc') return invalidateDeadStartToken(pid, linuxProcessStartToken(pid))
    const r = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      windowsHide: true,
      encoding: 'utf-8',
      timeout: 2000,
      env: { ...subprocessEnv(), LC_ALL: 'C' },
    })
    if (r.error) return null
    if (r.status !== 0) return invalidateDeadStartToken(pid, '')
    const s = (r.stdout || '').trim()
    return invalidateDeadStartToken(pid, s)
  } catch (error) {
    passedOver(error)
    return null
  }
}

export function getProcessStartTokenAsync(pid: number, like?: string | null): Promise<string | null> {
  if (processStartProbeKind() === 'win32-native') return Promise.resolve(windowsStart(pid, like))
  if (pid !== process.pid) return probeStartToken(pid)
  const known = startTokenCache.get(pid)
  if (known !== undefined) return Promise.resolve(known.token)
  const flying = startTokenInflight.get(pid)
  if (flying !== undefined) return flying
  const asked: Promise<string | null> = probeStartToken(pid).then(token => {
    if (startTokenInflight.get(pid) === asked) startTokenInflight.delete(pid)
    return ownStartTokenNoted(pid, token)
  })
  startTokenInflight.set(pid, asked)
  return asked
}

export function getProcessStartInstantAsync(pid: number): Promise<string | null> {
  return getProcessStartTokenAsync(pid)
}

function probeStartToken(pid: number): Promise<string | null> {
  const probe = processStartProbeKind()
  return new Promise<string | null>(resolve => {
    const unknownErr = (err: unknown): boolean => {
      const e = err as NodeJS.ErrnoException & { killed?: boolean }
      return e?.code === 'ENOENT' || e?.killed === true
    }
    try {
      if (probe === 'linux-proc') {
        resolve(linuxProcessStartToken(pid))
        return
      }
      execFile(
        'ps',
        ['-o', 'lstart=', '-p', String(pid)],
        { windowsHide: true, encoding: 'utf-8', timeout: 3000, env: { ...subprocessEnv(), LC_ALL: 'C' } },
        (err, stdout) => {
          if (err && unknownErr(err)) {
            resolve(null)
            return
          }
          if (err) {
            resolve('')
            return
          }
          const s = (stdout || '').trim()
          resolve(s.length > 0 ? s : '')
        },
      )
    } catch {
      resolve(null)
    }
  }).then(token => invalidateDeadStartToken(pid, token))
}

const startTokenCache = new Map<number, { token: string; at: number }>()
const startTokenInflight = new Map<number, Promise<string | null>>()

function forgetStartTokens(pid: number): void {
  startTokenCache.delete(pid)
  startTokenInflight.delete(pid)
}

function invalidateDeadStartToken(pid: number, token: string | null): string | null {
  if (token === '') forgetStartTokens(pid)
  return token
}

function ownStartTokenNoted(pid: number, token: string | null): string | null {
  if (pid !== process.pid) return token
  if (token) startTokenCache.set(pid, { token, at: Date.now() })
  else forgetStartTokens(pid)
  return token
}

const PROCESS_START_CACHE_MS = 3000
const PROCESS_START_PROBE_TIMEOUT_MS = 1500

type StartProbeResult = { kind: 'reply'; code: number; stdout: string; stderr: string } | { kind: 'unstarted' | 'failed' | 'timeout' }

async function runStartProbe(args: string[], deadline: number): Promise<StartProbeResult> {
  const remaining = Math.ceil(deadline - performance.now())
  if (remaining <= 0) return { kind: 'timeout' }
  return new Promise<StartProbeResult>(resolve => {
    let settled = false
    let child: ReturnType<typeof execFile> | undefined
    const finish = (result: StartProbeResult): void => {
      if (settled) return
      settled = true
      stopTimeout(timer)
      resolve(result)
    }
    const timer = startTimeout(() => {
      finish({ kind: 'timeout' })
      try { child?.kill('SIGKILL') } catch (error) { passedOver(error) }
    }, remaining)
    try {
      child = execFile('ps', args, {
        encoding: 'utf-8', timeout: remaining, killSignal: 'SIGKILL', windowsHide: true,
        env: { ...subprocessEnv(), LC_ALL: 'C' },
      }, (error, stdout, stderr) => {
        if (error && (error.killed || typeof error.code !== 'number')) {
          finish({ kind: error.killed ? 'timeout' : child?.pid === undefined ? 'unstarted' : 'failed' })
          return
        }
        finish({ kind: 'reply', code: typeof error?.code === 'number' ? error.code : 0, stdout, stderr })
      })
      if (child.pid === undefined) finish({ kind: 'unstarted' })
    } catch {
      finish({ kind: 'unstarted' })
    }
  })
}

function parseStartBatch(pids: readonly number[], reply: StartProbeResult): Map<number, string | null> | null {
  if (reply.kind !== 'reply' || reply.stderr.trim() || (reply.code !== 0 && (reply.code !== 1 || reply.stdout.trim()))) return null
  const tokens = new Map<number, string | null>(pids.map(pid => [pid, '']))
  const seen = new Set<number>()
  for (const line of reply.stdout.split('\n')) {
    if (!line.trim()) continue
    const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(line)
    if (!match) return null
    const pid = Number(match[1])
    if (!tokens.has(pid) || seen.has(pid)) return null
    seen.add(pid)
    tokens.set(pid, match[2]!.trim() || null)
  }
  return tokens
}

async function probeStartTokens(pids: readonly number[], patienceMs: number): Promise<Map<number, string | null>> {
  if (processStartProbeKind() === 'linux-proc') return new Map(pids.map(pid => [pid, linuxProcessStartToken(pid)]))
  const deadline = performance.now() + patienceMs
  const reply = await runStartProbe(['-o', 'pid=', '-o', 'lstart=', '-p', pids.join(',')], deadline)
  const batch = parseStartBatch(pids, reply)
  if (batch) return batch
  if (reply.kind === 'timeout' || performance.now() >= deadline) return new Map(pids.map(pid => [pid, null]))
  const tokens = new Map<number, string | null>()
  for (const pid of pids) {
    const single = await runStartProbe(['-o', 'lstart=', '-p', String(pid)], deadline)
    const token = single.kind !== 'reply' ? null : single.code === 0 ? single.stdout.trim() : single.code === 1 && !single.stderr.trim() ? '' : null
    tokens.set(pid, token)
  }
  return tokens
}

export async function getProcessStartTokensAsync(holders: readonly { pid: number; procStart?: string }[], maxAgeMs = PROCESS_START_CACHE_MS, patienceMs = PROCESS_START_PROBE_TIMEOUT_MS): Promise<Map<number, string | null>> {
  const expected = new Map<number, Set<string>>()
  for (const holder of holders) {
    if (!Number.isSafeInteger(holder.pid) || holder.pid <= 1) continue
    const tokens = expected.get(holder.pid) ?? new Set<string>()
    if (holder.procStart) tokens.add(holder.procStart)
    expected.set(holder.pid, tokens)
  }
  const result = new Map<number, string | null>()
  const pending: Promise<void>[] = []
  const missing: number[] = []
  const wait = (pid: number, probe: Promise<string | null>): void => { pending.push(probe.then(token => { result.set(pid, token) })) }
  for (const [pid, tokens] of expected) {
    if (!isProcessAlive(pid)) {
      forgetStartTokens(pid)
      result.set(pid, '')
      continue
    }
    if (processStartProbeKind() === 'win32-native') {
      const stamps = [...tokens]
      const mixed = stamps.some(isProcessStartInstant) && !stamps.every(isProcessStartInstant)
      result.set(pid, mixed ? null : windowsStart(pid, stamps[0]))
      continue
    }
    const hit = startTokenCache.get(pid)
    if (hit && (pid === process.pid || Date.now() - hit.at < maxAgeMs) && [...tokens].every(token => token === hit.token)) {
      result.set(pid, hit.token)
      continue
    }
    const inflight = startTokenInflight.get(pid)
    if (inflight) wait(pid, inflight)
    else missing.push(pid)
  }
  if (missing.length > 0) {
    const batch = probeStartTokens(missing, patienceMs)
    for (const pid of missing) {
      const probe = batch.then(tokens => tokens.get(pid) ?? null, passedOverAs(null)).then(token => {
        if (startTokenInflight.get(pid) === probe) {
          startTokenInflight.delete(pid)
          if (token) startTokenCache.set(pid, { token, at: Date.now() })
          else startTokenCache.delete(pid)
        }
        return token
      })
      startTokenInflight.set(pid, probe)
      wait(pid, probe)
    }
  }
  await Promise.all(pending)
  return result
}

export function refreshProcessStartTokens(holders: readonly { pid: number; procStart?: string }[], maxAgeMs = 10_000): void {
  if (processStartProbeKind() !== 'win32-native' && holders.length > 0) void getProcessStartTokensAsync(holders.map(({ pid }) => ({ pid })), maxAgeMs)
}

export function getProcessStartInstantCachedOrRefresh(pid: number, maxAgeMs = 10_000): string | null {
  return getProcessStartTokenCachedOrRefresh(pid, maxAgeMs)
}

export function getProcessStartTokenCachedOrRefresh(pid: number, maxAgeMs = 10_000, like?: string | null): string | null {
  if (processStartProbeKind() === 'win32-native') return windowsStart(pid, like)
  if (!isProcessAlive(pid)) {
    forgetStartTokens(pid)
    return ''
  }
  const hit = startTokenCache.get(pid)
  if (hit && (pid === process.pid || Date.now() - hit.at < maxAgeMs)) return hit.token
  void getProcessStartTokensAsync([{ pid }], maxAgeMs)
  return hit ? hit.token : null
}

function ownerIdentityMatches(
  currentToken: string | null,
  baselineToken: string | null,
): boolean {
  if (baselineToken === null || baselineToken === '') return true
  if (currentToken === null) return true
  return currentToken === baselineToken
}

const OWNER_WATCH_INTERVAL_MS = 4000
const OWNER_WATCH_GRACE_CHECKS = 2
const OWNER_IDENTITY_FLOOR_MS = 60_000
const OWNER_PROBE_BACKOFF_FACTOR = 4

export function parseOwnerPid(env: NodeJS.ProcessEnv = hostEnv()): number | null {
  const raw = flagEnv(OWNER_PID_ENV, env)?.trim()
  if (!raw) return null
  const pid = Number(raw)
  return Number.isInteger(pid) && pid > 0 ? pid : null
}

export function parseOwnerFd(env: NodeJS.ProcessEnv = hostEnv()): number | null {
  const raw = flagEnv(OWNER_FD_ENV, env)?.trim()
  if (!raw) return null
  const fd = Number(raw)
  return Number.isInteger(fd) && fd > 2 ? fd : null
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

export function decideOrphanShutdown(args: {
  ownerPid: number | null
  ownerAlive: boolean
  deadStreak: number
  graceChecks: number
  persist: boolean
}): boolean {
  if (args.persist) return false
  if (args.ownerPid === null) return false
  if (args.ownerAlive) return false
  return args.deadStreak >= args.graceChecks
}


export interface OwnerPipeHandleV1 {
  armed: boolean
  why?: string
  close(): void
}

export function armOwnerPipe(fd: number, onClosed: () => void, log: (line: string) => void): OwnerPipeHandleV1 {
  const unarmed = (why: string): OwnerPipeHandleV1 => ({ armed: false, why, close: () => {} })
  try {
    const st = fstatSync(fd)
    if (!st.isSocket() && !st.isFIFO()) return unarmed(`fd ${fd} is not a pipe`)
  } catch (e) {
    return unarmed(`fd ${fd} is not open (${(e as NodeJS.ErrnoException).code ?? String(e)})`)
  }
  let sock: Socket
  try {
    sock = new Socket({ fd, readable: true, writable: false })
  } catch (e) {
    return unarmed(`fd ${fd} could not be wrapped (${String(e)})`)
  }
  let settled = false
  const gone = (): void => {
    if (settled) return
    settled = true
    onClosed()
  }
  sock.on('data', () => {
  })
  sock.on('end', gone)
  sock.on('close', gone)
  sock.on('error', (e: NodeJS.ErrnoException) => {
    if (e.code === 'ECONNRESET' || e.code === 'EPIPE' || e.code === 'EOF') {
      gone()
      return
    }
    if (settled) return
    settled = true
    log(`[daemon] owner pipe errored (${e.code ?? String(e)}) — the liveness beat and the identity probe watch alone`)
  })
  sock.resume()
  sock.unref()
  return {
    armed: true,
    close: () => {
      settled = true
      sock.destroy()
    },
  }
}


type OwnerGoneWhy = 'owner-gone' | 'owner-replaced' | 'owner-pipe-eof'

interface OwnerWatchPortsV1 {
  ownerPid: number
  baselineToken: string | null
  onOrphan: (why: OwnerGoneWhy) => void
  log: (line: string) => void
  alive?: (pid: number) => boolean
  probeToken?: (pid: number) => Promise<string | null>
  now?: () => number
  intervalMs?: number
  identityFloorMs?: number
  graceChecks?: number
  schedule?: boolean
}

interface OwnerWatchFactsV1 {
  deadStreak: number
  probes: number
  probeFailures: number
  backoffUntil: number
  lastProbeAt: number
  identityLost: boolean
  pipeClosed: boolean
  reaped: OwnerGoneWhy | null
}

export interface OwnerWatchHandleV1 {
  beat(): Promise<void>
  ownerPipeClosed(): void
  stop(): void
  facts(): OwnerWatchFactsV1
}

export function startOwnerWatch(ports: OwnerWatchPortsV1): OwnerWatchHandleV1 {
  const alive = ports.alive ?? isProcessAlive
  const probeToken = ports.probeToken ?? getProcessStartTokenAsync
  const now = ports.now ?? Date.now
  const intervalMs = ports.intervalMs ?? OWNER_WATCH_INTERVAL_MS
  const floorMs = ports.identityFloorMs ?? OWNER_IDENTITY_FLOOR_MS
  const graceChecks = ports.graceChecks ?? OWNER_WATCH_GRACE_CHECKS
  const identityCheckable = ports.baselineToken !== null && ports.baselineToken !== ''
  const facts: OwnerWatchFactsV1 = {
    deadStreak: 0,
    probes: 0,
    probeFailures: 0,
    backoffUntil: 0,
    lastProbeAt: now(),
    identityLost: false,
    pipeClosed: false,
    reaped: null,
  }
  let inflight = false
  let stopped = false
  let failureLogged = false
  let timer: ReturnType<typeof setInterval> | undefined

  let cameBack = false
  const probeDue = (t: number): boolean => {
    if (!identityCheckable || inflight || t < facts.backoffUntil) return false
    return facts.identityLost || cameBack
  }
  const probe = async (): Promise<void> => {
    inflight = true
    facts.probes++
    try {
      const token = await probeToken(ports.ownerPid)
      const t = now()
      facts.lastProbeAt = t
      if (token === null) {
        facts.probeFailures++
        facts.backoffUntil = t + floorMs * OWNER_PROBE_BACKOFF_FACTOR
        facts.identityLost = false
        if (!failureLogged) {
          failureLogged = true
          ports.log(
            `[daemon] owner identity probe could not run for pid ${ports.ownerPid} — next try in ${Math.round((floorMs * OWNER_PROBE_BACKOFF_FACTOR) / 1000)}s; the liveness beat keeps watching`,
          )
        }
        return
      }
      if (failureLogged) {
        failureLogged = false
        ports.log(`[daemon] owner identity probe answers again for pid ${ports.ownerPid}`)
      }
      facts.probeFailures = 0
      facts.backoffUntil = 0
      facts.identityLost = !ownerIdentityMatches(token, ports.baselineToken)
    } finally {
      inflight = false
    }
  }
  const stop = (): void => {
    stopped = true
    if (timer !== undefined) {
      stopInterval(timer)
      timer = undefined
    }
  }
  const beat = async (): Promise<void> => {
    if (stopped) return
    let ownerAlive: boolean
    let why: OwnerGoneWhy = 'owner-gone'
    if (facts.pipeClosed) {
      ownerAlive = false
      why = 'owner-pipe-eof'
    } else if (!alive(ports.ownerPid)) {
      ownerAlive = false
    } else {
      if (facts.deadStreak > 0) cameBack = true
      if (probeDue(now())) {
        cameBack = false
        await probe()
      }
      ownerAlive = !facts.identityLost
      if (!ownerAlive) why = 'owner-replaced'
    }
    if (stopped) return
    facts.deadStreak = ownerAlive ? 0 : facts.deadStreak + 1
    if (
      decideOrphanShutdown({
        ownerPid: ports.ownerPid,
        ownerAlive,
        deadStreak: facts.deadStreak,
        graceChecks,
        persist: false,
      })
    ) {
      stop()
      facts.reaped = why
      ports.onOrphan(why)
    }
  }
  if (ports.schedule !== false) {
    timer = startInterval(() => {
      void beat()
    }, intervalMs)
    timer.unref?.()
  }
  return {
    beat,
    ownerPipeClosed: () => {
      if (stopped || facts.pipeClosed) return
      facts.pipeClosed = true
      void beat()
    },
    stop,
    facts: () => ({ ...facts }),
  }
}
