import { execFile } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync, statSync, accessSync, constants as fsConstants } from 'node:fs'
import { basename, dirname, isAbsolute, join, parse, resolve, sep } from 'node:path'

import { memoizeWithLRU } from '../async/memoize.js'

import type { GitUnavailable, GitWorktreeInfo } from './gitShapes.js'
import { getCwd } from '../files/cwd.js'
import { MERCURY_PROJECT_DIR } from '../settings/projectConfig.js'
import { projectScopePathspec } from '../files/projectBoundary.js'
import { logForDebugging } from '../logs/debugLog.js'
import { execFileNoThrowWithCwd } from '../processes/execFileNoThrow.js'
import {
  getCachedBranch,
  getCachedDefaultBranch,
  getCachedHead,
  getCachedRemoteUrl,
  getWorktreeCountFromFs,
  subscribeGitChanges,
  type GitChangeSignal,
} from './gitFilesystem.js'
import { subprocessEnv } from '../processes/subprocessEnv.js'
import { gitArgsAsync } from './spawnArgs.js'
import { findGitRoot, makeCachedFinder, type CachedFinder } from './gitRoot.js'
import { gitExe } from './gitExe.js'
import { isENOENT } from '../errors/errors.js'
import { passedOver } from '../errors/passedOver.js'
import { startTimeout, stopTimeout } from '../async/timers.js'

export { findGitRoot } from './gitRoot.js'
export { gitExe } from './gitExe.js'


export const findCanonicalGitRoot: CachedFinder = makeCachedFinder(startPath => {
  const inputRoot = findGitRoot(startPath)
  if (inputRoot === null) return null
  try {
    let gitEntry: string
    try {
      gitEntry = readFileSync(join(inputRoot, '.git'), 'utf8').trim()
    } catch {
      return inputRoot
    }
    if (!gitEntry.startsWith('gitdir:')) return inputRoot
    const declared = gitEntry.slice('gitdir:'.length).trim()
    const gitDir = resolve(inputRoot, declared)
    const resolvedGitDir = realpathSync(gitDir)
    let commonDirPointer: string
    try {
      commonDirPointer = readFileSync(join(resolvedGitDir, 'commondir'), 'utf8').trim()
    } catch {
      return inputRoot
    }
    const commonDir = realpathSync(resolve(resolvedGitDir, commonDirPointer))
    if (dirname(resolvedGitDir) !== join(commonDir, 'worktrees')) return inputRoot
    const backLink = readFileSync(join(resolvedGitDir, 'gitdir'), 'utf8').trim()
    const expectedBackLink = join(realpathSync(inputRoot), '.git')
    if (resolve(backLink) !== expectedBackLink) return inputRoot
    const identity = basename(commonDir) === '.git' ? dirname(commonDir) : commonDir
    return identity.normalize('NFC')
  } catch {
    return inputRoot
  }
})


const IS_GIT_CACHE_ENTRIES = 50

export const getIsGit = memoizeWithLRU(
  async (): Promise<boolean> => {
    const result = findGitRoot(getCwd()) !== null
    return result
  },
  () => resolve(getCwd()),
  IS_GIT_CACHE_ENTRIES,
)

async function getHead(): Promise<string> {
  return getCachedHead()
}

export async function getBranch(cwd?: string): Promise<string> {
  if (cwd === undefined) return getCachedBranch()
  const result = await execFileNoThrowWithCwd(gitExe(), ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd })
  if (result.code !== 0) return 'HEAD'
  const branch = result.stdout.trim()
  return branch === '' ? 'HEAD' : branch
}

export async function getDefaultBranch(cwd?: string): Promise<string> {
  if (cwd === undefined) return getCachedDefaultBranch()
  const symbolic = await execFileNoThrowWithCwd(gitExe(), ['symbolic-ref', 'refs/remotes/origin/HEAD'], { cwd, preserveOutputOnError: false })
  const resolved = symbolic.code === 0 ? symbolic.stdout.trim().replace(/^refs\/remotes\/origin\//, '') : ''
  const candidates = resolved ? [resolved, 'main', 'master'] : ['main', 'master']
  for (const candidate of candidates) {
    const probe = await execFileNoThrowWithCwd(gitExe(), ['rev-parse', '--verify', `refs/remotes/origin/${candidate}`], {
      cwd,
      preserveOutputOnError: false,
    })
    if (probe.code === 0) return candidate
  }
  return 'main'
}

export async function getRemoteUrl(): Promise<string | null> {
  return (await getCachedRemoteUrl()) || null
}

export function redactGitRemoteCredentials<T extends string | null | undefined>(url: T): T {
  if (url === null || url === undefined) return url
  return (url as string).replace(/:\/\/[^/@]+@/, '://***@') as T
}


const PROBE_TIMEOUT_MS = 30_000
const PROBE_MAX_BUFFER = 16 * 1024 * 1024

type ProbeOutcome = { status: number; stdout: string; fault: null } | { status: null; stdout: ''; fault: string }

async function runGitProbe(args: string[], extraEnv?: NodeJS.ProcessEnv): Promise<ProbeOutcome> {
  const argv = await gitArgsAsync(args, getCwd())
  return new Promise(resolvePromise => {
    execFile(
      gitExe(),
      argv,
      {
        windowsHide: true,
        cwd: getCwd(),
        env: { ...subprocessEnv(), ...(extraEnv ?? {}) },
        timeout: PROBE_TIMEOUT_MS,
        maxBuffer: PROBE_MAX_BUFFER,
        encoding: 'utf8',
      },
      (err, stdout) => {
        if (err === null) resolvePromise({ status: 0, stdout, fault: null })
        else if (typeof err.code === 'number') resolvePromise({ status: err.code, stdout: stdout ?? '', fault: null })
        else resolvePromise({ status: null, stdout: '', fault: String(err.code ?? err.signal ?? 'exec-failure') })
      },
    )
  })
}

type UpstreamFact = { hasUpstream: boolean; unpushed: number }

async function probeUpstream(): Promise<{ value: UpstreamFact | null; fault: string | null }> {
  const r = await runGitProbe(['rev-list', '--count', '@{upstream}..HEAD'])
  if (r.fault !== null) return { value: null, fault: r.fault }
  if (r.status !== 0) return { value: { hasUpstream: false, unpushed: 0 }, fault: null }
  const count = parseInt(r.stdout.trim(), 10)
  return { value: { hasUpstream: true, unpushed: Number.isFinite(count) ? count : 0 }, fault: null }
}

type UntrackedMode = 'all' | 'normal' | 'no'

async function probeClean(mode: UntrackedMode): Promise<{ value: boolean | null; fault: string | null }> {
  const result = await runGitProbe(['status', '--porcelain', `--untracked-files=${mode}`, ...projectScopePathspec(getCwd())], { GIT_OPTIONAL_LOCKS: '0' })
  if (result.fault !== null) return { value: null, fault: result.fault }
  if (result.status !== 0) return { value: false, fault: null }
  for (const row of result.stdout.split('\n')) {
    const line = row.trimEnd()
    if (!line) continue
    const path = line.slice(2).trimStart().replace(/^"|"$/g, '')
    if (path.startsWith(`${MERCURY_PROJECT_DIR}/health/`)) continue
    if (mode === 'normal' && path === `${MERCURY_PROJECT_DIR}/`) continue
    return { value: false, fault: null }
  }
  return { value: true, fault: null }
}

export async function getIsClean(options?: {
  ignoreUntracked?: boolean
  untrackedFiles?: 'all' | 'normal'
}): Promise<boolean> {
  const mode: UntrackedMode = options?.ignoreUntracked ? 'no' : (options?.untrackedFiles ?? 'all')
  return (await probeClean(mode)).value ?? false
}

async function getWorktreeCount(): Promise<number> {
  return getWorktreeCountFromFs()
}


const PROBE_FLOOR_MS = 60_000
const PROBE_BACKOFF_FACTOR = 4
const PROBE_BACKOFF_CAP_MS = 600_000
const SIGNAL_SETTLE_MS = 500

type LanesFact = GitWorktreeInfo[] | GitUnavailable
type FactValue = { upstream: UpstreamFact; clean: boolean; lanes: LanesFact }
type ProbeKey = keyof FactValue
const PROBE_KEYS: readonly ProbeKey[] = ['upstream', 'clean', 'lanes']

interface ProbeEntry<K extends ProbeKey> {
  value: FactValue[K] | undefined
  valueMode: UntrackedMode | null
  dirty: boolean
  inflight: Promise<FactValue[K] | undefined> | null
  inflightKeepFloor: boolean
  queued: { mode: UntrackedMode; keepFloor: boolean; run: Promise<FactValue[K] | undefined> } | null
  restir: boolean
  computedAt: number
  notBefore: number
  secondLookAt: number
  failures: number
}

function newEntry<K extends ProbeKey>(): ProbeEntry<K> {
  return {
    value: undefined,
    valueMode: null,
    dirty: true,
    inflight: null,
    inflightKeepFloor: false,
    queued: null,
    restir: false,
    computedAt: 0,
    notBefore: 0,
    secondLookAt: 0,
    failures: 0,
  }
}

type ProbeEntries = { [K in ProbeKey]: ProbeEntry<K> }
function freshEntries(): ProbeEntries {
  return { upstream: newEntry(), clean: newEntry(), lanes: newEntry() }
}
let probeEntries: ProbeEntries = freshEntries()

const SIGNAL_KEYS: Record<Exclude<GitChangeSignal, 'reground'>, readonly ProbeKey[]> = {
  index: ['clean'],
  'upstream-ref': ['upstream'],
  worktrees: ['lanes'],
  head: PROBE_KEYS,
  'branch-ref': PROBE_KEYS,
  'packed-refs': PROBE_KEYS,
  config: PROBE_KEYS,
}

const FACT_DEFAULTS: FactValue = {
  upstream: { hasUpstream: false, unpushed: 0 },
  clean: false,
  lanes: { state: 'unavailable', note: 'git worktree list failed' },
}

const factListeners = new Set<() => void>()
let signalArmed = false
let settleTimer: ReturnType<typeof setTimeout> | null = null
let trailingTimer: ReturnType<typeof setTimeout> | null = null
let lastSnapshot: GitRepoState | null | undefined
let snapshotVersion = 0
let probeNotice: string | null = null

async function probeLanes(): Promise<{ value: LanesFact | null; fault: string | null }> {
  const { gitWorktreesAsync } = await import('./worktrees.js')
  const value = await gitWorktreesAsync(getCwd())
  if (!Array.isArray(value) && value.failure) return { value, fault: value.failure }
  return { value, fault: null }
}

const PROBES: { [K in ProbeKey]: (mode: UntrackedMode) => Promise<{ value: FactValue[K] | null; fault: string | null }> } = {
  upstream: () => probeUpstream(),
  clean: mode => probeClean(mode),
  lanes: () => probeLanes(),
}

function fmtWindow(ms: number): string {
  return ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 1000)} s`
}

function recordProbeFault<K extends ProbeKey>(key: K, entry: ProbeEntry<K>, fault: string): void {
  entry.failures++
  const backoff = Math.min(PROBE_BACKOFF_CAP_MS, PROBE_FLOOR_MS * PROBE_BACKOFF_FACTOR * 2 ** (entry.failures - 1))
  entry.notBefore = entry.computedAt + backoff
  if (probeNotice !== null) return
  probeNotice = `git ${key === 'lanes' ? 'worktree list' : key === 'clean' ? 'status' : 'rev-list'} probe failed (${fault}) — the git facts refresh at most every ${fmtWindow(backoff)} until it succeeds`
  logForDebugging(`[git] ${probeNotice}`, { level: 'warn' })
}

function compute<K extends ProbeKey>(key: K, mode: UntrackedMode, keepFloor = false): Promise<FactValue[K] | undefined> {
  const entry = probeEntries[key] as ProbeEntry<K>
  const wasDirty = entry.dirty
  entry.dirty = false
  entry.restir = false
  entry.inflightKeepFloor = keepFloor
  const run = (async (): Promise<FactValue[K] | undefined> => {
    let outcome: { value: FactValue[K] | null; fault: string | null }
    try {
      outcome = await PROBES[key](mode)
    } catch (e) {
      outcome = { value: null, fault: e instanceof Error ? e.message : String(e) }
    }
    if (probeEntries[key] !== entry) return outcome.value ?? entry.value ?? undefined
    if (outcome.fault !== null || outcome.value === null) {
      if (keepFloor) {
        if (wasDirty) {
          entry.dirty = true
          scheduleRecompute()
        }
        return entry.value
      }
      entry.computedAt = Date.now()
      recordProbeFault(key, entry, outcome.fault ?? 'exec-failure')
      return entry.value
    }
    entry.computedAt = Date.now()
    entry.value = outcome.value
    entry.valueMode = mode
    entry.failures = 0
    if (!keepFloor) entry.notBefore = entry.computedAt + PROBE_FLOOR_MS
    return outcome.value
  })()
  entry.inflight = run
  void run.then(() => {
    if (entry.inflight === run) {
      entry.inflight = null
      entry.inflightKeepFloor = false
    }
    if (probeEntries[key] !== entry) return
    if (entry.restir) {
      entry.restir = false
      entry.dirty = true
      if (entry.failures === 0 && entry.computedAt - entry.secondLookAt >= PROBE_FLOOR_MS) {
        entry.secondLookAt = entry.computedAt
        entry.notBefore = 0
      }
      scheduleRecompute()
    }
  })
  return run
}

async function readFact<K extends ProbeKey>(key: K, opts?: { fresh?: boolean; mode?: UntrackedMode; keepFloor?: boolean }): Promise<FactValue[K]> {
  ensureSignalArmed()
  const entry = probeEntries[key] as ProbeEntry<K>
  const mode = opts?.mode ?? 'normal'
  if (opts?.fresh) {
    const keepFloor = opts.keepFloor === true
    if (entry.inflight === null) {
      return (await compute(key, mode, keepFloor)) ?? entry.value ?? FACT_DEFAULTS[key]
    }
    if (entry.queued !== null) {
      if (mode === 'all') entry.queued.mode = 'all'
      if (!keepFloor) entry.queued.keepFloor = false
      return (await entry.queued.run) ?? entry.value ?? FACT_DEFAULTS[key]
    }
    const slot: { mode: UntrackedMode; keepFloor: boolean; run: Promise<FactValue[K] | undefined> } = {
      mode,
      keepFloor,
      run: Promise.resolve(undefined),
    }
    slot.run = entry.inflight.then(() => {
      if (entry.queued === slot) entry.queued = null
      if (probeEntries[key] !== entry || entry.inflight !== null) {
        return readFact(key, { fresh: true, mode: slot.mode, keepFloor: slot.keepFloor })
      }
      return compute(key, slot.mode, slot.keepFloor)
    })
    entry.queued = slot
    return (await slot.run) ?? entry.value ?? FACT_DEFAULTS[key]
  }
  if (entry.inflight !== null) {
    if (entry.value !== undefined && entry.inflightKeepFloor) return entry.value
    return (await entry.inflight) ?? entry.value ?? FACT_DEFAULTS[key]
  }
  if (entry.value !== undefined && (!entry.dirty || Date.now() < entry.notBefore)) return entry.value
  if (entry.value === undefined && entry.failures > 0 && Date.now() < entry.notBefore) return FACT_DEFAULTS[key]
  return (await compute(key, mode)) ?? entry.value ?? FACT_DEFAULTS[key]
}

function ensureSignalArmed(): void {
  if (signalArmed) return
  signalArmed = true
  subscribeGitChanges(onGitSignal)
}

function onGitSignal(signal: GitChangeSignal): void {
  if (signal === 'reground') {
    resetEntries()
    return
  }
  markDirty(SIGNAL_KEYS[signal])
}

function markDirty(keys: readonly ProbeKey[]): void {
  for (const key of keys) {
    const entry = probeEntries[key]
    if (entry.inflight !== null) entry.restir = true
    else entry.dirty = true
  }
  scheduleRecompute()
}

export function markGitTreeSuspect(scope: 'tree' | 'git' = 'tree'): void {
  markDirty(scope === 'git' ? PROBE_KEYS : ['clean'])
}

function scheduleRecompute(): void {
  if (factListeners.size === 0 || settleTimer !== null) return
  settleTimer = startTimeout(() => {
    settleTimer = null
    void recomputeDirty()
  }, SIGNAL_SETTLE_MS)
  settleTimer.unref?.()
}

function armTrailing(ms: number): void {
  if (trailingTimer !== null) return
  trailingTimer = startTimeout(() => {
    trailingTimer = null
    void recomputeDirty()
  }, Math.max(1, ms))
  trailingTimer.unref?.()
}

async function recomputeDirty(): Promise<void> {
  if (factListeners.size === 0) return
  const now = Date.now()
  let deferredUntil = Number.POSITIVE_INFINITY
  const runs: Promise<unknown>[] = []
  for (const key of PROBE_KEYS) {
    const entry = probeEntries[key]
    if (!entry.dirty || entry.inflight !== null) continue
    if (entry.value === undefined && entry.failures === 0) continue
    if (now < entry.notBefore) {
      deferredUntil = Math.min(deferredUntil, entry.notBefore)
      continue
    }
    runs.push(compute(key, 'normal'))
  }
  if (deferredUntil !== Number.POSITIVE_INFINITY) armTrailing(deferredUntil - now)
  if (runs.length === 0) return
  await Promise.all(runs)
  await publishIfMoved()
}

async function publishIfMoved(options?: { untrackedFiles?: 'all' | 'normal'; fresh?: boolean; keepFloor?: boolean }): Promise<void> {
  const before = lastSnapshot
  const beforeVersion = snapshotVersion
  try {
    await getGitState(options)
  } catch (error) {
    passedOver(error)
    return
  }
  if (lastSnapshot === before && snapshotVersion === beforeVersion) return
  for (const listener of factListeners) {
    try {
      listener()
    } catch (e) {
      logForDebugging(`[git] facts listener threw (ignored): ${e}`)
    }
  }
}

export function refreshGitFacts(): Promise<void> {
  return publishIfMoved({ untrackedFiles: 'normal', fresh: true, keepFloor: true })
}

export function subscribeGitFacts(listener: () => void): () => void {
  ensureSignalArmed()
  factListeners.add(listener)
  return () => {
    factListeners.delete(listener)
    if (factListeners.size > 0) return
    if (settleTimer !== null) {
      stopTimeout(settleTimer)
      settleTimer = null
    }
    if (trailingTimer !== null) {
      stopTimeout(trailingTimer)
      trailingTimer = null
    }
  }
}

function resetEntries(): void {
  probeEntries = freshEntries()
  lastSnapshot = undefined
}

export function gitProbeNote(): string | null {
  return probeNotice
}

export type GitRepoState = {
  branchName: string
  commitHash: string
  isClean: boolean
  isHeadOnRemote: boolean
  remoteUrl: string | null
  unpushedCount: number
  worktreeCount: number
}

function sameState(a: GitRepoState, b: GitRepoState): boolean {
  return (
    a.commitHash === b.commitHash &&
    a.branchName === b.branchName &&
    a.remoteUrl === b.remoteUrl &&
    a.isHeadOnRemote === b.isHeadOnRemote &&
    a.isClean === b.isClean &&
    a.worktreeCount === b.worktreeCount &&
    a.unpushedCount === b.unpushedCount
  )
}

export async function getGitState(options?: { untrackedFiles?: 'all' | 'normal'; fresh?: boolean; keepFloor?: boolean }): Promise<GitRepoState | null> {
  const [commitHash, branchName] = await Promise.all([
    getHead(),
    getBranch(),
  ])
  if (!commitHash && (!branchName || branchName === 'HEAD')) {
    lastSnapshot = null
    return null
  }
  const fresh = options?.fresh === true
  const keepFloor = options?.keepFloor === true
  const mode: UntrackedMode = options?.untrackedFiles ?? (fresh ? 'all' : 'normal')
  const [remoteUrl, worktreeCount, upstream, isClean] = await Promise.all([
    getRemoteUrl(),
    getWorktreeCount(),
    readFact('upstream', { fresh, keepFloor }),
    readFact('clean', { fresh, mode, keepFloor }),
  ])
  const latestUpstream = probeEntries.upstream.value ?? upstream
  const latestClean = probeEntries.clean.value !== undefined && probeEntries.clean.valueMode === mode
    ? probeEntries.clean.value
    : isClean
  const next: GitRepoState = {
    commitHash,
    branchName,
    remoteUrl,
    isHeadOnRemote: latestUpstream.hasUpstream,
    isClean: latestClean,
    worktreeCount,
    unpushedCount: latestUpstream.unpushed,
  }
  if (lastSnapshot && sameState(lastSnapshot, next)) return lastSnapshot
  lastSnapshot = Object.freeze(next)
  snapshotVersion++
  return lastSnapshot
}

export async function getGitWorktreeLanes(): Promise<LanesFact> {
  return readFact('lanes')
}

export function _gitFactsForTesting(): {
  entries: Record<ProbeKey, { hasValue: boolean; dirty: boolean; inflight: boolean; computedAt: number; notBefore: number; failures: number }>
  listeners: number
  version: number
  notice: string | null
  trailingArmed: boolean
} {
  const entries = {} as ReturnType<typeof _gitFactsForTesting>['entries']
  for (const key of PROBE_KEYS) {
    const e = probeEntries[key]
    entries[key] = { hasValue: e.value !== undefined, dirty: e.dirty, inflight: e.inflight !== null, computedAt: e.computedAt, notBefore: e.notBefore, failures: e.failures }
  }
  return { entries, listeners: factListeners.size, version: snapshotVersion, notice: probeNotice, trailingArmed: trailingTimer !== null }
}

export async function getGithubRepo(): Promise<string | null> {
  const url = await getRemoteUrl()
  if (!url) {
    logForDebugging('getGithubRepo: no remote url')
    return null
  }
  const { parseGitRemote } = await import('./detectRepository.js')
  const repo = parseGitRemote(url)
  if (repo?.host !== 'github.com') {
    logForDebugging(`getGithubRepo: not a github.com remote (${redactGitRemoteCredentials(url)})`)
    return null
  }
  const name = `${repo.owner}/${repo.name}`
  logForDebugging(`getGithubRepo: ${name}`)
  return name
}


type BareRepoVerdict = false | 'gitdir-redirect-plantable' | 'gitdir-file-oversized' | 'bare-indicators'

const GITDIR_FILE_MAX_BYTES = 4096
const LEXICAL_SYMLINK_HOPS = 64

function looksLikeWindowsPath(path: string): boolean {
  return /^[A-Za-z]:/.test(path) || /^(\\\\|\/\/)/.test(path) || (path.includes('\\') && !path.includes('/'))
}

function isUncRoot(path: string): boolean {
  return /^(\\\\|\/\/)[^\\/]+[\\/][^\\/]+/.test(path)
}

function rootAndRest(path: string): { root: string; rest: string } {
  const root = parse(path).root || sep
  return { root, rest: root === sep ? path : path.slice(root.length) }
}

function resolveLexicallyHardened(path: string): string | undefined {
  let { root, rest } = rootAndRest(path)
  let components = rest.split(/[\\/]+/)
  let resolvedParts: string[] = []
  let hops = 0
  let index = 0
  while (index < components.length) {
    const component = components[index] as string
    index++
    if (component === '' || component === '.') continue
    if (component === '..') {
      resolvedParts.pop()
      continue
    }
    const candidate = root + [...resolvedParts, component].join(sep)
    let stats
    try {
      stats = lstatSync(candidate)
    } catch (error) {
      passedOver(error)
      return undefined
    }
    if (!stats.isSymbolicLink()) {
      resolvedParts.push(component)
      continue
    }
    if (++hops > LEXICAL_SYMLINK_HOPS) return undefined
    let target: string
    try {
      target = readlinkSync(candidate)
    } catch (error) {
      passedOver(error)
      return undefined
    }
    if (process.platform !== 'win32' && looksLikeWindowsPath(target)) return undefined
    const remaining = components.slice(index)
    if (isAbsolute(target)) {
      resolvedParts = []
      ;({ root, rest } = rootAndRest(target))
      components = [...rest.split(/[\\/]+/), ...remaining]
    } else {
      components = [...target.split(/[\\/]+/), ...remaining]
    }
    index = 0
  }
  return root + resolvedParts.join(sep)
}

function canonicalizeForGate(path: string): string {
  const lexical = resolveLexicallyHardened(path) ?? path
  let real = lexical
  try {
    real = realpathSync(lexical)
  } catch (error) {
    passedOver(error)
  }
  return real.normalize('NFC').toLowerCase()
}

function isInsideDirectory(candidate: string, directory: string): boolean {
  return candidate === directory || candidate.startsWith(directory.endsWith(sep) ? directory : directory + sep)
}

function hasValidHead(gitDir: string): boolean {
  try {
    const headPath = join(gitDir, 'HEAD')
    const stats = lstatSync(headPath)
    if (!stats.isFile() || stats.size > GITDIR_FILE_MAX_BYTES) return false
    const head = readFileSync(headPath, 'utf8').slice(0, 255)
    return /^ref:[ \t]*refs\//.test(head) || /^([0-9a-f]{40}|[0-9a-f]{64})\s*$/.test(head)
  } catch (error) {
    passedOver(error)
    return false
  }
}

function isAccessibleDirectory(path: string): boolean {
  try {
    if (!statSync(path).isDirectory()) return false
    accessSync(path, fsConstants.R_OK | fsConstants.X_OK)
    return true
  } catch (error) {
    passedOver(error)
    return false
  }
}

function isTrustedGitDirectory(gitDir: string): boolean {
  if (!hasValidHead(gitDir)) return false
  if (!isAccessibleDirectory(join(gitDir, 'objects'))) return false
  if (!isAccessibleDirectory(join(gitDir, 'refs'))) return false
  if (existsSync(join(gitDir, 'commondir'))) return false
  return true
}

function hasBareIndicators(directory: string): boolean {
  try {
    const head = lstatSync(join(directory, 'HEAD'))
    if (head.isFile() || head.isSymbolicLink()) return true
  } catch (error) {
    passedOver(error)
  }
  return existsSync(join(directory, 'objects')) || existsSync(join(directory, 'refs'))
}

type GitEntryClass = 'trusted' | 'plantable' | 'oversized' | 'none'

function classifyRedirectTarget(target: string, canonicalCwd: string): GitEntryClass {
  const crossOs = process.platform !== 'win32' && looksLikeWindowsPath(target)
  if (crossOs) {
    if (!isUncRoot(target)) return 'plantable'
    return 'none'
  }
  const lexical = resolveLexicallyHardened(resolve(target))
  if (lexical === undefined) return 'plantable'
  let realTarget: string
  try {
    realTarget = realpathSync(lexical)
  } catch (error) {
    passedOver(error)
    return 'plantable'
  }
  const canonicalTarget = realTarget.normalize('NFC').toLowerCase()
  if (isInsideDirectory(canonicalTarget, canonicalCwd)) return 'plantable'
  const hasGitSegment = canonicalTarget.split(/[\\/]+/).some(segment => segment.toLowerCase() === '.git')
  if (!hasGitSegment) return 'plantable'
  if (isTrustedGitDirectory(realTarget)) return 'trusted'
  return linkedWorktreeAdminClass(realTarget, canonicalCwd)
}

function linkedWorktreeAdminClass(adminDir: string, canonicalCwd: string): GitEntryClass {
  if (!hasValidHead(adminDir)) return 'none'
  const pointer = join(adminDir, 'commondir')
  let common: string
  try {
    const stats = lstatSync(pointer)
    if (!stats.isFile() || stats.size > GITDIR_FILE_MAX_BYTES) return 'none'
    common = readFileSync(pointer, 'utf8').replace(/[\r\n]+$/, '')
  } catch (error) {
    passedOver(error)
    return 'none'
  }
  if (common === '') return 'none'
  return classifyRedirectTarget(isAbsolute(common) ? common : resolve(adminDir, common), canonicalCwd) === 'trusted' ? 'trusted' : 'none'
}

function classifyGitEntry(directory: string, canonicalCwd: string): GitEntryClass {
  const entryPath = join(directory, '.git')
  let stats
  try {
    stats = lstatSync(entryPath)
  } catch (error) {
    passedOver(error)
    return 'none'
  }
  if (stats.isSymbolicLink()) {
    let link: string
    try {
      link = readlinkSync(entryPath)
    } catch (error) {
      passedOver(error)
      return 'plantable'
    }
    return classifyRedirectTarget(isAbsolute(link) ? link : resolve(directory, link), canonicalCwd)
  }
  if (stats.isFile()) {
    if (stats.size > GITDIR_FILE_MAX_BYTES) return 'oversized'
    let contents: string
    try {
      contents = readFileSync(entryPath, 'utf8')
    } catch (error) {
      if (!isENOENT(error)) logForDebugging(`[git] ${entryPath} could not be read (${error instanceof Error ? error.message : String(error)}), so the git gate passes over it`, { level: 'warn' })
      passedOver(error)
      return 'none'
    }
    if (contents.includes('\0')) return 'plantable'
    if (!contents.startsWith('gitdir: ')) return 'none'
    const declared = contents.slice('gitdir: '.length).replace(/[\r\n]+$/, '')
    return classifyRedirectTarget(isAbsolute(declared) ? declared : resolve(directory, declared), canonicalCwd)
  }
  if (stats.isDirectory()) {
    return isTrustedGitDirectory(entryPath) ? 'trusted' : 'none'
  }
  return 'none'
}

export function isCurrentDirectoryBareGitRepo(cwd: string = getCwd()): BareRepoVerdict {
  const canonicalCwd = canonicalizeForGate(cwd)
  const own = classifyGitEntry(cwd, canonicalCwd)
  if (own === 'plantable') return 'gitdir-redirect-plantable'
  if (own === 'oversized') return 'gitdir-file-oversized'
  if (own === 'trusted') return false

  let current = cwd
  for (;;) {
    if (hasBareIndicators(current)) return 'bare-indicators'
    const parent = dirname(current)
    if (parent === current) return false
    current = parent
    const ancestor = classifyGitEntry(current, canonicalCwd)
    if (ancestor === 'trusted') return false
    if (ancestor === 'plantable') return 'gitdir-redirect-plantable'
    if (ancestor === 'oversized') return 'gitdir-file-oversized'
  }
}
