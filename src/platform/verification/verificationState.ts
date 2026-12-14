import { formatTimeLimit } from '../text/format.js'

import { projectLocalPath } from '../project-local/paths.js'
import { getMercuryHome } from '../environment/envUtils.js'
import { sanitizePath } from '../../sessions/transcripts/sessionStoragePortable.js'
import { execFile, execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { gitExe, markGitTreeSuspect } from '../git/git.js'
import { subprocessEnv } from '../processes/subprocessEnv.js'
import { gitArgs, gitArgsAsync } from '../git/spawnArgs.js'
import { logForDebugging } from '../logs/debugLog.js'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { durableAtomicPublishSync } from '../substrate/durablePublish.js'
import * as path from 'node:path'
import type { OwnerKey } from '../../engine/run-owner/ownerKey.js'
import { registerOwnerScopedStore } from '../../engine/run-owner/ownerLifecycle.js'
import { OwnerScopedStore } from '../../engine/run-owner/ownerScopedStore.js'
import { processMainOwner } from '../../engine/run-owner/resolveOwner.js'
import { flagEnabled, flagEnv } from '../substrate/flagRegistry.js'
import { isReadOnlyDiagnostic } from '../logs/diagnosticReadOnly.js'
import { loadDeclaredGates, matchDeclaredGate } from './projectGates.js'
import { isTestCoverage, reconcileChecks, resolutionNote, selectionNote, type CheckObservation, type VerificationState } from './checkCoverage.js'
import { scanCeiling } from './scanCeiling.js'
import { tryParseShellCommand } from '../shell/bash/shellQuote.js'
import { passedOver } from '../errors/passedOver.js'
import { startInterval, startTimeout, stopInterval, stopTimeout } from '../async/timers.js'

export type VerificationScope =
  | 'full-gate'
  | 'typecheck'
  | 'suite'
  | 'proof'
  | 'build'
  | 'artifact-smoke'
  | 'fast'
  | 'test'
  | 'lint'
  | 'check'
  | 'read-back'

export interface VerificationStart {
  treeDigest: string | null
  startedAt: number
  mutationSeq: number
}

export interface EvidenceRecord {
  command: string
  ok: boolean
  scope: VerificationScope
  coverage: string
  ranAt: number
  startedAt?: number
  treeDigest: string | null
  seq: number
  gateId?: string
  minRuns?: number
  inherited?: true
}

type ReceiptState = Exclude<VerificationState, 'partial'>

interface EvidenceReceipt {
  state: ReceiptState
  detail: string
  lastEvidence: EvidenceRecord | null
  mutationsSinceEvidence: number
}

interface LatestCheck {
  command: string
  outcome: CheckObservation['outcome']
  at: number
  resolved: number
  selection?: string
  tool?: { dir: string; tree: string | null; seq: number }
}

interface CheckProgress {
  latest: LatestCheck
  outstanding: CheckObservation[]
}

export interface VerificationSnapshot {
  state: VerificationState
  detail: string
  receipt: EvidenceReceipt
  latest: LatestCheck | null
  outstanding: readonly CheckObservation[]
}

const EVIDENCE_SCHEMA = 1
const MAX_RECORDS = 20

type LineSpan = { start: number; end: number }
type UnreadChange = { generation: string | null; total: number | null; shown: LineSpan[] }

interface OwnerVerificationState {
  mutationSeq: number
  lastMutationAt: number | null
  sessionRecords: EvidenceRecord[]
  progress?: CheckProgress
  persistedLoaded: boolean
  unreadChanges: Map<string, UnreadChange>
  pendingUnknownMutation: boolean
  unscoredVerification?: string
}

const ownerStates = new OwnerScopedStore<OwnerVerificationState>({
  name: 'verification',
  create: () => ({
    mutationSeq: 0,
    lastMutationAt: null,
    sessionRecords: [],
    persistedLoaded: false,
    unreadChanges: new Map(),
    pendingUnknownMutation: false,
  }),
})
registerOwnerScopedStore(ownerStates)

function effectiveOwner(owner?: OwnerKey): OwnerKey {
  return owner ?? processMainOwner()
}

const subscribers = new Set<() => void>()

function notify(): void {
  for (const cb of subscribers) {
    try {
      cb()
    } catch (error) {
      passedOver(error)
    }
  }
}

export function subscribeVerification(cb: () => void): () => void {
  subscribers.add(cb)
  return () => {
    subscribers.delete(cb)
  }
}

const digestCache = new Map<string, { digest: string | null; at: number }>()

const HARNESS_DIRS = ['.mercury'] as const
const EXCLUDE_HARNESS = HARNESS_DIRS.map(d => `:(exclude,glob)**/${d}/**`)
const SLOW_SCAN_MS = 2_000
const SCAN_INTERVAL_FLOOR_MS = 30_000
const SCAN_INTERVAL_CAP_MS = 600_000
const DEFAULT_SCAN_TIMEOUT_MS = 30_000
const STALE_INDEX_LOCK_MS = 60_000
const MAX_GIT_OUTPUT = 16 * 1024 * 1024
const SHAPE_PROBE = ['rev-parse', '--show-prefix', '--git-path', 'objects', '--absolute-git-dir']
const REPOSITORY_WATCH_MS = 250
const COUNT_PROBE = ['ls-files', '-z', '-c', '-o', '--exclude-standard', '--', '.']

type TreeScanFault = { kind: 'timeout' | 'error'; detail: string; at: number }

interface TreeScanRecord {
  prefix: string
  indexFile: string
  objectsDir: string
  repoObjects: string
  gitDir: string
  repoToken: string
  fileCount: number
  aboveCeiling: boolean
  scans: number
  lastScanAt: number
  lastScanMs: number
  minIntervalMs: number
  lastDigest: string | null | undefined
  fault: TreeScanFault | null
  notice: string | null
  road: 'exclude' | 'reset'
}

const treeScanRecords = new Map<string, TreeScanRecord | null>()
const digestInFlight = new Map<string, Promise<string | null>>()

function scanTimeoutMs(): number {
  const raw = Number(flagEnv('MERCURY_TREE_SCAN_TIMEOUT_MS'))
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULT_SCAN_TIMEOUT_MS
}

function verifyStoreDir(cwd: string): string {
  return path.join(getMercuryHome(), 'verify', sanitizePath(cwd))
}

function fmtCount(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

function fmtInterval(ms: number): string {
  return ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 1000)} s`
}

class GitStepError extends Error {
  constructor(
    readonly step: string,
    readonly stderr: string,
    readonly timedOut: boolean,
  ) {
    super(`git ${step}: ${timedOut ? 'timed out' : stderr.trim() || 'failed'}`)
  }
}

function stepError(step: string, err: unknown): GitStepError {
  const e = err as { stderr?: unknown; killed?: boolean; signal?: string | null; code?: unknown; message?: string }
  const stderr = typeof e?.stderr === 'string' ? e.stderr : Buffer.isBuffer(e?.stderr) ? e.stderr.toString('utf8') : ''
  const timedOut = Boolean(e?.killed) || e?.code === 'ETIMEDOUT' || e?.signal === 'SIGTERM'
  return new GitStepError(step, stderr || String(e?.message ?? ''), timedOut)
}

function isIndexBusy(err: unknown): boolean {
  return err instanceof GitStepError && !err.timedOut && /index\.lock/.test(err.stderr)
}

class RepositoryGoneError extends Error {
  constructor(readonly step: string) {
    super(`git ${step}: the repository is gone`)
  }
}

const activeChildren = new Map<string, Set<ChildProcess>>()
const goneChildren = new WeakSet<ChildProcess>()

type RepositoryWatch = { cwd: string; gitDir: string }

function repoTokenOf(gitDir: string): string {
  const st = statSync(gitDir)
  return `${st.dev}:${st.ino}${st.birthtimeMs > 0 ? `:${Math.round(st.birthtimeMs)}` : ''}`
}

function repositoryStillThere(rec: TreeScanRecord): boolean {
  try {
    return repoTokenOf(rec.gitDir) === rec.repoToken
  } catch (error) {
    passedOver(error)
    return false
  }
}

function forgetRepository(cwd: string): void {
  treeScanRecords.delete(cwd)
  digestCache.delete(cwd)
}

function gitTextSync(cwd: string, env: NodeJS.ProcessEnv, args: string[]): string {
  try {
    return execFileSync(gitExe(), gitArgs(args, cwd), {
      windowsHide: true,
      cwd,
      env,
      stdio: 'pipe',
      timeout: scanTimeoutMs(),
      maxBuffer: MAX_GIT_OUTPUT,
      encoding: 'utf8',
    })
  } catch (err) {
    throw stepError(args[0] ?? 'git', err)
  }
}

async function gitTextAsync(cwd: string, env: NodeJS.ProcessEnv, args: string[], watch?: RepositoryWatch): Promise<string> {
  const argv = await gitArgsAsync(args, cwd)
  return new Promise((resolve, reject) => {
    let unregister = (): void => {}
    const child = execFile(gitExe(), argv, { windowsHide: true, cwd, env, timeout: scanTimeoutMs(), maxBuffer: MAX_GIT_OUTPUT }, (err, stdout) => {
      unregister()
      if (goneChildren.has(child)) reject(new RepositoryGoneError(args[0] ?? 'git'))
      else if (err) reject(stepError(args[0] ?? 'git', err))
      else resolve(stdout)
    })
    if (!watch) return
    const children = activeChildren.get(watch.cwd) ?? new Set<ChildProcess>()
    children.add(child)
    activeChildren.set(watch.cwd, children)
    const timer = startInterval(() => {
      if (existsSync(watch.gitDir)) return
      goneChildren.add(child)
      try {
        child.kill()
      } catch (error) {
        passedOver(error)
      }
    }, REPOSITORY_WATCH_MS)
    timer.unref?.()
    unregister = () => {
      stopInterval(timer)
      children.delete(child)
      if (children.size === 0 && activeChildren.get(watch.cwd) === children) activeChildren.delete(watch.cwd)
    }
  })
}

interface RepositoryShape {
  prefix: string
  repoObjects: string
  gitDir: string
}

function parseShapeProbe(cwd: string, out: string): RepositoryShape | null {
  const [prefixLine = '', objectsLine = '', gitDirLine = ''] = out.split(/\r?\n/)
  const objects = objectsLine.trim()
  const gitDir = gitDirLine.trim()
  if (objects === '' || gitDir === '') return null
  return { prefix: prefixLine.trim(), repoObjects: path.resolve(cwd, objects), gitDir: path.resolve(cwd, gitDir) }
}

function countNul(buf: Buffer | string | undefined): number {
  if (!buf) return 0
  let n = 0
  if (typeof buf === 'string') {
    for (let i = 0; i < buf.length; i++) if (buf.charCodeAt(i) === 0) n++
    return n
  }
  for (let i = 0; i < buf.length; i++) if (buf[i] === 0) n++
  return n
}

function mintRecord(cwd: string, shape: RepositoryShape, count: { files: number; above: boolean }): TreeScanRecord {
  const store = verifyStoreDir(cwd)
  return {
    prefix: shape.prefix,
    indexFile: path.join(store, 'index'),
    objectsDir: path.join(store, 'objects'),
    repoObjects: shape.repoObjects,
    gitDir: shape.gitDir,
    repoToken: repoTokenOf(shape.gitDir),
    fileCount: count.files,
    aboveCeiling: count.above,
    scans: 0,
    lastScanAt: 0,
    lastScanMs: 0,
    minIntervalMs: 0,
    lastDigest: undefined,
    fault: null,
    notice: null,
    road: 'exclude',
  }
}

function scanRecordSync(cwd: string): TreeScanRecord | null {
  const known = treeScanRecords.get(cwd)
  if (known !== undefined) return known
  let rec: TreeScanRecord | null = null
  try {
    const env = subprocessEnv()
    const shape = parseShapeProbe(cwd, gitTextSync(cwd, env, SHAPE_PROBE))
    if (shape) {
      const ceiling = scanCeiling()
      const res = spawnSync(gitExe(), gitArgs(COUNT_PROBE, cwd), {
        windowsHide: true,
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: scanTimeoutMs(),
        maxBuffer: ceiling * 128,
      })
      const overflowed = (res.error as NodeJS.ErrnoException | undefined)?.code === 'ENOBUFS' || res.signal !== null
      const files = countNul(res.stdout)
      rec = mintRecord(cwd, shape, { files: overflowed ? Math.max(files, ceiling + 1) : files, above: overflowed || files > ceiling })
    }
  } catch {
    rec = null
  }
  treeScanRecords.set(cwd, rec)
  return rec
}

function countFilesAsync(cwd: string, env: NodeJS.ProcessEnv, ceiling: number): Promise<{ files: number; above: boolean }> {
  return new Promise(resolve => {
    let files = 0
    let done = false
    const finish = (r: { files: number; above: boolean }): void => {
      if (done) return
      done = true
      resolve(r)
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(gitExe(), gitArgs(COUNT_PROBE, cwd), { windowsHide: true, cwd, env, stdio: ['ignore', 'pipe', 'ignore'] })
    } catch {
      finish({ files: 0, above: false })
      return
    }
    const stop = (): void => {
      try {
        child.kill()
      } catch (error) {
        passedOver(error)
      }
    }
    const timer = startTimeout(() => {
      stop()
      finish({ files: Math.max(files, ceiling + 1), above: true })
    }, scanTimeoutMs())
    child.stdout?.on('data', (chunk: Buffer) => {
      files += countNul(chunk)
      if (files > ceiling) {
        stopTimeout(timer)
        stop()
        finish({ files, above: true })
      }
    })
    child.on('error', () => {
      stopTimeout(timer)
      finish({ files: 0, above: false })
    })
    child.on('close', () => {
      stopTimeout(timer)
      finish({ files, above: files > ceiling })
    })
  })
}

async function scanRecordAsync(cwd: string): Promise<TreeScanRecord | null> {
  const known = treeScanRecords.get(cwd)
  if (known !== undefined) return known
  let rec: TreeScanRecord | null = null
  try {
    const env = subprocessEnv()
    const shape = parseShapeProbe(cwd, await gitTextAsync(cwd, env, SHAPE_PROBE))
    if (shape) rec = mintRecord(cwd, shape, await countFilesAsync(cwd, env, scanCeiling()))
  } catch {
    rec = null
  }
  treeScanRecords.set(cwd, rec)
  return rec
}

function scanEnv(rec: TreeScanRecord): NodeJS.ProcessEnv {
  return {
    ...subprocessEnv(),
    GIT_INDEX_FILE: rec.indexFile,
    GIT_OBJECT_DIRECTORY: rec.objectsDir,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: rec.repoObjects,
  }
}

function prefixArg(rec: TreeScanRecord): string[] {
  return rec.prefix ? [`--prefix=${rec.prefix}`] : []
}

function prepareStore(rec: TreeScanRecord): void {
  mkdirSync(path.dirname(rec.indexFile), { recursive: true })
  mkdirSync(rec.objectsDir, { recursive: true })
  const lock = `${rec.indexFile}.lock`
  try {
    if (Date.now() - statSync(lock).mtimeMs > STALE_INDEX_LOCK_MS) rmSync(lock, { force: true })
  } catch (error) {
    passedOver(error)
  }
}

function sweepObjects(rec: TreeScanRecord): void {
  rmSync(rec.objectsDir, { recursive: true, force: true })
}

function scanTreeSync(cwd: string, rec: TreeScanRecord): string | null {
  const env = scanEnv(rec)
  prepareStore(rec)
  if (!existsSync(rec.indexFile)) gitTextSync(cwd, env, ['read-tree', 'HEAD'])
  stageSync(cwd, env, rec)
  const tree = gitTextSync(cwd, env, ['write-tree', '--missing-ok', ...prefixArg(rec)]).trim()
  sweepObjects(rec)
  return tree || null
}

function stageSync(cwd: string, env: NodeJS.ProcessEnv, rec: TreeScanRecord): void {
  if (rec.road === 'exclude') {
    try {
      gitTextSync(cwd, env, ['add', '-A', '--', '.', ...EXCLUDE_HARNESS])
      return
    } catch (err) {
      if (isIndexBusy(err) || (err instanceof GitStepError && err.timedOut)) throw err
      rec.road = 'reset'
    }
  }
  gitTextSync(cwd, env, ['add', '-A', '--', '.'])
  gitTextSync(cwd, env, ['reset', '-q', '--', ...HARNESS_DIRS])
}

async function stageAsync(cwd: string, env: NodeJS.ProcessEnv, rec: TreeScanRecord, watch: RepositoryWatch): Promise<void> {
  if (rec.road === 'exclude') {
    try {
      await gitTextAsync(cwd, env, ['add', '-A', '--', '.', ...EXCLUDE_HARNESS], watch)
      return
    } catch (err) {
      if (isIndexBusy(err) || err instanceof RepositoryGoneError || (err instanceof GitStepError && err.timedOut)) throw err
      rec.road = 'reset'
    }
  }
  await gitTextAsync(cwd, env, ['add', '-A', '--', '.'], watch)
  await gitTextAsync(cwd, env, ['reset', '-q', '--', ...HARNESS_DIRS], watch)
}

async function scanTreeAsync(cwd: string, rec: TreeScanRecord): Promise<string | null> {
  const env = scanEnv(rec)
  const watch: RepositoryWatch = { cwd, gitDir: rec.gitDir }
  prepareStore(rec)
  if (!existsSync(rec.indexFile)) await gitTextAsync(cwd, env, ['read-tree', 'HEAD'], watch)
  await stageAsync(cwd, env, rec, watch)
  const tree = (await gitTextAsync(cwd, env, ['write-tree', '--missing-ok', ...prefixArg(rec)], watch)).trim()
  sweepObjects(rec)
  return tree || null
}

function scanTreePrivateSync(cwd: string, rec: TreeScanRecord): string | null {
  const idxDir = mkdtempSync(path.join(tmpdir(), 'verify-tree-'))
  mkdirSync(path.join(idxDir, 'objects'), { recursive: true })
  try {
    const env = {
      ...subprocessEnv(),
      GIT_INDEX_FILE: path.join(idxDir, 'index'),
      GIT_OBJECT_DIRECTORY: path.join(idxDir, 'objects'),
      GIT_ALTERNATE_OBJECT_DIRECTORIES: rec.repoObjects,
    }
    gitTextSync(cwd, env, ['read-tree', 'HEAD'])
    stageSync(cwd, env, rec)
    return gitTextSync(cwd, env, ['write-tree', '--missing-ok', ...prefixArg(rec)]).trim() || null
  } catch (err) {
    rec.fault = faultFrom(err, rec)
    noticeOnce(rec, `tree unmeasured — ${rec.fault.detail}`)
    return null
  } finally {
    rmSync(idxDir, { recursive: true, force: true })
  }
}

function noticeOnce(rec: TreeScanRecord, text: string): void {
  if (rec.notice !== null) return
  rec.notice = text
  logForDebugging(`[verify] ${text}`, { level: 'warn' })
  notify()
}

function accountScan(rec: TreeScanRecord, ms: number, digest: string | null): void {
  rec.scans++
  rec.lastScanAt = Date.now()
  rec.lastScanMs = ms
  rec.lastDigest = digest
  rec.fault = null
  if (ms > SLOW_SCAN_MS && rec.scans > 1) {
    rec.minIntervalMs = Math.min(SCAN_INTERVAL_CAP_MS, Math.max(SCAN_INTERVAL_FLOOR_MS, rec.minIntervalMs * 2))
    noticeOnce(rec, `tree scan took ${fmtCount(ms)} ms over ${fmtCount(rec.fileCount)} files — the fingerprint now refreshes at most every ${fmtInterval(rec.minIntervalMs)}`)
  }
}

function faultFrom(err: unknown, rec: TreeScanRecord): NonNullable<TreeScanRecord['fault']> {
  const e = err instanceof GitStepError ? err : new GitStepError('scan', String(err), false)
  const detail = e.timedOut
    ? `the scan timed out after ${formatTimeLimit(scanTimeoutMs(), { space: true })} over ${fmtCount(rec.fileCount)} files (git ${e.step})`
    : e.message.slice(0, 160)
  return { kind: e.timedOut ? 'timeout' : 'error', detail, at: Date.now() }
}

function recordFault(rec: TreeScanRecord, err: unknown): void {
  rec.fault = faultFrom(err, rec)
  rec.lastScanAt = Date.now()
  rec.lastDigest = null
  rec.minIntervalMs = Math.min(SCAN_INTERVAL_CAP_MS, Math.max(SCAN_INTERVAL_FLOOR_MS, rec.minIntervalMs * 2))
  if (rec.fault.kind !== 'timeout') rmSync(rec.indexFile, { force: true })
  noticeOnce(rec, `tree unmeasured — ${rec.fault.detail}`)
}

function noticeCeiling(rec: TreeScanRecord): void {
  noticeOnce(rec, `tree unmeasured — ${fmtCount(rec.fileCount)}+ files, above the ${fmtCount(scanCeiling())}-file scan ceiling`)
}

function withinBudget(rec: TreeScanRecord): boolean {
  return rec.minIntervalMs > 0 && rec.lastDigest !== undefined && Date.now() - rec.lastScanAt < rec.minIntervalMs
}

type TreeScanStatus =
  | { state: 'unknown' }
  | { state: 'measured'; fileCount: number; scans: number; lastScanMs: number; minIntervalMs: number; notice: string | null }
  | { state: 'unmeasured'; reason: 'ceiling' | 'timeout' | 'error'; detail: string; fileCount: number; notice: string | null }

export function treeScanStatus(cwd: string): TreeScanStatus {
  const rec = treeScanRecords.get(cwd)
  if (!rec) return { state: 'unknown' }
  if (rec.aboveCeiling) {
    return { state: 'unmeasured', reason: 'ceiling', detail: `${fmtCount(rec.fileCount)}+ files, above the ${fmtCount(scanCeiling())}-file scan ceiling`, fileCount: rec.fileCount, notice: rec.notice }
  }
  if (rec.fault) return { state: 'unmeasured', reason: rec.fault.kind, detail: rec.fault.detail, fileCount: rec.fileCount, notice: rec.notice }
  if (rec.scans === 0) return { state: 'unknown' }
  return { state: 'measured', fileCount: rec.fileCount, scans: rec.scans, lastScanMs: rec.lastScanMs, minIntervalMs: rec.minIntervalMs, notice: rec.notice }
}

function treeScanNote(cwd: string): string | null {
  const s = treeScanStatus(cwd)
  if (s.state === 'unmeasured') return `tree unmeasured — ${s.detail}`
  if (s.state === 'measured' && s.notice !== null) return s.notice
  return null
}

export function markTreeSuspectAfterTurn(): void {
  digestCache.clear()
  for (const [cwd, rec] of treeScanRecords) if (rec === null) treeScanRecords.delete(cwd)
  markGitTreeSuspect('tree')
}

export function computeWorkingTreeDigest(cwd: string, opts?: { fresh?: boolean }): string | null {
  const cached = digestCache.get(cwd)
  if (cached && !opts?.fresh) return cached.digest
  const rec = scanRecordSync(cwd)
  if (rec === null) {
    digestCache.set(cwd, { digest: null, at: Date.now() })
    return null
  }
  if (!repositoryStillThere(rec)) {
    forgetRepository(cwd)
    return null
  }
  if (rec.aboveCeiling) {
    noticeCeiling(rec)
    digestCache.set(cwd, { digest: null, at: Date.now() })
    return null
  }
  if (isReadOnlyDiagnostic()) {
    const digest = scanTreePrivateSync(cwd, rec)
    digestCache.set(cwd, { digest, at: Date.now() })
    return digest
  }
  if (!opts?.fresh && withinBudget(rec)) return rec.lastDigest ?? null
  if (digestInFlight.has(cwd)) return opts?.fresh ? scanTreePrivateSync(cwd, rec) : (rec.lastDigest ?? null)
  const t0 = Date.now()
  let digest: string | null
  try {
    digest = scanTreeSync(cwd, rec)
    accountScan(rec, Date.now() - t0, digest)
  } catch (err) {
    if (isIndexBusy(err)) return opts?.fresh ? scanTreePrivateSync(cwd, rec) : (rec.lastDigest ?? null)
    digest = null
    recordFault(rec, err)
  }
  digestCache.set(cwd, { digest, at: Date.now() })
  return digest
}

export function computeWorkingTreeDigestAsync(cwd: string, opts?: { fresh?: boolean }): Promise<string | null> {
  const cached = digestCache.get(cwd)
  if (cached && !opts?.fresh) return Promise.resolve(cached.digest)
  const inFlight = digestInFlight.get(cwd)
  if (inFlight) return inFlight
  const build = (async (): Promise<string | null> => {
    try {
      const rec = await scanRecordAsync(cwd)
      if (rec === null) {
        digestCache.set(cwd, { digest: null, at: Date.now() })
        return null
      }
      if (!repositoryStillThere(rec)) {
        forgetRepository(cwd)
        return null
      }
      if (rec.aboveCeiling) {
        noticeCeiling(rec)
        digestCache.set(cwd, { digest: null, at: Date.now() })
        return null
      }
      if (!opts?.fresh && withinBudget(rec)) return rec.lastDigest ?? null
      const t0 = Date.now()
      let digest: string | null
      try {
        digest = await scanTreeAsync(cwd, rec)
        accountScan(rec, Date.now() - t0, digest)
      } catch (err) {
        if (err instanceof RepositoryGoneError) {
          forgetRepository(cwd)
          return null
        }
        if (isIndexBusy(err)) return rec.lastDigest ?? null
        digest = null
        recordFault(rec, err)
      }
      digestCache.set(cwd, { digest, at: Date.now() })
      return digest
    } finally {
      digestInFlight.delete(cwd)
    }
  })()
  digestInFlight.set(cwd, build)
  return build
}

function evidencePath(cwd: string): string {
  return path.join(verifyStoreDir(cwd), 'evidence.json')
}
function workspaceEvidencePath(cwd: string): string {
  return path.join(projectLocalPath(cwd, 'verify'), 'evidence.json')
}
function workspaceEvidenceOptIn(): boolean {
  const v = flagEnv('MERCURY_WORKSPACE_EVIDENCE')
  return v === '1' || v === 'true'
}

function loadPersisted(cwd: string, state: OwnerVerificationState): void {
  if (state.persistedLoaded) return
  state.persistedLoaded = true
  try {
    let raw: string
    try {
      raw = readFileSync(evidencePath(cwd), 'utf8')
    } catch {
      raw = readFileSync(workspaceEvidencePath(cwd), 'utf8')
    }
    const parsed = JSON.parse(raw) as { schema?: number; records?: EvidenceRecord[]; progress?: CheckProgress }
    if (parsed.schema !== EVIDENCE_SCHEMA || !Array.isArray(parsed.records)) return
    const saved = parsed.progress
    if (saved && typeof saved.latest?.command === 'string' && Array.isArray(saved.outstanding) &&
        saved.outstanding.every(row => typeof row?.check?.command === 'string' && (row.check.tests === undefined || isTestCoverage(row.check.tests)))) {
      state.progress = saved
      if (saved.latest.tool) saved.latest.tool.seq = 0
    }
    const restored = state.progress !== undefined
    for (const row of parsed.records.slice(-MAX_RECORDS)) {
      if (typeof row?.command !== 'string' || typeof row.ok !== 'boolean') continue
      const record = { ...row, seq: 0, inherited: true as const }
      state.sessionRecords.push(record)
      if (!restored) observeCheck(state, shellCheck(cwd, record), () => summarizeReceipt(cwd, state, true).state === 'verified')
    }
  } catch (error) {
    passedOver(error)
  }
}

function persist(cwd: string, state: OwnerVerificationState): void {
  try {
    const records = state.sessionRecords.slice(-MAX_RECORDS).map(({ inherited: _inherited, ...r }) => r)
    const payload = JSON.stringify({ schema: EVIDENCE_SCHEMA, records, progress: state.progress }, null, 2)
    durableAtomicPublishSync(evidencePath(cwd), payload)
    if (workspaceEvidenceOptIn()) {
      durableAtomicPublishSync(workspaceEvidencePath(cwd), payload)
    }
  } catch (err) {
    logForDebugging(`[verify] the evidence could not be saved, so a resumed session asks for verification again: ${String(err)}`, { level: 'warn' })
  }
}

const MUTATION_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit', 'MultiEdit'])

function isMutationToolCall(toolName: string, _input: unknown): boolean {
  return MUTATION_TOOLS.has(toolName)
}

function canonicalEvidencePath(p: string): string {
  const resolved = path.resolve(p)
  try {
    return realpathSync(resolved)
  } catch {
    return resolved
  }
}

export function markMutation(
  owner?: OwnerKey,
  changedPaths?: readonly string[],
  cwd?: string,
): void {
  const state = ownerStates.get(effectiveOwner(owner))
  state.mutationSeq++
  state.lastMutationAt = Date.now()
  if (changedPaths && changedPaths.length > 0) {
    for (const p of changedPaths) state.unreadChanges.set(canonicalEvidencePath(p), { generation: null, total: null, shown: [] })
  } else {
    state.pendingUnknownMutation = true
  }
  if (cwd !== undefined) digestCache.delete(cwd)
  else digestCache.clear()
  if (cwd !== undefined && treeScanRecords.get(cwd) === null) treeScanRecords.delete(cwd)
  if (cwd !== undefined) verifiableCache.delete(cwd)
  else verifiableCache.clear()
  markGitTreeSuspect('tree')
  notify()
}

export function verifyEvidenceEnabled(): boolean {
  return flagEnabled('MERCURY_VERIFY_EVIDENCE')
}

export function observeCompletedToolCall(
  toolName: string,
  input: unknown,
  ok: boolean,
  cwd: string,
  owner?: OwnerKey,
  lifecycle?: 'terminal' | 'launch',
  shellOutcome?: { code: number; pipelineStatus?: number[] },
): void {
  try {
    if (!verifyEvidenceEnabled()) return
    if (ok && isMutationToolCall(toolName, input)) {
      const p = (input as { file_path?: unknown; notebook_path?: unknown } | undefined)
      const filePath = typeof p?.file_path === 'string' ? p.file_path : typeof p?.notebook_path === 'string' ? p.notebook_path : null
      markMutation(owner, filePath ? [filePath] : undefined, cwd)
      return
    }
    if (toolName === 'Bash' || toolName === 'PowerShell') {
      if (lifecycle === 'launch') return
      const command = String((input as { command?: unknown } | undefined)?.command ?? '')
      if (ok && /(^|[\s;&|(])git\s/.test(command)) markGitTreeSuspect('git')
      recordShellCommandOutcome(command, shellOutcome?.code ?? (ok ? 0 : 1), cwd, owner, shellOutcome?.pipelineStatus)
    }
  } catch (error) {
    logForDebugging(`[verify] observeCompletedToolCall failed: ${String(error)}`, { level: 'error' })
    passedOver(error)
  }
}


const verifiableCache = new Map<string, { verdict: boolean; at: number }>()
const VERIFIABLE_TTL_MS = 60_000
const VERIFIABLE_NEGATIVE_TTL_MS = 5_000

export function workspaceVerifiable(cwd: string, owner?: OwnerKey): boolean {
  const state = ownerStates.peek(effectiveOwner(owner))
  if (state?.sessionRecords.some(r => r.scope !== 'read-back')) return true
  const cached = verifiableCache.get(cwd)
  if (
    cached &&
    Date.now() - cached.at <
      (cached.verdict ? VERIFIABLE_TTL_MS : VERIFIABLE_NEGATIVE_TTL_MS)
  ) {
    return cached.verdict
  }
  let verdict = false
  try {
    const has = (rel: string): boolean => {
      try {
        return existsSync(path.join(cwd, rel))
      } catch (error) {
        passedOver(error)
        return false
      }
    }
    try {
      if (loadDeclaredGates(cwd).length > 0) verdict = true
    } catch (error) {
      logForDebugging(`[verify] declared gates unreadable in ${cwd}, so they are not counted: ${String(error)}`, { level: 'warn' })
    }
    if (!verdict && has('project.godot')) verdict = true
    if (!verdict && has('package.json')) {
      try {
        const pkg = JSON.parse(readFileSync(path.join(cwd, 'package.json'), 'utf8')) as {
          scripts?: Record<string, unknown>
        }
        const s = pkg.scripts ?? {}
        verdict = ['test', 'typecheck', 'verify', 'check', 'lint'].some(k => typeof s[k] === 'string')
      } catch (error) {
        passedOver(error)
      }
    }
    if (!verdict) {
      verdict = ['vitest.config.ts', 'vitest.config.js', 'jest.config.ts', 'jest.config.js', 'Makefile'].some(has)
    }
    if (!verdict && has('scripts')) {
      try {
        verdict = readdirSync(path.join(cwd, 'scripts'), { withFileTypes: true }).some(
          d => d.isDirectory() && existsSync(path.join(cwd, 'scripts', d.name, 'run-all.sh')),
        )
      } catch (error) {
        passedOver(error)
      }
    }
  } catch {
    verdict = false
  }
  verifiableCache.set(cwd, { verdict, at: Date.now() })
  return verdict
}

export type LinesShown = { generation: string | null; start: number; rows: readonly string[]; widest: number; total: number }

function unshownLines(shown: readonly LineSpan[], total: number): LineSpan[] {
  const missing: LineSpan[] = []
  let next = 1
  for (const span of [...shown].sort((a, b) => a.start - b.start)) {
    if (span.start > next) missing.push({ start: next, end: Math.min(span.start - 1, total) })
    next = Math.max(next, span.end + 1)
    if (next > total) break
  }
  if (next <= total) missing.push({ start: next, end: total })
  return missing
}

function shownWhole(start: number, rows: readonly string[], widest: number): LineSpan[] {
  const spans: LineSpan[] = []
  rows.forEach((row, i) => {
    if (row.length > widest) return
    const line = start + i
    const last = spans.at(-1)
    if (last !== undefined && last.end === line - 1) last.end = line
    else spans.push({ start: line, end: line })
  })
  return spans
}

export function unreadChangesOf(owner?: OwnerKey): Array<{ path: string; missing: LineSpan[] | null }> {
  const state = ownerStates.peek(effectiveOwner(owner))
  return state === undefined ? [] : [...state.unreadChanges].map(([path, unread]) => ({ path, missing: unread.total === null ? null : unshownLines(unread.shown, unread.total) }))
}

function readBack(cwd: string, filePath: string, owner: OwnerKey | undefined, whole: (unread: UnreadChange) => boolean): void {
  if (!verifyEvidenceEnabled()) return
  const state = ownerStates.get(effectiveOwner(owner))
  const abs = canonicalEvidencePath(filePath)
  const unread = state.unreadChanges.get(abs)
  if (unread === undefined || !whole(unread)) return
  state.unreadChanges.delete(abs)
  if (
    state.unreadChanges.size === 0 &&
    !state.pendingUnknownMutation &&
    state.mutationSeq > (state.sessionRecords.at(-1)?.seq ?? 0) &&
    !workspaceVerifiable(cwd, owner)
  ) {
    recordEvidence(
      cwd,
      {
        command: '(read-back)',
        ok: true,
        scope: 'read-back',
        coverage: 'changed files read back (no verification machinery in this workspace)',
      },
      owner,
    )
  }
}

export function noteWholeReadBack(cwd: string, filePath: string, owner?: OwnerKey): void {
  readBack(cwd, filePath, owner, () => true)
}

export function noteLinesReadBack(cwd: string, filePath: string, lines: LinesShown, owner?: OwnerKey): void {
  readBack(cwd, filePath, owner, unread => {
    if (unread.generation !== lines.generation) unread.shown = []
    unread.generation = lines.generation
    unread.total = lines.total
    unread.shown.push(...shownWhole(lines.start, lines.rows, lines.widest))
    return unshownLines(unread.shown, lines.total).length === 0
  })
}



export function stripQuotedShellArgs(text: string): string {
  return text.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""')
}

function stripVerificationPrefixes(segment: string): string {
  const tokens = segment.trim().split(/\s+/)
  while (tokens.length > 0) {
    const head = tokens[0]!.replace(/^.*[\\/]/, '').toLowerCase()
    if (/^[A-Za-z_][\w]*=/.test(tokens[0]!)) { tokens.shift(); continue }
    if (!['timeout', 'nice', 'nohup', 'stdbuf', 'env'].includes(head)) break
    tokens.shift()
    while (tokens[0]?.startsWith('-')) {
      const option = tokens.shift()!
      if (option === '--') break
      if (['-k', '--kill-after', '-s', '--signal', '-n', '--adjustment', '-i', '-o', '-e', '--input', '--output', '--error', '-u', '--unset'].includes(option)) tokens.shift()
    }
    if (head === 'timeout') {
      if (!/^\d+(?:\.\d+)?[smhd]?$/.test(tokens[0] ?? '')) return segment.trim()
      tokens.shift()
    }
  }
  if (/^(?:python(?:3(?:\.\d+)?)?|py)(?:\.exe)?$/.test(tokens[0]?.replace(/^.*[\\/]/, '') ?? '')) {
    let index = 1
    while (/^-(?:[IBuEsSOd]+|3(?:\.\d+)?|[WX].*)$/.test(tokens[index] ?? '')) {
      const flag = tokens[index]!
      tokens.splice(index, flag === '-W' || flag === '-X' ? 2 : 1)
    }
  }
  return tokens.join(' ')
}

function leadingShellCommandToken(segment: string): string {
  const tok = stripVerificationPrefixes(segment).split(/\s+/)[0] ?? ''
  return tok.replace(/^.*[\\/]/, '').toLowerCase()
}

const NOOP_COMMAND_HEADS: ReadonlySet<string> = new Set([
  'echo', 'printf', 'true', 'false', ':', 'cat', 'ls', 'pwd', 'test', '[',
  'grep', 'rg', 'head', 'tail', 'sed', 'awk', 'wc', 'cut', 'sort', 'uniq', 'diff', 'cmp', 'sleep', 'wait',
])

type ShellChainOp = '&&' | 'pipe' | 'or' | 'break'
interface ShellCommandSegment {
  text: string
  opBefore: ShellChainOp | 'start'
}

export function splitShellControlOps(command: string): ShellCommandSegment[] {
  return splitRawShellControlOps(command).map(segment => ({
    ...segment,
    text: stripQuotedShellArgs(segment.text).replace(/\d*>&\d*/g, '>').replace(/&>>?/g, '>'),
  }))
}

function splitRawShellControlOps(command: string): ShellCommandSegment[] {
  const masked = command.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\\[^\n]|\d*>&\d*|&>>?/g, text => ' '.repeat(text.length))
  const segments: ShellCommandSegment[] = []
  let opBefore: ShellCommandSegment['opBefore'] = 'start'
  let start = 0
  for (const match of masked.matchAll(/&&|\|\||;|\n|&|\|/g)) {
    const text = command.slice(start, match.index)
    if (text.trim()) segments.push({ text, opBefore })
    const op = match[0]
    opBefore = op === '&&' ? '&&' : op === '|' ? 'pipe' : op === '||' ? 'or' : 'break'
    start = match.index + op.length
  }
  const text = command.slice(start)
  if (text.trim()) segments.push({ text, opBefore })
  return segments
}

export function pipefailActiveBefore(
  segments: readonly ShellCommandSegment[],
  i: number,
): boolean {
  for (let j = 0; j < i; j++) {
    if (/\bset\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*o\s+pipefail\b/.test(segments[j]!.text)) return true
  }
  return false
}

function parseProjectVerifyPattern(): { pattern: RegExp | null; error: string | null } {
  const raw = flagEnv('MERCURY_VERIFY_PATTERN')
  if (!raw) return { pattern: null, error: null }
  try {
    return { pattern: new RegExp(raw, 'i'), error: null }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logForDebugging(`[verify] invalid MERCURY_VERIFY_PATTERN (${message})`, { level: 'warn' })
    return { pattern: null, error: message }
  }
}

function projectVerifyPattern(): RegExp | null {
  return parseProjectVerifyPattern().pattern
}

function verifyPatternNote(): string | null {
  const { error } = parseProjectVerifyPattern()
  return error === null
    ? null
    : `MERCURY_VERIFY_PATTERN is not a valid regular expression (${error}); fix it so matching commands count as verification.`
}

function verbScope(verb: string): VerificationScope {
  const v = verb.toLowerCase()
  if (v === 'test') return 'test'
  if (v === 'typecheck') return 'typecheck'
  if (v === 'build') return 'build'
  if (v === 'lint') return 'lint'
  return 'check'
}

const GENERIC_VERBS = 'test|build|typecheck|lint|check|validate|verify|ci'

const NPM_VERB_RE = new RegExp(
  `\\b(npm|yarn|pnpm|bun)\\s+(?:(?:--prefix|-w|--workspace|-C|--dir|--cwd|cwd|--filter|-F)(?:[=\\s]\\S+)?\\s+)?(?:workspace\\s+\\S+\\s+)?(?:run\\s+)?(${GENERIC_VERBS})(?::\\S+)?\\b`,
  'i',
)
const MAKE_VERB_RE = new RegExp(`\\bmake\\s+(${GENERIC_VERBS})\\b`, 'i')
const JUST_VERB_RE = new RegExp(`\\bjust\\s+(${GENERIC_VERBS})\\b`, 'i')

interface VerifyClassification {
  exitCode?: number
  scope: VerificationScope
  coverage: string
  gateId?: string
  minRuns?: number
}

const RUNS_NOTHING_RE = /(?:^|\s)(?:--help|-h|-\?|--version|--list|--list-tests|--listTests|-list|--collect-only|--co|--dry-run|--just-print|--recon|--no-run|--showConfig)(?=[\s=]|$)/
const HELP_VERB_RE = /^\S+\s+help(?:\s|$)/
const MAKE_DRY_RUN_RE = /^\S*make\s+(?:\S+\s+)*-[a-zA-Z]*n[a-zA-Z]*(?:\s|$)/

function runsNothing(command: string): boolean {
  return RUNS_NOTHING_RE.test(command) || HELP_VERB_RE.test(command) || MAKE_DRY_RUN_RE.test(command)
}

function classifyVerifySegment(
  segment: string,
  cwd?: string,
): VerifyClassification | null {
  const c = stripVerificationPrefixes(segment)
  if (!c || NOOP_COMMAND_HEADS.has(leadingShellCommandToken(c))) return null
  if (cwd !== undefined) {
    try {
      const declared = matchDeclaredGate(c, cwd)
      if (declared) return declared
    } catch (error) {
      logForDebugging(`[verify] declared gates unreadable in ${cwd}: ${String(error)}`, { level: 'warn' })
    }
  }
  if (runsNothing(c)) return null
  if (/scripts\/typecheck\/run-all\.sh|bun run typecheck\b/.test(c)) {
    return { scope: 'typecheck', coverage: 'strict typecheck floor' }
  }
  const suite = c.match(/scripts\/([a-z0-9-]+)\/run-all\.sh/)
  if (suite?.[1]) return { scope: 'suite', coverage: `scripts/${suite[1]} suite` }
  const proof = c.match(/(prove-[a-z0-9-]+\.ts)/)
  if (proof?.[1]) return { scope: 'proof', coverage: proof[1] }
  if (/bun run verify:fast\b/.test(c)) {
    return { scope: 'fast', coverage: 'verify:fast (slice rung)' }
  }
  if (/bun run verify\b/.test(c)) return { scope: 'full-gate', coverage: 'full gate (bun run verify)' }
  if (/bun run artifact:smoke\b/.test(c)) return { scope: 'artifact-smoke', coverage: 'isolated artifact smoke' }
  if (/bun run build\.ts|bun run build\b/.test(c)) return { scope: 'build', coverage: 'real artifact build' }
  if (/\bbun\s+(run\s+)?test\b|\bvitest\b/.test(c)) return { scope: 'test', coverage: 'test run' }
  const npm = c.match(NPM_VERB_RE)
  if (npm?.[1] && npm[2]) {
    return { scope: verbScope(npm[2]), coverage: `${npm[1].toLowerCase()} ${npm[2].toLowerCase()}` }
  }
  if (/\bpytest\b/i.test(c)) return { scope: 'test', coverage: 'pytest' }
  if (/(?:^|\s)(?:python(?:3(?:\.\d+)?)?|py)(?:\.exe)?\s+(?:-3(?:\.\d+)?\s+)?-m\s+unittest(?:\s|$)/i.test(c)) return { scope: 'test', coverage: 'python unittest' }
  if (/\bpython3?\s+\S*test/i.test(c)) return { scope: 'test', coverage: 'python test run' }
  if (/^(?:\S*[\\/])?go(?:\.exe)? build \.\/\.\.\.$/.test(c)) return { scope: 'build', coverage: 'go build' }
  if (/^(?:\S*[\\/])?go(?:\.exe)? vet \.\/\.\.\.$/.test(c)) return { scope: 'lint', coverage: 'go vet' }
  if (/^(?:\S*[\\/])?cmake(?:\.exe)? --build (?!-)[^\s]+$/.test(c)) return { scope: 'build', coverage: 'cmake --build' }
  if (/\bgo\s+test\b/i.test(c)) return { scope: 'test', coverage: 'go test' }
  const cargo = c.match(/\bcargo\s+(test|build|check)\b/i)
  if (cargo?.[1]) return { scope: verbScope(cargo[1]), coverage: `cargo ${cargo[1].toLowerCase()}` }
  if (/\btsc\b/.test(c)) return { scope: 'typecheck', coverage: 'tsc' }
  if (/\bjest\b/i.test(c)) return { scope: 'test', coverage: 'jest' }
  const make = c.match(MAKE_VERB_RE)
  if (make?.[1]) return { scope: verbScope(make[1]), coverage: `make ${make[1].toLowerCase()}` }
  if (/\bnode\s+--test\b/i.test(c)) return { scope: 'test', coverage: 'node --test' }
  const just = c.match(JUST_VERB_RE)
  if (just?.[1]) return { scope: verbScope(just[1]), coverage: `just ${just[1].toLowerCase()}` }
  const gradle = c.match(/\bgradlew?\s+(test|check|build)\b/i)
  if (gradle?.[1]) return { scope: verbScope(gradle[1]), coverage: `gradle ${gradle[1].toLowerCase()}` }
  const mvn = c.match(/\bmvn\s+(?:-\S+\s+)*(test|verify|package)\b/i)
  if (mvn?.[1]) return { scope: mvn[1].toLowerCase() === 'test' ? 'test' : 'check', coverage: `mvn ${mvn[1].toLowerCase()}` }
  if (/\bsbt\s+test\b/i.test(c)) return { scope: 'test', coverage: 'sbt test' }
  const dotnet = c.match(/\bdotnet\s+(test|build)\b/i)
  if (dotnet?.[1]) return { scope: verbScope(dotnet[1]), coverage: `dotnet ${dotnet[1].toLowerCase()}` }
  const bazel = c.match(/\bbazel\s+(test|build)\b/i)
  if (bazel?.[1]) return { scope: verbScope(bazel[1]), coverage: `bazel ${bazel[1].toLowerCase()}` }
  if (/\brake\s+(test|spec)\b/i.test(c)) return { scope: 'test', coverage: 'rake test' }
  if (/\bmix\s+test\b/i.test(c)) return { scope: 'test', coverage: 'mix test' }
  if (/\btox\b(?!\S)/i.test(c)) return { scope: 'test', coverage: 'tox' }
  if (/\bgodot[\w.-]*(\s|$)/i.test(c)) {
    const script = c.match(/(?:--script|-s)\s+(\S+)/i)
    if (/--headless\b/i.test(c) && script?.[1]) {
      return { scope: 'test', coverage: `godot headless ${script[1]}` }
    }
    if (/--check-only\b|--validate-only\b/i.test(c)) {
      return { scope: 'check', coverage: 'godot parse check' }
    }
  }
  if (/\bgreen-?gate\b/i.test(c)) return { scope: 'check', coverage: 'green-gate runner' }
  const script = c.match(/^\s*(?:bash|sh)\s+(\S*(?:test|check|verify|gate|suite|ci|lint)\S*)/i)
    ?? c.match(/^\s*(\.\/\S*(?:test|check|verify|gate|suite|ci|lint)\S*)/i)
  if (script?.[1]) return { scope: 'check', coverage: `project script ${script[1]}` }
  const extra = projectVerifyPattern()
  if (extra?.test(c)) return { scope: 'check', coverage: 'project verify pattern (MERCURY_VERIFY_PATTERN)' }
  return null
}

export function isVerifySegment(segment: string, cwd?: string): boolean {
  return classifyVerifySegment(stripQuotedShellArgs(segment), cwd) !== null
}

export function classifyDeclaredCheck(command: string): { scope: VerificationScope; coverage: string } | null {
  const cls = classifyVerifySegment(stripQuotedShellArgs(command))
  return cls === null ? null : { scope: cls.scope, coverage: cls.coverage }
}

const SAFE_TAIL_HEADS = new Set(['git', 'echo', 'printf', 'true', ':'])

function safeTailSegment(segment: string): boolean {
  if (/(^|\s)>>?\s/.test(segment) && !/>{1,2}\s*['"]?\/(?:dev|proc)\//.test(segment)) {
    return false
  }
  return SAFE_TAIL_HEADS.has(leadingShellCommandToken(segment))
}

function pyrightJsonCheck(command: string): boolean {
  if (!command.endsWith(' --outputjson')) return false
  const parsed = tryParseShellCommand(command)
  if (!parsed.success || !parsed.tokens.every(token => typeof token === 'string')) return false
  const [bin, ...args] = parsed.tokens.map(token => token.replaceAll('\\', '/'))
  if (!bin || args.pop() !== '--outputjson') return false
  if (/(?:^|\/)pyright(?:\.cmd)?$/.test(bin)) return args.length === 0
  if (!/(?:^|\/)node(?:\.exe)?$/.test(bin)) return false
  if (args.length === 1) return args[0]!.endsWith('/pyright/index.js')
  return args.length === 4 && args[0]!.endsWith('/pyright/launch.cjs') && args[1]!.endsWith('/pyright/pyright.pack') && args[3] === 'index.js'
}

function classifyVerificationCommand(
  command: string,
  cwd?: string,
  outcome?: { code: number; pipelineStatus?: number[] },
): VerifyClassification | null {
  if (pyrightJsonCheck(command)) return { scope: 'typecheck', coverage: 'pyright' }
  const segments = splitShellControlOps(command)
  outer: for (let i = 0; i < segments.length; i++) {
    const cls = classifyVerifySegment(segments[i]!.text, cwd)
    if (!cls) continue
    for (let j = 0; j <= i; j++) {
      const seg = segments[j]!
      if (seg.opBefore === 'or') continue outer
      if (j < i && /^\s*cd\s+['"]?[/~]/.test(seg.text)) continue outer
    }
    const pipelineExit = recordedPipelineExit(segments, i, outcome)
    if (pipelineExit !== undefined) {
      if (outcome!.code !== 0 && segments.slice(0, i + 1).some(segment => segment.opBefore === '&&')) continue
      return { ...cls, exitCode: pipelineExit }
    }
    if (verifyExitPropagates(segments, i)) return cls
  }
  return null
}

function recordedPipelineExit(
  segments: readonly ShellCommandSegment[],
  i: number,
  outcome?: { pipelineStatus?: number[] },
): number | undefined {
  const pipeline = outcome?.pipelineStatus
  if (pipeline && segments[i]!.opBefore !== 'pipe' && segments[i + 1]?.opBefore === 'pipe' && segments.slice(i + 1).every(segment => segment.opBefore === 'pipe') && pipeline.length === segments.length - i && pipeline.every(code => Number.isInteger(code) && code >= 0)) return pipeline[0]
  return undefined
}

function verificationInvocation(segment: string): string {
  return segment.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\d*(?:>>?|<)\s*(?:&\d+|[^\s;&|]+)/g, part => /^["']/.test(part) ? part : '').trim()
}

function printsShellStatus(segment: string): boolean {
  if (!/^(echo|printf)$/.test(leadingShellCommandToken(segment))) return false
  let quote: string | undefined
  for (let i = 0; i < segment.length; i++) {
    const char = segment[i]
    if (char === '\\' && quote !== "'") { i++; continue }
    if (char === quote) { quote = undefined; continue }
    if ((char === '"' || char === "'") && quote === undefined) { quote = char; continue }
    if (quote !== "'" && char === '$' && (segment[i + 1] === '?' || segment.slice(i + 1, i + 4) === '{?}')) return true
  }
  return false
}

function hasMaskedVerification(
  command: string,
  cwd: string,
  pipelineStatus?: number[],
): boolean {
  const segments = splitShellControlOps(command)
  const raw = splitRawShellControlOps(command)
  return segments.some((segment, i) => {
    if (segment.opBefore === 'pipe' || !classifyVerifySegment(segment.text, cwd)) return false
    if (segments.slice(0, i + 1).some(prior => prior.opBefore === 'or' || /^(sleep|wait)$/.test(leadingShellCommandToken(prior.text)))) return false
    const nextOp = segments[i + 1]?.opBefore
    if (nextOp !== 'pipe' && nextOp !== 'or') return false
    if (nextOp === 'pipe' && (pipefailActiveBefore(segments, i) || recordedPipelineExit(segments, i, { pipelineStatus }) !== undefined)) return false
    if (nextOp === 'or' && printsShellStatus(raw[i + 1]!.text)) return false
    const invocation = verificationInvocation(raw[i]!.text)
    for (let j = i + 1; j < raw.length - 1; j++) {
      if (/^(cd|pushd|popd)$/.test(leadingShellCommandToken(raw[j]!.text))) break
      if (raw[j]!.opBefore !== 'pipe' && raw[j]!.opBefore !== 'or' && verificationInvocation(raw[j]!.text) === invocation && raw[j + 1]!.opBefore === 'break' && printsShellStatus(raw[j + 1]!.text)) return false
    }
    return true
  })
}

function verifyExitPropagates(
  segments: readonly ShellCommandSegment[],
  i: number,
): boolean {
  const pipefail = pipefailActiveBefore(segments, i)
  for (let j = i + 1; j < segments.length; j++) {
    const op = segments[j]!.opBefore
    if (op === 'pipe' && pipefail) continue
    if (op !== '&&') return false
    if (!classifyVerifySegment(segments[j]!.text) && !safeTailSegment(segments[j]!.text)) {
      return false
    }
  }
  return true
}

function shellCheck(cwd: string, record: EvidenceRecord) {
  const kind = record.scope === 'test' || record.scope === 'suite' ? 'test' : record.scope === 'build' ? 'build' : 'verify'
  const gate = record.gateId !== undefined && record.minRuns !== undefined && record.minRuns > 1
    ? { id: record.gateId, minRuns: record.minRuns } : undefined
  return {
    kind, outcome: record.ok ? 'ok' : 'failed', at: record.ranAt,
    check: {
      dir: cwd, tree: record.treeDigest, scope: record.scope, command: record.command,
      ...(record.scope === 'read-back' ? {} : { tool: 'Bash' }),
      ...(record.startedAt !== undefined ? { startedAt: record.startedAt } : {}), ...(gate ? { gate } : {}),
    },
  } as const
}

function observeCheck(state: OwnerVerificationState, step: CheckObservation, current: () => boolean, tool?: LatestCheck['tool']): void {
  const { kind, at, outcome, check } = step
  if (!check?.command || outcome === 'info') return
  const { outstanding, resolved } = reconcileChecks(state.progress?.outstanding ?? [], { kind, at, outcome, check }, current)
  const selection = selectionNote(check) ?? (check.scope === 'combined' || check.scope?.startsWith('fold:') ? 'combined checks only' : undefined)
  state.progress = {
    outstanding,
    latest: { command: check.command, outcome, at, resolved, ...(selection ? { selection } : {}), ...(tool ? { tool } : {}) },
  }
}

export function recordToolCheck(cwd: string, owner: OwnerKey, step: CheckObservation): void {
  if (!verifyEvidenceEnabled() || !step.check?.command || step.outcome === 'info') return
  const state = ownerStates.get(owner)
  loadPersisted(cwd, state)
  const { dir, tree, startedAt } = step.check
  const current = state.lastMutationAt === null || (startedAt ?? step.at) >= state.lastMutationAt
  observeCheck(state, step, () => current, { dir, tree, seq: current ? state.mutationSeq : state.mutationSeq - 1 })
  persist(cwd, state)
  notify()
}

type EvidenceRecordedSubscriber = (owner: OwnerKey, record: EvidenceRecord, cwd: string, step: ReturnType<typeof shellCheck>) => void
const evidenceSubscribers = new Set<EvidenceRecordedSubscriber>()

export function subscribeEvidenceRecorded(cb: EvidenceRecordedSubscriber): () => void {
  evidenceSubscribers.add(cb)
  return () => {
    evidenceSubscribers.delete(cb)
  }
}

export function captureVerificationStart(command: string, cwd: string, owner?: OwnerKey): VerificationStart | undefined {
  if (!verifyEvidenceEnabled() || !classifyVerificationCommand(command, cwd)) return undefined
  return { treeDigest: computeWorkingTreeDigest(cwd, { fresh: true }), startedAt: Date.now(), mutationSeq: ownerStates.get(effectiveOwner(owner)).mutationSeq }
}

function recordEvidence(
  cwd: string,
  e: {
    command: string
    ok: boolean
    scope: VerificationScope
    coverage: string
    gateId?: string
    minRuns?: number
  },
  owner?: OwnerKey,
  start?: VerificationStart,
): void {
  const resolvedOwner = effectiveOwner(owner)
  const state = ownerStates.get(resolvedOwner)
  loadPersisted(cwd, state)
  const record: EvidenceRecord = {
    ...e,
    ranAt: Date.now(),
    ...(start ? { startedAt: start.startedAt } : {}),
    treeDigest: start ? start.treeDigest : computeWorkingTreeDigest(cwd, { fresh: true }),
    seq: start?.mutationSeq ?? state.mutationSeq,
  }
  delete state.unscoredVerification
  state.unreadChanges.clear()
  state.pendingUnknownMutation = false
  state.sessionRecords.push(record)
  if (state.sessionRecords.length > MAX_RECORDS) {
    state.sessionRecords = state.sessionRecords.slice(-MAX_RECORDS)
  }
  const step = shellCheck(cwd, record)
  observeCheck(state, step, () => summarizeReceipt(cwd, state).state === 'verified')
  persist(cwd, state)
  for (const cb of evidenceSubscribers) {
    try {
      cb(resolvedOwner, record, cwd, step)
    } catch (error) {
      passedOver(error)
    }
  }
  notify()
}

export function takeUnscoredVerification(owner?: OwnerKey): string | undefined {
  const state = ownerStates.peek(effectiveOwner(owner))
  const command = state?.unscoredVerification
  if (state) delete state.unscoredVerification
  return command === undefined ? undefined : `The check \`${command}\` did not count: its runner's exit status was hidden by the shell command. Run it without the pipe or masking tail.`
}

export function recordShellCommandOutcome(
  command: string,
  exitCode: number,
  cwd: string,
  owner?: OwnerKey,
  pipelineStatus?: number[],
  start?: VerificationStart,
): void {
  try {
    if (!verifyEvidenceEnabled()) return
    const cls = classifyVerificationCommand(command, cwd, { code: exitCode, pipelineStatus })
    if (cls) recordEvidence(cwd, { command, ok: (cls.exitCode ?? exitCode) === 0, ...cls }, owner, start)
    else if (hasMaskedVerification(command, cwd, pipelineStatus)) {
      ownerStates.get(effectiveOwner(owner)).unscoredVerification = command.replace(/\s+/g, ' ').slice(0, 240)
    }
  } catch (error) {
    logForDebugging(`[verify] recordShellCommandOutcome failed: ${String(error)}`, { level: 'error' })
    passedOver(error)
  }
}

export function evidenceRecordsFor(owner?: OwnerKey): readonly EvidenceRecord[] {
  const state = ownerStates.peek(effectiveOwner(owner))
  return state ? state.sessionRecords.filter(r => r.inherited !== true) : []
}

function commandLabel(command: string): string {
  const text = command.replace(/\s+/g, ' ').trim()
  return text.length > 120 ? `${text.slice(0, 119)}…` : text
}

export function verificationSummary(
  cwd: string,
  opts?: { skipDigest?: boolean; owner?: OwnerKey },
): VerificationSnapshot {
  const state = ownerStates.get(effectiveOwner(opts?.owner))
  loadPersisted(cwd, state)
  const receipt = summarizeReceipt(cwd, state, opts?.skipDigest)
  const latest = state.progress?.latest ?? null
  const outstanding = state.progress?.outstanding ?? []
  let status: VerificationState = receipt.state
  const notes: string[] = []
  if (latest?.tool) {
    const { tree, dir, seq } = latest.tool
    const current = !opts?.skipDigest && tree !== null && dir === cwd ? computeWorkingTreeDigest(cwd, { fresh: true }) : null
    const stale = seq !== state.mutationSeq || (current !== null && current !== tree)
    status = latest.outcome === 'failed' ? 'failed' : latest.outcome === 'indeterminate' ? 'partial' : stale ? 'stale' : 'verified'
    notes.push(`latest: ${commandLabel(latest.command)} ${latest.outcome === 'ok' ? 'passed' : latest.outcome} (${ageLabel(latest.at)})`)
    if (stale) notes.push('files changed since the check started')
  } else notes.push(receipt.detail)
  if (latest?.selection) notes.push(latest.selection)
  if (latest?.resolved) notes.push(resolutionNote(latest.resolved))
  if (outstanding.length) {
    const first = outstanding[0]!.check?.command
    notes.push(`${outstanding.length} unresolved${first ? `: ${commandLabel(first)}` : ''}`)
  }
  if (status === 'verified' && (outstanding.length || latest?.selection)) status = 'partial'
  const detail = [...notes, treeScanNote(cwd), verifyPatternNote()].filter(Boolean).join(' · ')
  return { state: status, detail, receipt, latest, outstanding }
}

function summarizeReceipt(cwd: string, state: OwnerVerificationState, skipDigest?: boolean): EvidenceReceipt {
  const last = state.sessionRecords.at(-1) ?? null
  const mutations = state.mutationSeq - (last?.seq ?? 0)
  const evidence = { lastEvidence: last, mutationsSinceEvidence: mutations }
  if (!last) {
    const detail = mutations > 0 ? `${mutations} mutation(s) this session — no verification evidence yet` : 'no verification evidence for this tree yet'
    return { ...evidence, state: 'unverified', detail }
  }
  const label = last.scope === 'read-back' ? last.coverage : commandLabel(last.command)
  if (!last.ok) {
    const since = mutations > 0 ? ` · ${mutations} mutation(s) since` : ''
    return { ...evidence, state: 'failed', detail: `latest: ${label} failed (${ageLabel(last.ranAt)})${since}` }
  }
  if (mutations > 0) {
    return { ...evidence, state: 'stale', detail: `${mutations} mutation(s) after the last evidence (${label}, ${ageLabel(last.ranAt)})` }
  }
  if (last.gateId !== undefined && (last.minRuns ?? 1) > 1) {
    const need = last.minRuns ?? 1
    let got = 0
    for (let i = state.sessionRecords.length - 1; i >= 0; i--) {
      const r = state.sessionRecords[i]!
      if (r.gateId !== last.gateId) continue
      if (!r.ok || r.seq !== last.seq) break
      got++
    }
    if (got < need) {
      return { ...evidence, state: 'stale', detail: `soak ${got}/${need} — ${last.coverage} needs ${need} green runs on this tree` }
    }
  }
  if (!skipDigest && last.treeDigest !== null) {
    const current = computeWorkingTreeDigest(cwd, { fresh: true })
    if (current !== null && current !== last.treeDigest) {
      return { ...evidence, state: 'stale', detail: `tree changed since the last evidence (${label}, ${ageLabel(last.ranAt)})` }
    }
  }
  return { ...evidence, state: 'verified', detail: `latest: ${label} passed (${ageLabel(last.ranAt)})` }
}

function ageLabel(t: number): string {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000))
  if (s < 90) return `${s}s ago`
  if (s < 5400) return `${Math.round(s / 60)}m ago`
  return `${Math.round(s / 3600)}h ago`
}
