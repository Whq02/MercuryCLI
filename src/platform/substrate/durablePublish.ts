import { flagEnv } from './flagRegistry.js'
import { sleep } from '../async/sleep.js'

import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs'
import { mkdir, open, readdir, rename, stat, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { passedOver } from '../errors/passedOver.js'
import {
  dirFsyncErrorIsFatal,
  HELD_FILE_PATIENT_RETRY_DELAYS_MS,
  HELD_FILE_RETRY_DELAYS_MS,
  heldFileRetryDelayMs,
  isHeldFileErrnoCode,
} from '../host-os/files.js'
import { openPublishTemp, openPublishTempSync } from '../host-os/publishTemp.js'
import { sleepSync } from '../async/timers.js'

export type PublishFailurePhase =
  | 'create-temp'
  | 'write'
  | 'flush-file'
  | 'rename'
  | 'flush-dir'
  | 'cleanup'

export type TempCleanupOutcome = 'renamed' | 'removed' | 'absent' | 'remove-failed'

export interface DurablePublishReport {
  attempts: number
  elapsedMs: number
  retriedTransient: boolean
}

export interface DurablePublishFailureDetail {
  fsCode?: string
  attempts?: number
  elapsedMs?: number
  tempCleanup?: TempCleanupOutcome
}

export class DurablePublishError extends Error {
  public readonly fsCode: string | undefined
  public readonly attempts: number
  public readonly elapsedMs: number
  public readonly tempCleanup: TempCleanupOutcome
  constructor(
    public readonly phase: PublishFailurePhase,
    public readonly targetPath: string,
    cause: unknown,
    detail?: DurablePublishFailureDetail,
  ) {
    const fsCode = detail?.fsCode ?? errnoOf(cause)
    const attempts = detail?.attempts ?? 1
    const elapsedMs = detail?.elapsedMs ?? 0
    const tempCleanup = detail?.tempCleanup ?? 'absent'
    super(
      `durable publish failed at ${phase} for ${targetPath}: ${cause instanceof Error ? cause.message : String(cause)}` +
        (attempts > 1
          ? ` (${fsCode ?? 'transient'} persisted through ${attempts} attempts over ${elapsedMs}ms; temp ${tempCleanup})`
          : ''),
    )
    this.name = 'DurablePublishError'
    this.cause = cause
    this.fsCode = fsCode
    this.attempts = attempts
    this.elapsedMs = elapsedMs
    this.tempCleanup = tempCleanup
  }
}

function errnoOf(e: unknown): string | undefined {
  const code = (e as NodeJS.ErrnoException | undefined)?.code
  return typeof code === 'string' ? code : undefined
}

export interface DurablePublishOptions {
  mode?: number
  parent?: 'create' | 'must-stand'
  platform?: NodeJS.Platform
}

const TEMP_PATTERN = /^\.(.+)\.(\d+)\.[0-9a-f]{8}\.tmp$/

const ORPHAN_TEMP_MIN_AGE_MS = 10 * 60_000

export function durableTempName(path: string): string {
  return join(
    dirname(path),
    `.${basename(path)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`,
  )
}

export function isDurableTempName(name: string): boolean {
  return TEMP_PATTERN.test(name)
}

export function durableTempWriter(name: string, target: string): number | null {
  const match = TEMP_PATTERN.exec(name)
  if (!match || match[1] !== basename(target)) return null
  const pid = Number(match[2])
  return String(pid) === match[2] ? pid : null
}


export const WIN32_RENAME_RETRY_DELAYS_MS = HELD_FILE_RETRY_DELAYS_MS

export const isTransientWin32FsCode = isHeldFileErrnoCode

export function renameRetryDelayMs(
  code: string | undefined,
  attempt: number,
  platform: NodeJS.Platform = process.platform,
): number | null {
  return heldFileRetryDelayMs(code, attempt, platform)
}

function isReadOnlyDestination(to: string): boolean {
  try {
    const stats = statSync(to)
    return stats.isFile() && (stats.mode & 0o200) === 0
  } catch (error) {
    passedOver(error)
    return false
  }
}


export interface DurablePublishHealth {
  budgetExhausted: {
    count: number
    last: { path: string; fsCode?: string; attempts: number; elapsedMs: number; atMs: number } | null
  }
  retriedSuccesses: {
    count: number
    last: { path: string; attempts: number; elapsedMs: number; atMs: number } | null
  }
}

const publishHealth: DurablePublishHealth = {
  budgetExhausted: { count: 0, last: null },
  retriedSuccesses: { count: 0, last: null },
}

export function durablePublishHealth(): DurablePublishHealth {
  return {
    budgetExhausted: {
      count: publishHealth.budgetExhausted.count,
      last: publishHealth.budgetExhausted.last ? { ...publishHealth.budgetExhausted.last } : null,
    },
    retriedSuccesses: {
      count: publishHealth.retriedSuccesses.count,
      last: publishHealth.retriedSuccesses.last ? { ...publishHealth.retriedSuccesses.last } : null,
    },
  }
}

function noteBudgetExhausted(path: string, fsCode: string | undefined, attempts: number, elapsedMs: number): void {
  if (!isTransientWin32FsCode(fsCode) || attempts <= 1) return
  publishHealth.budgetExhausted.count += 1
  publishHealth.budgetExhausted.last = { path, fsCode, attempts, elapsedMs, atMs: Date.now() }
}

function noteRetriedSuccess(path: string, attempts: number, elapsedMs: number): void {
  publishHealth.retriedSuccesses.count += 1
  publishHealth.retriedSuccesses.last = { path, attempts, elapsedMs, atMs: Date.now() }
}

const sleepSyncMs = (ms: number): void => {
  sleepSync(ms)
}

export async function renameWithWin32Retry(
  from: string,
  to: string,
  doRename: (from: string, to: string) => Promise<unknown> = (f, t) => rename(f, t),
): Promise<{ attempts: number }> {
  for (let attempt = 1; ; attempt++) {
    try {
      faultPoint('rename', to)
      await doRename(from, to)
      return { attempts: attempt }
    } catch (e) {
      const delay = renameRetryDelayMs(errnoOf(e), attempt)
      if (delay === null) throw e
      if (attempt === 1 && isReadOnlyDestination(to)) throw e
      await sleep(delay)
    }
  }
}

export function renameWithWin32RetrySync(
  from: string,
  to: string,
  doRename: (from: string, to: string) => void = renameSync,
): { attempts: number } {
  for (let attempt = 1; ; attempt++) {
    try {
      faultPoint('rename', to)
      doRename(from, to)
      return { attempts: attempt }
    } catch (e) {
      const delay = renameRetryDelayMs(errnoOf(e), attempt)
      if (delay === null) throw e
      if (attempt === 1 && isReadOnlyDestination(to)) throw e
      sleepSyncMs(delay)
    }
  }
}

export function fsyncEnabled(): boolean {
  return flagEnv('MERCURY_DURABLE_FSYNC') !== '0'
}

const faultHitCounts = new Map<string, number>()

export function faultPoint(phase: PublishFailurePhase | string, path: string): void {
  const spec = flagEnv('MERCURY_FAULT_INJECT')
  if (!spec) return
  for (const part of spec.split(';')) {
    const m = part.trim().match(/^([a-z-]+)(?:@(.+?))?:(throw|kill|[a-z]{3,10})(?:#(\d+))?$/)
    if (!m) continue
    if (m[1] !== phase) continue
    if (m[2] && !path.includes(m[2])) continue
    if (m[4]) {
      const key = `${spec}::${part.trim()}`
      const used = faultHitCounts.get(key) ?? 0
      if (used >= Number(m[4])) continue
      faultHitCounts.set(key, used + 1)
    }
    if (m[3] === 'kill') {
      process.kill(process.pid, 'SIGKILL')
    }
    if (m[3] === 'throw') {
      throw new Error(`injected fault at ${phase}`)
    }
    const err = new Error(`injected ${m[3]!.toUpperCase()} at ${phase}`) as NodeJS.ErrnoException
    err.code = m[3]!.toUpperCase()
    throw err
  }
}

const sweptDirs = new Set<string>()

export async function cleanupOrphanDurableTemps(
  dir: string,
  opts?: { olderThanMs?: number },
): Promise<string[]> {
  const minAge = opts?.olderThanMs ?? ORPHAN_TEMP_MIN_AGE_MS
  const removed: string[] = []
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return removed
  }
  const now = Date.now()
  for (const name of names) {
    if (!TEMP_PATTERN.test(name)) continue
    const full = join(dir, name)
    try {
      const st = await stat(full)
      if (now - st.mtimeMs < minAge) continue
      await unlink(full)
      removed.push(name)
    } catch (error) {
      passedOver(error)
    }
  }
  return removed
}

function sweepOnFirstUse(dir: string): void {
  if (sweptDirs.has(dir)) return
  sweptDirs.add(dir)
  void cleanupOrphanDurableTemps(dir).catch(passedOver)
}

async function writeFlushedTemp(
  path: string,
  contents: string | Uint8Array,
  startedAt: number,
  opts?: DurablePublishOptions,
): Promise<string> {
  const dir = dirname(path)
  if (opts?.parent !== 'must-stand') await mkdir(dir, { recursive: true })
  sweepOnFirstUse(dir)
  const tmp = durableTempName(path)
  let fh: Awaited<ReturnType<typeof open>> | null = null
  let phase: PublishFailurePhase = 'create-temp'
  try {
    faultPoint('create-temp', path)
    fh = await openPublishTemp(tmp, opts?.mode ?? 0o666)
    phase = 'write'
    faultPoint('write', path)
    await fh.writeFile(contents)
    phase = 'flush-file'
    faultPoint('flush-file', path)
    if (fsyncEnabled()) await fh.sync()
    await fh.close()
    return tmp
  } catch (e) {
    if (fh) await fh.close().catch(passedOver)
    throw await failedTemp(path, tmp, phase, e, startedAt, 1)
  }
}

async function failedTemp(path: string, tmp: string, phase: PublishFailurePhase, e: unknown, startedAt: number, attempts: number): Promise<DurablePublishError> {
  const tempCleanup: TempCleanupOutcome = await unlink(tmp).then(
    () => 'removed' as const,
    ue => (errnoOf(ue) === 'ENOENT' ? ('absent' as const) : ('remove-failed' as const)),
  )
  const elapsedMs = Date.now() - startedAt
  noteBudgetExhausted(path, errnoOf(e), attempts, elapsedMs)
  return new DurablePublishError(phase, path, e, { fsCode: errnoOf(e), attempts, elapsedMs, tempCleanup })
}

export async function durableAtomicPublish(
  path: string,
  contents: string | Uint8Array,
  opts?: DurablePublishOptions,
): Promise<DurablePublishReport> {
  const startedAt = Date.now()
  const dir = dirname(path)
  const tmp = await writeFlushedTemp(path, contents, startedAt, opts)
  let renameAttempts = 0
  try {
    for (;;) {
      renameAttempts++
      try {
        faultPoint('rename', path)
        await rename(tmp, path)
        break
      } catch (e) {
        const delay = heldFileRetryDelayMs(errnoOf(e), renameAttempts, opts?.platform, HELD_FILE_PATIENT_RETRY_DELAYS_MS)
        if (delay === null) throw e
        await sleep(delay)
      }
    }
  } catch (e) {
    throw await failedTemp(path, tmp, 'rename', e, startedAt, renameAttempts)
  }
  if (fsyncEnabled()) {
    try {
      faultPoint('flush-dir', path)
      const dh = await open(dir, 'r')
      try {
        await dh.sync()
      } finally {
        await dh.close()
      }
    } catch (e) {
      if (isFaultInjection(e) || dirFsyncErrorIsFatal(e)) {
        throw new DurablePublishError('flush-dir', path, e, {
          fsCode: errnoOf(e),
          attempts: renameAttempts,
          elapsedMs: Date.now() - startedAt,
          tempCleanup: 'renamed',
        })
      }
    }
  }
  if (renameAttempts > 1) noteRetriedSuccess(path, renameAttempts, Date.now() - startedAt)
  return {
    attempts: renameAttempts,
    elapsedMs: Date.now() - startedAt,
    retriedTransient: renameAttempts > 1,
  }
}

export async function prepareDurablePublish(path: string, contents: string | Uint8Array, opts?: DurablePublishOptions): Promise<{ publish(): void; discard(): void }> {
  const startedAt = Date.now()
  const tmp = await writeFlushedTemp(path, contents, startedAt, opts)
  let pending = true
  return {
    publish() {
      if (!pending) throw new Error(`the prepared write for ${path} was already used`)
      pending = false
      finishSync(path, tmp, startedAt, opts)
    },
    discard() {
      if (!pending) return
      pending = false
      removeTemp(tmp)
    },
  }
}

function removeTemp(tmp: string): TempCleanupOutcome {
  try {
    unlinkSync(tmp)
    return 'removed'
  } catch (e) {
    return errnoOf(e) === 'ENOENT' ? 'absent' : 'remove-failed'
  }
}
export function durableAtomicPublishSync(
  path: string,
  contents: string | Uint8Array | Iterable<Uint8Array>,
  opts?: DurablePublishOptions,
): DurablePublishReport {
  const startedAt = Date.now()
  const dir = dirname(path)
  if (opts?.parent !== 'must-stand') mkdirSync(dir, { recursive: true })
  const tmp = durableTempName(path)
  let fd: number | null = null
  let phase: PublishFailurePhase = 'create-temp'
  try {
    faultPoint('create-temp', path)
    fd = openPublishTempSync(tmp, opts?.mode ?? 0o666)
    phase = 'write'
    faultPoint('write', path)
    const pieces = typeof contents === 'string' ? [Buffer.from(contents, 'utf8')] : contents instanceof Uint8Array ? [contents] : contents
    for (const buf of pieces) {
      let off = 0
      while (off < buf.length) off += writeSync(fd, buf, off, buf.length - off)
    }
    phase = 'flush-file'
    faultPoint('flush-file', path)
    if (fsyncEnabled()) fsyncSync(fd)
    closeSync(fd)
  } catch (e) {
    if (fd !== null) {
      try { closeSync(fd) } catch (error) { passedOver(error) }
    }
    throw failedTempSync(path, tmp, phase, e, startedAt, 1)
  }
  return finishSync(path, tmp, startedAt, opts)
}

function failedTempSync(path: string, tmp: string, phase: PublishFailurePhase, e: unknown, startedAt: number, attempts: number): DurablePublishError {
  const tempCleanup = removeTemp(tmp)
  const elapsedMs = Date.now() - startedAt
  noteBudgetExhausted(path, errnoOf(e), attempts, elapsedMs)
  return new DurablePublishError(phase, path, e, { fsCode: errnoOf(e), attempts, elapsedMs, tempCleanup })
}

function finishSync(path: string, tmp: string, startedAt: number, opts?: DurablePublishOptions): DurablePublishReport {
  let renameAttempts = 0
  try {
    for (;;) {
      renameAttempts++
      try {
        faultPoint('rename', path)
        renameSync(tmp, path)
        break
      } catch (e) {
        const delay = renameRetryDelayMs(errnoOf(e), renameAttempts, opts?.platform)
        if (delay === null) throw e
        sleepSyncMs(delay)
      }
    }
  } catch (e) {
    throw failedTempSync(path, tmp, 'rename', e, startedAt, renameAttempts)
  }
  if (fsyncEnabled()) {
    try {
      faultPoint('flush-dir', path)
      const dfd = openSync(dirname(path), 'r')
      try {
        fsyncSync(dfd)
      } finally {
        closeSync(dfd)
      }
    } catch (e) {
      if (isFaultInjection(e) || dirFsyncErrorIsFatal(e)) {
        throw new DurablePublishError('flush-dir', path, e, {
          fsCode: errnoOf(e),
          attempts: renameAttempts,
          elapsedMs: Date.now() - startedAt,
          tempCleanup: 'renamed',
        })
      }
    }
  }
  if (renameAttempts > 1) noteRetriedSuccess(path, renameAttempts, Date.now() - startedAt)
  return {
    attempts: renameAttempts,
    elapsedMs: Date.now() - startedAt,
    retriedTransient: renameAttempts > 1,
  }
}

function isFaultInjection(e: unknown): boolean {
  return e instanceof Error && e.message.startsWith('injected fault at ')
}
