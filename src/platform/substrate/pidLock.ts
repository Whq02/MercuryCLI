
import { randomUUID } from 'crypto'
import { link, mkdir, readFile, unlink, writeFile } from 'fs/promises'
import { dirname } from 'path'
import {
  renameRetryDelayMs,
  renameWithWin32Retry,
} from './durablePublish.js'
import { isTransientHeldFileCode } from '../host-os/files.js'
import { logForDebugging } from '../logs/debugLog.js'
import { getErrnoCode, isENOENT } from '../errors/errors.js'
import { procStartToken, currentProcStart } from '../processes/processLiveness.js'
import { getProcessStartTokenAsync, getProcessStartTokenCachedOrRefresh } from '../../daemon/control/ownerWatch.js'
import { safeParseJSON } from '../storage/json.js'
import { sleep } from '../async/sleep.js'
import { jsonStringify } from '../logs/slowOperations.js'
import { passedOver } from '../errors/passedOver.js'

export type LivenessPolarity = 'assume-alive' | 'assume-dead'

async function currentProcStartAnyPlatform(): Promise<{ procStartField: { procStart: string } | Record<string, never> }> {
  const local = currentProcStart()
  if (local) return { procStartField: { procStart: local } }
  const probed = await getProcessStartTokenAsync(process.pid)
  return { procStartField: probed ? { procStart: probed } : {} }
}

async function liveTokenFor(holder: PidLockHolder | null): Promise<string | null | undefined> {
  if (!holder?.procStart) return undefined
  if (/^\d+$/.test(holder.procStart)) {
    const local = procStartToken(holder.pid)
    if (local !== undefined) return local
    const probed = await getProcessStartTokenAsync(holder.pid)
    return probed === '' ? '' : null
  }
  return getProcessStartTokenAsync(holder.pid, holder.procStart)
}

export interface PidLockHolder {
  owner: string
  pid: number
  acquiredAt: number
  procStart?: string
}

export type PidLockAcquire =
  | { held: true; fresh: boolean }
  | { held: false; by?: PidLockHolder }

function parseHolder(raw: string): PidLockHolder | null {
  const parsed = safeParseJSON(raw, false) as
    | (Partial<PidLockHolder> & { sessionId?: string; id?: string; startedAt?: number })
    | null
  if (!parsed || typeof parsed !== 'object' || typeof parsed.pid !== 'number') {
    return null
  }
  const owner = parsed.owner ?? parsed.sessionId ?? parsed.id
  if (typeof owner !== 'string' || owner.length === 0) return null
  const acquiredAt = parsed.acquiredAt ?? parsed.startedAt
  return {
    owner,
    pid: parsed.pid,
    acquiredAt: typeof acquiredAt === 'number' ? acquiredAt : 0,
    ...(typeof parsed.procStart === 'string'
      ? { procStart: parsed.procStart }
      : {}),
  }
}

async function readHolder(path: string): Promise<PidLockHolder | null> {
  try {
    return parseHolder(await readFile(path, 'utf8'))
  } catch (error) {
    if (!isENOENT(error)) logForDebugging(`[pidLock] holder at ${path} could not be read: ${error}`)
    passedOver(error)
    return null
  }
}

async function readRawRecord(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch (e) {
    if (!isENOENT(e)) logForDebugging(`[pidLock] the record at ${path} could not be read: ${e}`)
    return null
  }
}

const REAP_CONFIRM_MS = 150
const RECLAIM_STALE_MS = 5_000
const MAX_ACQUIRE_ATTEMPTS = 12
export function holderAlive(
  holder: PidLockHolder,
  polarity: LivenessPolarity,
  liveToken?: string | null,
): boolean {
  if (holder.pid <= 1) return polarity === 'assume-alive'
  try {
    process.kill(holder.pid, 0)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ESRCH') return false
    return polarity === 'assume-alive'
  }
  if (holder.procStart) {
    const current =
      liveToken !== undefined ? liveToken : (procStartToken(holder.pid) ?? getProcessStartTokenCachedOrRefresh(holder.pid, undefined, holder.procStart))
    if (current === '') return false
    if (current !== null && current !== undefined && current !== holder.procStart) return false
  }
  return true
}

async function claimLockAtomically(
  path: string,
  payload: string,
): Promise<'won' | 'held' | 'noparent' | 'refused'> {
  const temp = `${path}.claim-${process.pid}-${randomUUID().slice(0, 8)}`
  try {
    await writeFile(temp, payload, { mode: 0o600 })
  } catch (e) {
    if (getErrnoCode(e) === 'ENOENT') return 'noparent'
    logForDebugging(`[pidLock] claim temp write failed at ${path}: ${e}`)
    return 'refused'
  }
  try {
    await link(temp, path)
    return 'won'
  } catch (e) {
    const code = getErrnoCode(e)
    if (code === 'EEXIST') return 'held'
    if (code === 'EPERM' || code === 'ENOSYS' || code === 'EOPNOTSUPP' || code === 'EMLINK') {
      try {
        await writeFile(path, payload, { flag: 'wx', mode: 0o600 })
        return 'won'
      } catch (wxErr) {
        if (getErrnoCode(wxErr) === 'EEXIST') return 'held'
        logForDebugging(`[pidLock] acquire failed at ${path}: ${wxErr}`)
        return 'refused'
      }
    }
    logForDebugging(`[pidLock] claim link failed at ${path}: ${e}`)
    return 'refused'
  } finally {
    await unlink(temp).catch(passedOver)
  }
}

async function isReclaimTokenStale(raw: string): Promise<boolean> {
  const holder = parseHolder(raw)
  if (holder === null) return true
  if (holder.acquiredAt > 0 && Date.now() - holder.acquiredAt > RECLAIM_STALE_MS) return true
  return !holderAlive(holder, 'assume-dead', await liveTokenFor(holder))
}

async function restoreMovedLock(taken: string, path: string, takenRead: RawRead): Promise<boolean> {
  try {
    await link(taken, path)
    return true
  } catch (e: unknown) {
    const code = getErrnoCode(e)
    if (code === 'EEXIST') return true
    if (takenRead.kind === 'ok' && (code === 'EPERM' || code === 'ENOSYS' || code === 'EOPNOTSUPP' || code === 'EMLINK')) {
      try {
        await writeFile(path, takenRead.raw, { flag: 'wx', mode: 0o600 })
        return true
      } catch (wxErr) {
        if (getErrnoCode(wxErr) === 'EEXIST') return true
      }
    }
    logForDebugging(`[pidLock] the live holder's record moved aside to ${taken} could not be linked back to ${path} (${code ?? e}), left at ${taken}`)
    return false
  }
}

async function tryAcquireReclaimToken(
  reclaimPath: string,
  reclaimPayload: string,
): Promise<'won' | 'busy' | 'reaped'> {
  const first = await claimLockAtomically(reclaimPath, reclaimPayload)
  if (first === 'won') return 'won'
  if (first !== 'held') return 'busy'
  const raw = await readRawRecord(reclaimPath)
  if (raw === null) return 'reaped'
  if (!(await isReclaimTokenStale(raw))) return 'busy'
  await sleep(REAP_CONFIRM_MS)
  if ((await readRawRecord(reclaimPath)) !== raw) return 'reaped'
  const taken = `${reclaimPath}.reap-${process.pid}-${randomUUID().slice(0, 8)}`
  try {
    await renameWithWin32Retry(reclaimPath, taken)
  } catch (e) {
    passedOver(e)
    return 'reaped'
  }
  const takenRead = await readRawClassified(taken)
  if (takenRead.kind === 'unreadable' || (takenRead.kind === 'ok' && takenRead.raw !== raw && !(await isReclaimTokenStale(takenRead.raw)))) {
    const restored = await restoreMovedLock(taken, reclaimPath, takenRead)
    if (restored) await unlink(taken).catch(passedOver)
    return 'busy'
  }
  await unlink(taken).catch(passedOver)
  const retry = await claimLockAtomically(reclaimPath, reclaimPayload)
  return retry === 'won' ? 'won' : 'reaped'
}

export async function acquirePidLock(
  path: string,
  owner: string,
  opts: {
    liveness: LivenessPolarity
    extra?: Record<string, unknown>
  },
): Promise<PidLockAcquire> {
  if (typeof owner !== 'string' || owner.length === 0) {
    logForDebugging(`[pidLock] refused to claim ${path}: empty owner identity`)
    return { held: false }
  }
  const procStartField = (await currentProcStartAnyPlatform()).procStartField
  const payload = jsonStringify({
    ...(opts.extra ?? {}),
    owner,
    pid: process.pid,
    acquiredAt: Date.now(),
    ...procStartField,
  })
  const reclaimPath = `${path}.reclaim`

  for (let attempt = 0; attempt < MAX_ACQUIRE_ATTEMPTS; attempt++) {
    let claim = await claimLockAtomically(path, payload)
    if (claim === 'noparent') {
      try {
        await mkdir(dirname(path), { recursive: true })
      } catch (e) {
        logForDebugging(`[pidLock] acquire failed at ${path}: ${e}`)
        return { held: false }
      }
      claim = await claimLockAtomically(path, payload)
    }
    if (claim === 'won') return { held: true, fresh: true }
    if (claim !== 'held') return { held: false }

    const holder = await readHolder(path)
    if (holder !== null && holder.owner === owner) {
      if (holder.pid !== process.pid) {
        const temp = `${path}.restamp-${process.pid}-${randomUUID().slice(0, 8)}`
        try {
          await writeFile(temp, payload, { mode: 0o600 })
          await renameWithWin32Retry(temp, path)
        } catch (restampErr) {
          await unlink(temp).catch(passedOver)
          logForDebugging(`[pidLock] adopt re-stamp failed: ${restampErr}`)
          return { held: false, by: holder }
        }
      }
      return { held: true, fresh: false }
    }
    if (holder && holderAlive(holder, opts.liveness, await liveTokenFor(holder))) {
      return { held: false, by: holder }
    }
    const judged = await readRawRecord(path)
    if (judged === null) continue
    await sleep(REAP_CONFIRM_MS)
    if ((await readRawRecord(path)) !== judged) continue

    const reclaimOwner = `reclaim-${randomUUID()}`
    const reclaimPayload = jsonStringify({
      owner: reclaimOwner,
      pid: process.pid,
      acquiredAt: Date.now(),
      ...procStartField,
    })
    const token = await tryAcquireReclaimToken(reclaimPath, reclaimPayload)
    if (token === 'busy') {
      await sleep(15 + Math.floor(Math.random() * 25))
      continue
    }
    if (token === 'reaped') continue

    try {
      const current = await readRawRecord(path)
      if (current === null) {
        const won = await claimLockAtomically(path, payload)
        if (won === 'won') return { held: true, fresh: true }
        continue
      }
      if (current !== judged) continue
      const taken = `${path}.reap-${process.pid}-${randomUUID().slice(0, 8)}`
      try {
        await renameWithWin32Retry(path, taken)
      } catch (e) {
        if (getErrnoCode(e) === 'ENOENT') continue
        logForDebugging(`[pidLock] stale-record move-aside failed at ${path}: ${e}`)
        return { held: false }
      }
      const takenRead = await readRawClassified(taken)
      const takenHolder = takenRead.kind === 'ok' ? parseHolder(takenRead.raw) : null
      if (
        takenRead.kind === 'unreadable' ||
        (takenRead.kind === 'ok' && takenRead.raw !== judged && takenHolder !== null && holderAlive(takenHolder, opts.liveness, await liveTokenFor(takenHolder)))
      ) {
        const restored = await restoreMovedLock(taken, path, takenRead)
        if (restored) await unlink(taken).catch(passedOver)
        if (takenHolder) return { held: false, by: takenHolder }
        continue
      }
      await unlink(taken).catch(passedOver)
      const won = await claimLockAtomically(path, payload)
      if (won === 'won') return { held: true, fresh: true }
    } finally {
      await releasePidLock(reclaimPath, reclaimOwner).catch(passedOver)
    }
  }
  const by = await readHolder(path)
  return by ? { held: false, by } : { held: false }
}

export async function restampPidLock(path: string, owner: string, extra: Record<string, unknown>): Promise<boolean> {
  const original = await readRawRecord(path)
  const holder = original === null ? null : parseHolder(original)
  if (holder === null || holder.owner !== owner || holder.pid !== process.pid) return false
  const parsed = safeParseJSON(original!, false) as Record<string, unknown>
  const payload = jsonStringify({ ...parsed, ...extra, ...holder, procStart: holder.procStart })
  const temp = `${path}.restamp-${process.pid}-${randomUUID().slice(0, 8)}`
  try {
    await writeFile(temp, payload, { mode: 0o600 })
    if ((await readRawRecord(path)) !== original) return false
    await renameWithWin32Retry(temp, path)
    return (await readRawRecord(path)) === payload
  } catch (error) {
    logForDebugging(`[pidLock] record update failed at ${path}: ${error}`)
    return false
  } finally {
    await unlink(temp).catch(passedOver)
  }
}

export class PidLockBusyError extends Error {
  constructor(
    public readonly lockPath: string,
    public readonly holderPid: number | null,
  ) {
    super(
      `pid lock busy: ${lockPath}${holderPid !== null ? ` (live holder pid ${holderPid} — never stolen from)` : ''}`,
    )
    this.name = 'PidLockBusyError'
  }
}

export async function acquirePidLockWithRetry(
  path: string,
  owner: string,
  opts: {
    liveness: LivenessPolarity
    retries?: number
    minTimeoutMs?: number
    maxTimeoutMs?: number
    extra?: Record<string, unknown>
  },
): Promise<{ release: () => Promise<PidLockReleaseReceipt> }> {
  const retries = opts.retries ?? 30
  const minMs = opts.minTimeoutMs ?? 5
  const maxMs = opts.maxTimeoutMs ?? 100
  let lastHolderPid: number | null = null
  for (let attempt = 0; attempt <= retries; attempt++) {
    const got = await acquirePidLock(path, owner, {
      liveness: opts.liveness,
      ...(opts.extra ? { extra: opts.extra } : {}),
    })
    if (got.held) {
      return { release: () => releasePidLock(path, owner) }
    }
    if (got.by) lastHolderPid = got.by.pid
    if (attempt < retries) {
      const backoff = Math.min(maxMs, minMs * 2 ** Math.min(attempt, 10))
      await sleep(backoff * (0.5 + Math.random() * 0.5))
    }
  }
  throw new PidLockBusyError(path, lastHolderPid)
}


export interface PidLockReleaseReceipt {
  outcome: 'removed' | 'absent' | 'not-held' | 'deferred' | 'failed'
  attempts: number
  fsCode?: string
}

export interface PidLockReleaseHealth {
  notRemoved: {
    count: number
    last: { path: string; outcome: 'deferred' | 'failed'; fsCode?: string; attempts: number; atMs: number } | null
  }
  retriedSuccesses: {
    count: number
    last: { path: string; attempts: number; atMs: number } | null
  }
}

const releaseHealth: PidLockReleaseHealth = {
  notRemoved: { count: 0, last: null },
  retriedSuccesses: { count: 0, last: null },
}

export function pidLockReleaseHealth(): PidLockReleaseHealth {
  return {
    notRemoved: {
      count: releaseHealth.notRemoved.count,
      last: releaseHealth.notRemoved.last ? { ...releaseHealth.notRemoved.last } : null,
    },
    retriedSuccesses: {
      count: releaseHealth.retriedSuccesses.count,
      last: releaseHealth.retriedSuccesses.last ? { ...releaseHealth.retriedSuccesses.last } : null,
    },
  }
}

export function _resetPidLockReleaseHealthForProofs(): void {
  releaseHealth.notRemoved = { count: 0, last: null }
  releaseHealth.retriedSuccesses = { count: 0, last: null }
}

export function noteLockRelease(label: string, receipt: PidLockReleaseReceipt): PidLockReleaseReceipt {
  if (receipt.outcome === 'deferred' || receipt.outcome === 'failed') {
    logForDebugging(
      `[pidLock] ${label}: release ${receipt.outcome} (${receipt.fsCode ?? 'unknown'}, ${receipt.attempts} attempts) — reconciliation owns the remainder`,
    )
  }
  return receipt
}

type RawRead =
  | { kind: 'ok'; raw: string }
  | { kind: 'missing' }
  | { kind: 'unreadable'; code?: string }

async function readRawClassified(path: string): Promise<RawRead> {
  try {
    return { kind: 'ok', raw: await readFile(path, 'utf8') }
  } catch (e) {
    const code = getErrnoCode(e)
    if (code === 'ENOENT') return { kind: 'missing' }
    return { kind: 'unreadable', ...(code ? { code } : {}) }
  }
}

export async function releasePidLock(
  path: string,
  owner: string,
  seams?: {
    doUnlink?: (p: string) => Promise<void>
    readRaw?: (p: string) => Promise<RawRead>
    platform?: NodeJS.Platform
    sleepMs?: (ms: number) => Promise<void>
  },
): Promise<PidLockReleaseReceipt> {
  const doUnlink = seams?.doUnlink ?? ((p: string) => unlink(p))
  const readRaw = seams?.readRaw ?? readRawClassified
  const platform = seams?.platform ?? process.platform
  const sleepMs = seams?.sleepMs ?? sleep

  const settle = (receipt: PidLockReleaseReceipt): PidLockReleaseReceipt => {
    if (receipt.outcome === 'deferred' || receipt.outcome === 'failed') {
      releaseHealth.notRemoved.count += 1
      releaseHealth.notRemoved.last = {
        path,
        outcome: receipt.outcome,
        ...(receipt.fsCode ? { fsCode: receipt.fsCode } : {}),
        attempts: receipt.attempts,
        atMs: Date.now(),
      }
    } else if (receipt.outcome === 'removed' && receipt.attempts > 1) {
      releaseHealth.retriedSuccesses.count += 1
      releaseHealth.retriedSuccesses.last = { path, attempts: receipt.attempts, atMs: Date.now() }
    }
    return receipt
  }

  const initial = await readRaw(path)
  if (initial.kind === 'missing') return settle({ outcome: 'absent', attempts: 0 })
  if (initial.kind === 'unreadable') {
    return settle({ outcome: 'failed', attempts: 0, ...(initial.code ? { fsCode: initial.code } : {}) })
  }
  const holder = parseHolder(initial.raw)
  if (!holder || holder.owner !== owner) return settle({ outcome: 'not-held', attempts: 0 })

  for (let attempt = 1; ; attempt++) {
    let code: string | undefined
    try {
      await doUnlink(path)
    } catch (e) {
      code = getErrnoCode(e)
      if (code === 'ENOENT') return settle({ outcome: 'removed', attempts: attempt })
      if (code === undefined) code = 'EUNKNOWN'
    }
    if (code === undefined) {
      const after = await readRaw(path)
      if (after.kind === 'missing') return settle({ outcome: 'removed', attempts: attempt })
      if (after.kind === 'ok') {
        const afterHolder = parseHolder(after.raw)
        if (!afterHolder || afterHolder.owner !== owner) {
          return settle({ outcome: 'removed', attempts: attempt })
        }
      }
      code = 'EBUSY'
    }
    const delay = renameRetryDelayMs(code, attempt, platform)
    if (delay === null) {
      return settle({
        outcome: isTransientHeldFileCode(code, platform) ? 'deferred' : 'failed',
        attempts: attempt,
        fsCode: code,
      })
    }
    await sleepMs(delay)
  }
}

export async function probePidLock(
  path: string,
  opts: { liveness: LivenessPolarity; reclaimStale?: boolean; cachedLiveness?: boolean },
): Promise<PidLockHolder | null> {
  const holder = await readHolder(path)
  if (!holder) return null
  if (holderAlive(holder, opts.liveness, opts.cachedLiveness ? undefined : await liveTokenFor(holder))) return holder
  if (opts.reclaimStale) {
    const judged = await readRawRecord(path)
    if (judged === null) return null
    await sleep(REAP_CONFIRM_MS)
    if ((await readRawRecord(path)) !== judged) return null
    const taken = `${path}.reap-${process.pid}-${randomUUID().slice(0, 8)}`
    try {
      await renameWithWin32Retry(path, taken)
    } catch (error) {
      passedOver(error)
      return null
    }
    const takenRead = await readRawClassified(taken)
    const takenHolder = takenRead.kind === 'ok' ? parseHolder(takenRead.raw) : null
    if (takenRead.kind === 'unreadable') {
      logForDebugging(`[pidLock] the record moved aside to ${taken} could not be read (${takenRead.code ?? 'EUNKNOWN'}), so it is put back at ${path} as a live holder's`)
    }
    let keepTaken = false
    if (takenRead.kind === 'unreadable' || (takenHolder && holderAlive(takenHolder, opts.liveness, await liveTokenFor(takenHolder)))) {
      keepTaken = !(await restoreMovedLock(taken, path, takenRead))
    }
    if (!keepTaken) await unlink(taken).catch(passedOver)
  }
  return null
}
