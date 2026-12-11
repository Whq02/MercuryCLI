import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { subprocessEnv } from '../processes/subprocessEnv.js'
import { pidAlive } from '../processes/pidAlive.js'
import { flagEnv } from '../substrate/flagRegistry.js'
import { heldFileRetryDelayMs, isHeldFileErrnoCode } from '../host-os/files.js'
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { getMercuryHome } from '../environment/envUtils.js'
import { errorMessage } from '../errors/errors.js'
import { logError } from '../logs/errorLog.js'
import { foldPathCase, hostOrWin32PathModule, samePathCase, stripExtendedLengthPrefixForPlatform } from '../host-os/paths.js'
import { stripExtendedLengthPrefix } from '../files/windowsPaths.js'
import { TEARDOWN_SUITE } from '../../screen/renderer/root/teardown.js'
import {
  BUNDLE_MEMBER_NAMES,
  describePayload,
  parsePrivateVersion,
  resolveBundleMember,
  type PayloadDescriptor,
} from './channelCore.js'
import { checkVendoredRuntime, payloadVendoredRuntime, readRuntimeRecord } from './vendoredRuntime.js'
import { checkVendoredPython, payloadVendoredPython, readPythonRecord } from './vendoredPython.js'
import { hasInstalledBytecode, prewarmInstalledBundle, removeInstalledBytecode } from './installedCompileCache.js'
import { payloadDigestOf } from './payloadDigest.js'
import { blobStoreDir, dropStore, keepOnlyBlobs, stageThroughBlobStore } from './blobStore.js'
import { keepOnlyUnpackedVendors } from '../archive/unpackedVendor.js'
import { nixInstallRoot } from './nixInstallRoot.js'
import { provenanceNoticeVersion, realpathSafe } from './provenanceNotice.js'
import { passedOver } from '../errors/passedOver.js'
import { hostEnv } from '../environment/hostEnv.js'
import { sleepSync } from '../async/timers.js'

export interface LayoutRoots {
  versionsDir: string
  binDir: string
  shimPath: string
  shimSetPaths?: string[]
  isWindows: boolean
}

export const WIN32_POWERSHELL_ENTRY = 'mercury.ps1'
export const WIN32_NATIVE_COMMAND = 'mercury.exe'
export const NATIVE_REFUSED_PREFIX = 'mercury-exe-refused-'
const NATIVE_COMMAND_RECORD = 'native-command.json'
const NATIVE_TRIAL_TIMEOUT_MS = 15_000
const WIN32_LAYOUT_FOLDER = 'Mercury'

export type WindowsScriptPolicy = {
  shell: string
  effective: string
  scopes: Array<{ scope: string; policy: string }>
}

export function readWindowsScriptPolicies(): WindowsScriptPolicy[] {
  if (process.platform !== 'win32') return []
  const readings: WindowsScriptPolicy[] = []
  for (const [command, shell] of [['pwsh.exe', 'PowerShell 7'], ['powershell.exe', 'Windows PowerShell']] as const) {
    try {
      const text = execFileSync(command, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', "[pscustomobject]@{effective=[string](Get-ExecutionPolicy);scopes=@(Get-ExecutionPolicy -List | ForEach-Object { [pscustomobject]@{scope=[string]$_.Scope;policy=[string]$_.ExecutionPolicy} })} | ConvertTo-Json -Compress -Depth 3"], { encoding: 'utf8', windowsHide: true, timeout: 5_000, stdio: ['ignore', 'pipe', 'ignore'], env: subprocessEnv() })
      const value = JSON.parse(text.trim().replace(/^\uFEFF/, '')) as { effective?: unknown; scopes?: unknown }
      if (typeof value.effective !== 'string' || !Array.isArray(value.scopes)) continue
      const scopes = value.scopes.filter((row): row is { scope: string; policy: string } => typeof row === 'object' && row !== null && typeof row.scope === 'string' && typeof row.policy === 'string')
      readings.push({ shell, effective: value.effective, scopes })
    } catch (error) { passedOver(error) }
  }
  return readings
}

export function windowsScriptPolicyNotice(readings: readonly WindowsScriptPolicy[]): string[] {
  const blocked = readings.filter(row => row.effective === 'Restricted' || row.effective === 'AllSigned')
  if (blocked.length === 0) return []
  const overriding = [...new Set(blocked.flatMap(row => row.scopes.filter(scope => ['MachinePolicy', 'UserPolicy', 'Process'].includes(scope.scope) && scope.policy !== 'Undefined').map(scope => scope.scope)))]
  return [
    `PowerShell blocks mercury.ps1: ${blocked.map(row => `${row.shell} (${row.effective})`).join('; ')}.`,
    'To allow local scripts: Set-ExecutionPolicy -Scope CurrentUser RemoteSigned',
    overriding.length > 0 ? `${overriding.join('/')} takes precedence over that change; mercury.cmd keeps working.` : 'mercury.cmd keeps working meanwhile.',
  ]
}

type ShimWriteOptions = {
  force?: boolean
  readScriptPolicies?: () => WindowsScriptPolicy[]
  onNotice?: (lines: string[]) => void
}

export function resolveLayoutRoots(platform: string = process.platform): LayoutRoots {
  const isWindows = platform === 'win32'
  const strip = (p: string): string => (isWindows ? stripExtendedLengthPrefix(p) : p)
  const versionsDir = strip(flagEnv('MERCURY_VERSIONS_DIR') || join(getMercuryHome(), 'versions'))
  const binDir = strip(
    isWindows
      ? join(hostEnv().LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), WIN32_LAYOUT_FOLDER, 'bin')
      : join(homedir(), '.local', 'bin'),
  )
  const shimPath = join(binDir, isWindows ? 'mercury.cmd' : 'mercury')
  const shimSetPaths = isWindows ? [shimPath, join(binDir, 'mercury'), join(binDir, WIN32_POWERSHELL_ENTRY), join(binDir, WIN32_NATIVE_COMMAND)] : [shimPath]
  return { versionsDir, binDir, shimPath, shimSetPaths, isWindows }
}

export function pathEntryEquals(entry: string, target: string, isWindows: boolean): boolean {
  if (!entry.trim()) return false
  const strip = (s: string): string => {
    const out = s.replace(isWindows ? /[\\/]+$/ : /\/+$/, '')
    return out === '' ? s : out
  }
  const norm = (s: string): string => {
    let v = strip((isWindows ? s.replace(/"/g, '') : s).trim())
    try {
      v = realpathSync.native(v)
    } catch (error) {
      passedOver(error)
    }
    return isWindows ? v.toLowerCase() : v
  }
  return norm(entry) === norm(target)
}


const faultCounts = new Map<string, number>()

function injectFault(point: string): boolean {
  const spec = flagEnv('MERCURY_UPDATE_FAULT')
  if (!spec) return false
  for (const entry of spec.split(',')) {
    const [name, countRaw] = entry.split(':')
    if (name !== point) continue
    const budget = countRaw ? Number(countRaw) : Number.POSITIVE_INFINITY
    const key = `${spec}::${point}`
    const used = faultCounts.get(key) ?? 0
    if (used >= budget) return false
    faultCounts.set(key, used + 1)
    return true
  }
  return false
}

function renameWithRetry(from: string, to: string, faultPoint: string, isWindows: boolean): void {
  for (let attempt = 0; ; attempt++) {
    try {
      if (injectFault(faultPoint)) {
        const err = new Error(`injected ${faultPoint} failure`) as NodeJS.ErrnoException
        err.code = 'EPERM'
        throw err
      }
      renameSync(from, to)
      return
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      const delay = heldFileRetryDelayMs(code, attempt + 1, isWindows ? 'win32' : 'linux')
      if (delay === null) throw e
      sleepSync(delay)
    }
  }
}

function removeWithRetry(path: string, faultPoint: string, isWindows: boolean): void {
  for (let attempt = 0; ; attempt++) {
    try {
      if (injectFault(faultPoint)) {
        const err = new Error(`injected ${faultPoint} failure`) as NodeJS.ErrnoException
        err.code = 'EPERM'
        throw err
      }
      rmSync(path, { recursive: true, force: true })
      return
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      const delay = heldFileRetryDelayMs(code, attempt + 1, isWindows ? 'win32' : 'linux')
      if (delay === null) throw e
      sleepSync(delay)
    }
  }
}


export type PointerState =
  | { state: 'ok'; value: string }
  | { state: 'absent' }
  | { state: 'empty' }
  | { state: 'unreadable'; note: string }

function pointerValueOf(raw: string): string {
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
  for (const line of text.split('\n')) {
    const value = line.replace(/^[ \t\r\f\v]+|[ \t\r\f\v]+$/g, '')
    if (value !== '') return value
  }
  return ''
}

function readPointerState(path: string): PointerState {
  let raw: string
  try {
    if (injectFault('pointer-read')) {
      const err = new Error('injected pointer-read failure') as NodeJS.ErrnoException
      err.code = 'EACCES'
      throw err
    }
    raw = readFileSync(path, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'absent' }
    return { state: 'unreadable', note: e instanceof Error ? e.message.slice(0, 200) : String(e) }
  }
  const value = pointerValueOf(raw)
  if (!value) return { state: 'empty' }
  return { state: 'ok', value }
}

function readPointerFile(path: string): string | null {
  const state = readPointerState(path)
  return state.state === 'ok' ? state.value : null
}

export const readCurrentVersionState = (roots: LayoutRoots): PointerState =>
  readPointerState(join(roots.versionsDir, 'current.txt'))
export const readCurrentVersion = (roots: LayoutRoots): string | null =>
  readPointerFile(join(roots.versionsDir, 'current.txt'))
export const readPreviousVersion = (roots: LayoutRoots): string | null =>
  readPointerFile(join(roots.versionsDir, 'previous.txt'))

const POINTER_SWAP_RETRY_DELAYS_MS: readonly number[] = [500, 1000, 2000, 4000]

const POINTER_HELD_REMEDY = 'close the program that holds the version file open (often the PowerShell window this ran from), or run `mercury update` once from Command Prompt'

export class PointerHeldError extends Error {
  readonly remedy = POINTER_HELD_REMEDY
  constructor(path: string, readonly code: string | undefined) {
    super(`the version file ${path} is held open by another program (often the PowerShell window this ran from) — close it, or run \`mercury update\` once from Command Prompt`)
    this.name = 'PointerHeldError'
  }
}

function pointerStep(faultPoint: string, act: () => void): void {
  if (injectFault(faultPoint)) {
    const err = new Error(`injected ${faultPoint} failure`) as NodeJS.ErrnoException
    err.code = 'EPERM'
    throw err
  }
  act()
}

function writePointerFile(path: string, value: string, isWindows: boolean): void {
  const pointerName = path.endsWith('current.txt') ? 'current' : 'previous'
  if (injectFault(`pointer-write-${pointerName}`)) {
    throw new Error(`injected pointer-write-${pointerName} failure`)
  }
  const tmp = `${path}.tmp.${process.pid}`
  const line = value + '\n'
  try {
    writeFileSync(tmp, line)
    for (let round = 0; ; round++) {
      try {
        pointerStep(`pointer-rename-${pointerName}`, () => renameSync(tmp, path))
        return
      } catch (renameErr) {
        if (!isWindows || !isHeldFileErrnoCode((renameErr as NodeJS.ErrnoException).code)) throw renameErr
      }
      try {
        pointerStep(`pointer-overwrite-${pointerName}`, () => writeFileSync(path, line))
        return
      } catch (overwriteErr) {
        const code = (overwriteErr as NodeJS.ErrnoException).code
        if (!isHeldFileErrnoCode(code)) throw overwriteErr
        if (round >= POINTER_SWAP_RETRY_DELAYS_MS.length) throw new PointerHeldError(path, code)
        sleepSync(POINTER_SWAP_RETRY_DELAYS_MS[round]!)
      }
    }
  } finally {
    try {
      rmSync(tmp, { force: true })
    } catch (error) { passedOver(error) }
  }
}

type PointerSwitch = { previous: string | null; priorPrevious: string | null }

export function switchCurrent(roots: LayoutRoots, version: string): PointerSwitch {
  mkdirSync(roots.versionsDir, { recursive: true })
  const previous = readCurrentVersion(roots)
  const priorPrevious = readPreviousVersion(roots)
  const movesPrevious = previous !== null && previous !== version
  if (movesPrevious) writePointerFile(join(roots.versionsDir, 'previous.txt'), previous, roots.isWindows)
  try {
    writePointerFile(join(roots.versionsDir, 'current.txt'), version, roots.isWindows)
  } catch (error) {
    if (movesPrevious) {
      try {
        writePreviousPointer(roots, priorPrevious)
      } catch (undoError) {
        passedOver(undoError)
      }
    }
    throw error
  }
  return { previous, priorPrevious }
}

function writePreviousPointer(roots: LayoutRoots, version: string | null): void {
  if (version === null) rmSync(join(roots.versionsDir, 'previous.txt'), { force: true })
  else writePointerFile(join(roots.versionsDir, 'previous.txt'), version, roots.isWindows)
}

export function restoreCurrent(roots: LayoutRoots, switched: PointerSwitch): void {
  if (switched.previous === null) return
  writePointerFile(join(roots.versionsDir, 'current.txt'), switched.previous, roots.isWindows)
  writePreviousPointer(roots, switched.priorPrevious)
}


export type LockResult = { state: 'acquired' } | { state: 'held'; byPid: number | null }

const UNNAMED_LOCK_GRACE_MS = 10_000

function lockHolder(lockDir: string): number | null {
  const pid = Number(readPointerFile(join(lockDir, 'pid')))
  return Number.isInteger(pid) && pid > 0 ? pid : null
}

function lockIsFresh(lockDir: string): boolean {
  try {
    return Date.now() - statSync(lockDir).mtimeMs < UNNAMED_LOCK_GRACE_MS
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

function reapStaleLock(lockDir: string, aside: string, holder: number | null): void {
  rmSync(aside, { recursive: true, force: true })
  try {
    renameSync(lockDir, aside)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  if (lockHolder(aside) !== holder) {
    try {
      renameSync(aside, lockDir)
      return
    } catch (error) {
      passedOver(error)
    }
  }
  rmSync(aside, { recursive: true, force: true })
}

export function acquireUpdateLock(roots: LayoutRoots): LockResult {
  const lockDir = join(roots.versionsDir, '.update.lock')
  mkdirSync(roots.versionsDir, { recursive: true })
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      mkdirSync(lockDir)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const holder = lockHolder(lockDir)
      if (holder !== null ? pidAlive(holder) : lockIsFresh(lockDir)) return { state: 'held', byPid: holder }
      reapStaleLock(lockDir, join(roots.versionsDir, `.staging-update.lock-${process.pid}`), holder)
      continue
    }
    try {
      writeFileSync(join(lockDir, 'pid'), String(process.pid))
    } catch (error) {
      rmSync(lockDir, { recursive: true, force: true })
      throw error
    }
    return { state: 'acquired' }
  }
  return { state: 'held', byPid: null }
}

function activeInstallSmoke(entry: string, version: string, roots: LayoutRoots = resolveLayoutRoots()): { payload: string; holder: number } | null {
  const payload = join(roots.versionsDir, version)
  if (!samePathCase(join(payload, 'mercury.mjs'), stripExtendedLengthPrefix(entry))) return null
  const lock = join(roots.versionsDir, '.update.lock')
  if (!lstatSync(lock, { throwIfNoEntry: false })?.isDirectory()) return null
  const pidFile = lstatSync(join(lock, 'pid'), { throwIfNoEntry: false })
  if (!pidFile?.isFile() || pidFile.size > 32) return null
  const holder = lockHolder(lock)
  return holder !== null && readCurrentVersion(roots) === version ? { payload, holder } : null
}

export function settleActivationSmoke(entry: string, version: string, roots: LayoutRoots = resolveLayoutRoots()): void {
  const active = activeInstallSmoke(entry, version, roots)
  if (!active || active.holder !== process.ppid) return
  try {
    writeGitBashCommand(roots)
  } catch (error) {
    passedOver(error)
  }
  if (hostEnv().NODE_DISABLE_COMPILE_CACHE !== undefined || hasInstalledBytecode(active.payload)) return
  execFileSync(process.execPath, [entry, '--prewarm-install-cache'], {
    stdio: 'ignore', windowsHide: true, timeout: 15_000, killSignal: 'SIGKILL', env: subprocessEnv(),
  })
}

export async function warmActiveInstall(entry: string, version: string): Promise<void> {
  const active = activeInstallSmoke(entry, version)
  if (active && !hasInstalledBytecode(active.payload)) await prewarmInstalledBundle(active.payload, basename(entry), { node: process.execPath, timeout: 10_000 })
}

export function releaseUpdateLock(roots: LayoutRoots): void {
  const lockDir = join(roots.versionsDir, '.update.lock')
  if (lockHolder(lockDir) === process.pid) rmSync(lockDir, { recursive: true, force: true })
}


export interface SweepReport {
  removed: string[]
  restored: string[]
}

export function sweepUpdaterResidue(roots: LayoutRoots): SweepReport {
  const report: SweepReport = { removed: [], restored: [] }
  let entries: string[]
  try {
    entries = readdirSync(roots.versionsDir)
  } catch {
    return report
  }
  for (const entry of entries) {
    const m = /^\.(?:download-(\d+)|staging-.+-(\d+)|replaced-(.+)-(\d+))$/.exec(entry)
    const tmp = /^(?:(?:current|previous)\.txt|native-command\.json)\.tmp\.(\d+)$/.exec(entry)
    if (!m && !tmp) continue
    const pid = Number(m ? (m[1] ?? m[2] ?? m[4]) : tmp![1])
    if (!Number.isFinite(pid) || pid <= 0 || pid === process.pid || pidAlive(pid)) continue
    const full = join(roots.versionsDir, entry)
    if (m?.[3] !== undefined) {
      const versionDir = join(roots.versionsDir, m[3])
      if (!existsSync(versionDir)) {
        try {
          renameSync(full, versionDir)
          report.restored.push(entry)
          continue
        } catch (error) {
          passedOver(error)
          continue
        }
      }
    }
    try {
      removeWithRetry(full, 'sweep-rm', roots.isWindows)
    } catch (sweepErr) {
      if (!roots.isWindows) throw sweepErr
      continue
    }
    report.removed.push(entry)
  }
  return report
}


export type PayloadCheck =
  | { state: 'ok'; version: string; launcher: string; bundle: string; descriptor: PayloadDescriptor }
  | { state: 'invalid'; note: string }

const dirMembers = (dir: string): string[] => {
  try {
    return readdirSync(dir)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return []
    throw error
  }
}

export function validatePayloadDir(dir: string): PayloadCheck {
  let members: string[]
  try {
    members = dirMembers(dir)
  } catch (e) {
    return { state: 'invalid', note: errorMessage(e) }
  }
  if (!existsSync(join(dir, 'manifest.json'))) return { state: 'invalid', note: `no manifest.json in ${dir}` }
  let manifest: unknown
  try {
    manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
  } catch (e) {
    return { state: 'invalid', note: `manifest.json unreadable: ${e instanceof Error ? e.message : String(e)}` }
  }
  const described = describePayload(manifest, members)
  if (described.state !== 'ok') return { state: 'invalid', note: described.note }
  const descriptor = described.descriptor
  if (!existsSync(join(dir, descriptor.primary))) {
    return { state: 'invalid', note: `declared primary ${descriptor.primary} is absent from ${dir}` }
  }
  if (!existsSync(join(dir, 'vendor', 'ripgrep'))) return { state: 'invalid', note: 'vendor/ripgrep missing from the payload' }
  const runtime = readRuntimeRecord(manifest)
  if (runtime?.vendored) {
    const carried = checkVendoredRuntime(dir, runtime)
    if (carried.state !== 'ok') return { state: 'invalid', note: `vendored runtime missing from the payload: ${carried.note}` }
  }
  const python = readPythonRecord(manifest)
  if (python?.vendored) {
    const carried = checkVendoredPython(dir, python)
    if (carried.state !== 'ok') return { state: 'invalid', note: `vendored python missing from the payload: ${carried.note}` }
  }
  const posixLauncher = join(dir, 'mercury')
  const winLauncher = join(dir, 'mercury.cmd')
  const launcher = existsSync(posixLauncher) ? posixLauncher : existsSync(winLauncher) ? winLauncher : null
  if (!launcher)
    return {
      state: 'invalid',
      note: 'no release launcher beside the bundle — this is a build tree, not an extracted release archive',
    }
  return { state: 'ok', version: descriptor.version, launcher, bundle: descriptor.primary, descriptor }
}

export type InstallOutcome =
  | { state: 'installed'; versionDir: string; changed: true }
  | { state: 'already-installed'; versionDir: string; changed: false }
  | { state: 'failed'; note: string; retryable?: boolean }

export function installPayload(roots: LayoutRoots, payloadDir: string, version: string, onStage?: () => void): InstallOutcome {
  const versionDir = join(roots.versionsDir, version)
  mkdirSync(roots.versionsDir, { recursive: true })

  if (existsSync(versionDir)) {
    try {
      if (payloadDigestOf(versionDir) === payloadDigestOf(payloadDir)) {
        return { state: 'already-installed', versionDir, changed: false }
      }
    } catch (error) {
      passedOver(error)
    }
  }

  const staging = join(roots.versionsDir, `.staging-${version}-${process.pid}`)
  rmSync(staging, { recursive: true, force: true })
  let displaced: string | null = null
  try {
    onStage?.()
    let shared: Set<string> | null = null
    if (roots.isWindows) cpSync(payloadDir, staging, { recursive: true })
    else shared = stageThroughBlobStore(payloadDir, staging, blobStoreDir(), (['clone', 'link'] as const).filter(road => !injectFault(`blob-${road}`)))
    const check = validatePayloadDir(staging)
    if (check.state !== 'ok') {
      rmSync(staging, { recursive: true, force: true })
      return { state: 'failed', note: `staged copy incomplete: ${check.note}` }
    }
    if (!roots.isWindows) {
      for (const launcher of [join(staging, 'mercury'), join(staging, 'install.sh'), payloadVendoredRuntime(staging)?.binaryPath, payloadVendoredPython(staging)?.binaryPath]) {
        if (launcher === undefined) continue
        const mode = statSync(launcher, { throwIfNoEntry: false })?.mode
        if (mode !== undefined && (mode & 0o777) !== 0o755 && (mode & 0o777) !== 0o555) chmodSync(launcher, 0o755)
      }
    }
    if (existsSync(versionDir)) {
      displaced = join(roots.versionsDir, `.replaced-${version}-${process.pid}`)
      rmSync(displaced, { recursive: true, force: true })
      renameWithRetry(versionDir, displaced, 'displace-rename', roots.isWindows)
    }
    try {
      renameWithRetry(staging, versionDir, 'promote-rename', roots.isWindows)
    } catch (promoteErr) {
      rmSync(staging, { recursive: true, force: true })
      const promoteNote = promoteErr instanceof Error ? promoteErr.message.slice(0, 200) : String(promoteErr)
      const retryable = isHeldFileErrnoCode((promoteErr as NodeJS.ErrnoException).code)
      if (displaced && !existsSync(versionDir)) {
        try {
          if (injectFault('restore-rename')) {
            throw new Error('injected restore-rename failure')
          }
          renameSync(displaced, versionDir)
        } catch (restoreErr) {
          return {
            state: 'failed',
            retryable,
            note:
              `promote rename failed (${promoteNote}) AND the displaced working copy could not be restored — ` +
              `it is parked at ${displaced}; move it back to ${versionDir} to recover ` +
              `(${restoreErr instanceof Error ? restoreErr.message.slice(0, 120) : String(restoreErr)})`,
          }
        }
      }
      return {
        state: 'failed',
        retryable,
        note: `promote rename failed (${promoteNote}); the previous working copy was restored${retryable ? ' — retry `mercury update`' : ''}`,
      }
    }
    if (displaced) {
      try {
        removeWithRetry(displaced, 'displaced-rm', roots.isWindows)
      } catch (displacedErr) {
        if (!roots.isWindows) throw displacedErr
      }
    }
    if (shared !== null) keepOnlyBlobs(blobStoreDir(), shared)
    return { state: 'installed', versionDir, changed: true }
  } catch (e) {
    rmSync(staging, { recursive: true, force: true })
    const code = (e as NodeJS.ErrnoException).code
    return { state: 'failed', retryable: isHeldFileErrnoCode(code) || undefined, note: e instanceof Error ? e.message : String(e) }
  }
}

export function listInstalledVersions(roots: LayoutRoots): string[] {
  let entries: string[]
  try {
    entries = readdirSync(roots.versionsDir)
  } catch (error) {
    passedOver(error)
    return []
  }
  return entries
    .filter(e => parsePrivateVersion(e) !== null)
    .filter(e => {
      try {
        return statSync(join(roots.versionsDir, e)).isDirectory()
      } catch (error) {
        passedOver(error)
        return false
      }
    })
    .sort()
    .reverse()
}

export function listInstalledVersionsStrict(roots: LayoutRoots): string[] {
  let entries: string[]
  try {
    entries = readdirSync(roots.versionsDir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  return entries
    .filter(e => parsePrivateVersion(e) !== null)
    .filter(e => {
      try {
        return statSync(join(roots.versionsDir, e)).isDirectory()
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
        throw error
      }
    })
    .sort()
    .reverse()
}

export function versionDirIntact(roots: LayoutRoots, version: string): boolean {
  return validatePayloadDir(join(roots.versionsDir, version)).state === 'ok'
}

export interface PruneReport {
  removed: string[]
  kept: string[]
  left: string[]
}

export function pruneSupersededVersions(roots: LayoutRoots, live: string | readonly string[] = runningPayloadDir()): PruneReport {
  const keep = new Set<string>()
  for (const pointer of [readCurrentVersion(roots), readPreviousVersion(roots)]) if (pointer !== null) keep.add(pointer)
  const realDir = (dir: string): string => {
    try {
      return realpathSync.native(dir)
    } catch {
      return dir
    }
  }
  const liveResolved = (typeof live === 'string' ? [live] : live).map(realDir)
  const report: PruneReport = { removed: [], kept: [], left: [] }
  for (const version of listInstalledVersionsStrict(roots)) {
    const dir = join(roots.versionsDir, version)
    const resolved = realDir(dir)
    const isRunning = liveResolved.some(running => (roots.isWindows ? resolved.toLowerCase() === running.toLowerCase() : resolved === running))
    if (keep.has(version) || isRunning) {
      report.kept.push(version)
      continue
    }
    try {
      removeInstalledBytecode(dir)
      removeWithRetry(dir, 'prune-rm', roots.isWindows)
      report.removed.push(version)
    } catch {
      report.left.push(version)
    }
  }
  keepOnlyUnpackedVendors([...report.kept, ...report.left].map(version => join(roots.versionsDir, version)).concat(liveResolved))
  return report
}


const SHIM_MARKER_FAMILY = 'mercury-managed-shim'
const SHIM_MARKER = `${SHIM_MARKER_FAMILY} v4`
const GIT_BASH_MARKER_FAMILY = 'mercury-managed-command'
const GIT_BASH_MARKER = `${GIT_BASH_MARKER_FAMILY} v1`

type ShimKind = 'cmd' | 'powershell' | 'git-bash' | 'posix' | 'native'

function isManagedCommand(text: string): boolean {
  return text.includes(SHIM_MARKER_FAMILY) || text.includes(GIT_BASH_MARKER_FAMILY)
}

function shimContent(kind: Exclude<ShimKind, 'powershell' | 'native'>): string {
  if (kind === 'cmd') {
    return [
      '@echo off',
      `rem ${SHIM_MARKER} — the stable Mercury command.`,
      'setlocal',
      'set "MROOT="',
      'if defined MERCURY_VERSIONS_DIR set "MROOT=%MERCURY_VERSIONS_DIR%"',
      'if defined MROOT goto haveroot',
      'set "MHOME="',
      'if defined MERCURY_CONFIG_DIR set "MHOME=%MERCURY_CONFIG_DIR%"',
      'if not defined MHOME if defined MERCURY_HOME set "MHOME=%MERCURY_HOME%"',
      'if not defined MHOME set "MHOME=%USERPROFILE%\\.mercury"',
      'set "MROOT=%MHOME%\\versions"',
      ':haveroot',
      'if not exist "%MROOT%\\current.txt" (',
      '  echo mercury: no managed install at %MROOT% — run `mercury install` from an extracted release archive 1>&2',
      '  exit /b 1',
      ')',
      'set "MBOM=\uFEFF"',
      'set "MVER="',
      'for /f "usebackq delims=" %%v in ("%MROOT%\\current.txt") do if not defined MVER (set "MLINE=%%v" & call :pick)',
      'if not defined MVER (',
      '  echo mercury: %MROOT%\\current.txt is empty — run `mercury update`, or set it to an installed version directory name 1>&2',
      '  exit /b 1',
      ')',
      'set "MVER=%MVER:"=%"',
      ':trimver',
      'if "%MVER:~-1%"==" " set "MVER=%MVER:~0,-1%" & goto trimver',
      'if "%MVER:~-1%"=="\t" set "MVER=%MVER:~0,-1%" & goto trimver',
      ':trimlead',
      'if "%MVER:~0,1%"==" " set "MVER=%MVER:~1%" & goto trimlead',
      'if "%MVER:~0,1%"=="\t" set "MVER=%MVER:~1%" & goto trimlead',
      'set "MBAD="',
      'if not "%MVER:\\=%"=="%MVER%" set "MBAD=1"',
      'if not "%MVER:/=%"=="%MVER%" set "MBAD=1"',
      'if not "%MVER:..=%"=="%MVER%" set "MBAD=1"',
      'if defined MBAD (',
      '  echo mercury: current.txt must hold a version directory name, not a path — edit it to an installed version directory name 1>&2',
      '  exit /b 1',
      ')',
      'if not exist "%MROOT%\\%MVER%\\mercury.cmd" (',
      '  echo mercury: current.txt does not name an installed version under %MROOT% — edit it to an installed version directory name 1>&2',
      '  exit /b 1',
      ')',
      '"%MROOT%\\%MVER%\\mercury.cmd" %*',
      'exit /b %ERRORLEVEL%',
      ':pick',
      'set "MLINE=%MLINE:"=%"',
      'if not defined MLINE exit /b 0',
      'if "%MLINE:~0,3%"=="%MBOM%" set "MLINE=%MLINE:~3%"',
      'if not defined MLINE exit /b 0',
      'if "%MLINE:~0,2%"=="%MBOM%" set "MLINE=%MLINE:~2%"',
      'if not defined MLINE exit /b 0',
      'if "%MLINE:~0,1%"=="%MBOM%" set "MLINE=%MLINE:~1%"',
      ':pickblank',
      'if not defined MLINE exit /b 0',
      'if "%MLINE:~0,1%"==" " set "MLINE=%MLINE:~1%" & goto pickblank',
      'if "%MLINE:~0,1%"=="\t" set "MLINE=%MLINE:~1%" & goto pickblank',
      'set "MVER=%MLINE%"',
      'exit /b 0',
    ].join('\r\n') + '\r\n'
  }
  return `#!/bin/sh
# ${kind === 'git-bash' ? GIT_BASH_MARKER : SHIM_MARKER} — the stable Mercury command.
if [ -n "\${MERCURY_VERSIONS_DIR:-}" ]; then root="$MERCURY_VERSIONS_DIR"
else
  if [ -n "\${MERCURY_CONFIG_DIR:-}" ]; then home="$MERCURY_CONFIG_DIR"
  elif [ -n "\${MERCURY_HOME:-}" ]; then home="$MERCURY_HOME"
  else home="$HOME/.mercury"
  fi
  root="$home/versions"
fi
if [ ! -f "$root/current.txt" ]; then
  echo "mercury: no managed install at $root — run "'\`mercury install\`'" from an extracted release archive" >&2
  exit 1
fi
ver=""
line=""
first=1
bom=$(printf '\\357\\273\\277')
while IFS= read -r line || [ -n "$line" ]; do
  [ "$first" = 1 ] && line="\${line#"$bom"}"
  first=0
  line="\${line%"\${line##*[![:space:]]}"}"
  line="\${line#"\${line%%[![:space:]]*}"}"
  if [ -n "$line" ]; then ver="$line"; break; fi
done < "$root/current.txt"
if [ -z "$ver" ]; then
  echo "mercury: $root/current.txt is empty — run "'\`mercury update\`'", or set it to an installed version directory name" >&2
  exit 1
fi
case "$ver" in
  */*|*\\*|*..*|*'"'*)
    echo "mercury: current.txt must hold a version directory name, not a path — edit it to an installed version directory name" >&2
    exit 1
    ;;
esac
if [ ! -f "$root/$ver/mercury.cmd" ] && [ ! -f "$root/$ver/mercury" ]; then
  echo "mercury: current.txt does not name an installed version under $root — edit it to an installed version directory name" >&2
  exit 1
fi
if [ -f "$root/$ver/mercury.cmd" ] && [ -f "$root/$ver/mercury.mjs" ]; then
  road=cmd
  case "\${1:-}" in
    -*) road=node ;;
    ''|*[!A-Za-z0-9_-]*) ;;
    [A-Za-z]*) road=node ;;
  esac
  [ -t 0 ] || road=node
  nl='
'
  for mercury_arg in "$@"; do
    case "$mercury_arg" in
      -h|--help|-v|-V|--version) road=node ;;
      *['%^&|<>"']*) road=node ;;
      *"$nl"*) road=node ;;
    esac
  done
  if [ "$road" = "node" ]; then
    dir="$root/$ver"
    node_missing() {
      echo "mercury: no usable Node runtime — none of the three rungs answered:" >&2
      echo "         1. MERCURY_NODE is unset, or names no executable file (point it at a Node binary to choose one explicitly)" >&2
      echo "         2. no vendored runtime at $dir/vendor/node/node.exe (re-extract the release archive intact — it carries one)" >&2
      echo "         3. no 'node' on PATH" >&2
      exit 1
    }
    node_bin=""
    if [ -n "\${MERCURY_NODE:-}" ]; then
      if [ -f "$MERCURY_NODE" ] && [ -x "$MERCURY_NODE" ]; then node_bin="$MERCURY_NODE"; else node_missing; fi
    elif [ -f "$dir/vendor/node/node.exe" ]; then
      node_bin="$dir/vendor/node/node.exe"
    elif command -v node >/dev/null 2>&1; then
      node_bin="$(command -v node)"
    else
      node_missing
    fi
    chcp.com 65001 >/dev/null 2>&1 && export MERCURY_WIN32_UTF8_PRESET=1
    if [ -n "\${home:-}" ] && [ -z "\${NODE_COMPILE_CACHE:-}" ] && [ -z "\${NODE_DISABLE_COMPILE_CACHE:-}" ] && command -v cygpath >/dev/null 2>&1; then
      cache="$(cygpath -w "$home/compile-cache" 2>/dev/null)"
      if [ -n "$cache" ] && [ "\${#cache}" -le 200 ]; then NODE_COMPILE_CACHE="$cache"; export NODE_COMPILE_CACHE; fi
    fi
    bundle="$dir/mercury.mjs"
    if command -v cygpath >/dev/null 2>&1; then bundle="$(cygpath -w "$bundle" 2>/dev/null || echo "$dir/mercury.mjs")"; fi
    "$node_bin" --max-semi-space-size=32 "$bundle" "$@"
    rt=$?
    if [ -t 1 ] && [ "$rt" != "0" ]; then
      "$node_bin" -e ${JSON.stringify(`process.stdout.write(${JSON.stringify(TEARDOWN_SUITE.flatMap(step => step.kind === 'bytes' && (step.when === 'always' || step.when === 'alt-only') ? [step.bytes] : []).join(''))})`)} 2>/dev/null || true
    fi
    exit $rt
  fi
fi
if [ -f "$root/$ver/mercury.cmd" ]; then exec "$root/$ver/mercury.cmd" "$@"; fi
if [ -x "$root/$ver/mercury-native" ]; then exec "$root/$ver/mercury-native" "$@"; fi
exec "$root/$ver/mercury" "$@"
`
}

export type ShimOutcome =
  | { state: 'written'; path: string; replaced: 'nothing' | 'managed-shim' | 'foreign-file'; backupPath?: string }
  | { state: 'refused-foreign'; path: string; note: string }
  | { state: 'current'; path: string }
  | { state: 'removed'; path: string }
  | { state: 'absent'; path: string }

export interface ShimSetOutcome {
  members: ShimOutcome[]
  complete: boolean
}

const heldAside = (path: string): string => `${path}.replaced-${process.pid}-${randomBytes(4).toString('hex')}`

function clearReplacedCommand(path: string): void {
  const dir = dirname(path)
  const aside = `${basename(path)}.replaced`
  for (const entry of dirMembers(dir)) {
    const owner = entry === aside ? null : entry.startsWith(`${aside}-`) ? Number.parseInt(entry.slice(aside.length + 1), 10) : undefined
    if (owner === undefined || (owner !== null && Number.isInteger(owner) && owner !== process.pid && pidAlive(owner))) continue
    try {
      rmSync(join(dir, entry), { force: true })
    } catch (error) {
      passedOver(error)
    }
  }
}

function replaceHeldCommand(tmp: string, path: string): void {
  const aside = heldAside(path)
  renameSync(path, aside)
  try {
    renameSync(tmp, path)
  } catch (error) {
    renameSync(aside, path)
    throw error
  }
  clearReplacedCommand(path)
}

function writeOneShim(path: string, desired: string, executable: boolean, isWindows: boolean, opts: { force?: boolean }): ShimOutcome {
  if (isWindows) clearReplacedCommand(path)
  let existing: string | null = null
  try {
    existing = readFileSync(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      return { state: 'refused-foreign', path, note: errorMessage(error) }
    }
    existing = null
  }
  if (existing === desired) return { state: 'current', path }
  let replaced: 'nothing' | 'managed-shim' | 'foreign-file' = 'nothing'
  let backupPath: string | undefined
  if (existing !== null) {
    const managed = isManagedCommand(existing)
    if (!managed && !opts.force) {
      return {
        state: 'refused-foreign',
        path,
        note: 'an existing non-Mercury-managed command is already at this path — rerun with --force to replace it (a .bak copy is kept), or invoke the versioned launcher directly',
      }
    }
    replaced = managed ? 'managed-shim' : 'foreign-file'
    if (!managed) {
      backupPath = `${path}.bak`
      cpSync(path, backupPath)
    }
  }
  const tmp = `${path}.tmp.${process.pid}`
  writeFileSync(tmp, desired)
  if (executable) chmodSync(tmp, 0o755)
  try {
    renameWithRetry(tmp, path, 'shim-rename', isWindows)
  } catch (error) {
    if (!isWindows || existing === null || !isHeldFileErrnoCode((error as NodeJS.ErrnoException).code)) throw error
    replaceHeldCommand(tmp, path)
  }
  return { state: 'written', path, replaced, backupPath }
}

function shimKindOf(path: string, isWindows: boolean): ShimKind {
  if (!isWindows) return 'posix'
  const name = path.toLowerCase()
  return name.endsWith('.cmd') ? 'cmd' : name.endsWith('.ps1') ? 'powershell' : name.endsWith('.exe') ? 'native' : 'git-bash'
}

function shimMemberContent(kind: Exclude<ShimKind, 'native'>): { text: string; executable: boolean } {
  if (kind === 'powershell') return { text: powershellEntryContent(), executable: false }
  return { text: shimContent(kind), executable: kind !== 'cmd' }
}

export function powershellEntryContent(): string {
  return [
    `# ${SHIM_MARKER} - the stable Mercury command for PowerShell.`,
    '$root = $env:MERCURY_VERSIONS_DIR',
    'if (-not $root) {',
    "  $mercuryHome = if ($env:MERCURY_CONFIG_DIR) { $env:MERCURY_CONFIG_DIR } elseif ($env:MERCURY_HOME) { $env:MERCURY_HOME } else { Join-Path $HOME '.mercury' }",
    "  $root = Join-Path $mercuryHome 'versions'",
    '}',
    "$pointer = Join-Path $root 'current.txt'",
    'if (-not (Test-Path -LiteralPath $pointer -PathType Leaf)) {',
    "  [Console]::Error.WriteLine('mercury: no managed install at ' + $root + ' - run `mercury install` from an extracted release archive')",
    '  exit 1',
    '}',
    "$ver = ''",
    "foreach ($line in [System.IO.File]::ReadAllLines($pointer)) { if ($line.Trim() -ne '') { $ver = $line; break } }",
    "$ver = $ver.Replace('\"', '').Trim()",
    "if ($ver -eq '') {",
    "  [Console]::Error.WriteLine('mercury: ' + $pointer + ' is empty - run `mercury update`, or set it to an installed version directory name')",
    '  exit 1',
    '}',
    "if ($ver.Contains('\\') -or $ver.Contains('/') -or $ver.Contains('..')) {",
    "  [Console]::Error.WriteLine('mercury: current.txt must hold a version directory name, not a path - edit it to an installed version directory name')",
    '  exit 1',
    '}',
    '$dir = Join-Path $root $ver',
    "$entry = Join-Path $dir 'mercury.ps1'",
    '$mercuryShimReadOnce = $MyInvocation.ExpectingInput -and $input -isnot [ICloneable]',
    'if (Test-Path -LiteralPath $entry -PathType Leaf) { if ($MyInvocation.ExpectingInput) { $input | & $entry @args } else { & $entry @args }; exit $LASTEXITCODE }',
    "$cmdEntry = Join-Path $dir 'mercury.cmd'",
    'if (Test-Path -LiteralPath $cmdEntry -PathType Leaf) { if ($MyInvocation.ExpectingInput) { $input | & $cmdEntry @args } else { & $cmdEntry @args }; exit $LASTEXITCODE }',
    "[Console]::Error.WriteLine('mercury: current.txt does not name an installed version under ' + $root + ' - edit it to an installed version directory name')",
    'exit 1',
  ].join('\r\n') + '\r\n'
}

function shimSetPathsOf(roots: LayoutRoots): string[] {
  if (roots.shimSetPaths && roots.shimSetPaths.length > 0) return roots.shimSetPaths
  const bin = dirname(roots.shimPath)
  return roots.isWindows ? [roots.shimPath, join(bin, 'mercury'), join(bin, WIN32_POWERSHELL_ENTRY), join(bin, WIN32_NATIVE_COMMAND)] : [roots.shimPath]
}

export type NativeCommandState =
  | { state: 'none' }
  | { state: 'untried' | 'kept'; path: string; version: string; launcher: string; digest: string }
  | { state: 'refused'; path: string; version: string; launcher: string; digest: string; why: string; marked: boolean }

type NativeCommandRecord = { binDir: string; launcher: string; version: string; kept: boolean; why?: string; named?: string[] }

export type NativeTrialRun = (exe: string, env: NodeJS.ProcessEnv) => Promise<{ code: number; stdout: string }>

export function nativeTrialRunner(timeoutMs: number = NATIVE_TRIAL_TIMEOUT_MS): NativeTrialRun {
  return async (exe, env) => {
    const { execFileNoThrowWithCwd } = await import('../processes/execFileNoThrow.js')
    return execFileNoThrowWithCwd(exe, ['--version'], { cwd: dirname(exe), env, stdin: 'ignore', timeout: timeoutMs, preserveOutputOnError: false })
  }
}

const FOREIGN_NATIVE_NOTE = `an existing ${WIN32_NATIVE_COMMAND} that is not one of Mercury's launchers is at this path; it is left as found`

export function nativeCommandPath(roots: LayoutRoots): string {
  return join(roots.binDir, WIN32_NATIVE_COMMAND)
}

export function nativeRefusedMarker(versionDir: string, launcherBytes: number, temp: string | undefined = hostEnv().TEMP): string | null {
  if (!temp) return null
  const at = `${versionDir.replace(/[\\/]+$/, '')}\\`.replace(/[\\/:]/g, '_')
  return join(temp, `${NATIVE_REFUSED_PREFIX}${launcherBytes}-${at}`)
}

const digestOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

function readBytes(path: string): Buffer | null {
  try {
    return readFileSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

const nativeRecordPath = (roots: LayoutRoots): string => join(roots.versionsDir, NATIVE_COMMAND_RECORD)

function readNativeRecord(roots: LayoutRoots): NativeCommandRecord | null {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(nativeRecordPath(roots), 'utf8'))
  } catch (error) {
    passedOver(error)
    return null
  }
  if (typeof raw !== 'object' || raw === null) return null
  const { binDir, launcher, version, kept, why, named } = raw as Record<string, unknown>
  if (typeof binDir !== 'string' || typeof launcher !== 'string' || typeof version !== 'string' || typeof kept !== 'boolean') return null
  return {
    binDir,
    launcher,
    version,
    kept,
    ...(typeof why === 'string' ? { why } : {}),
    ...(Array.isArray(named) ? { named: named.filter((path): path is string => typeof path === 'string') } : {}),
  }
}

function writeNativeRecord(roots: LayoutRoots, record: NativeCommandRecord): void {
  const path = nativeRecordPath(roots)
  const tmp = `${path}.tmp.${process.pid}`
  writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`)
  renameWithRetry(tmp, path, 'native-record-rename', roots.isWindows)
}

function rememberNativeDecision(roots: LayoutRoots, seen: { version: string; digest: string }, kept: boolean, why?: string): void {
  const named = readNativeRecord(roots)?.named
  writeNativeRecord(roots, { binDir: roots.binDir, launcher: seen.digest, version: seen.version, kept, ...(why === undefined ? {} : { why }), ...(named === undefined ? {} : { named }) })
}

export function sameDirectory(left: string, right: string, isWindows: boolean): boolean {
  const platform = isWindows ? 'win32' : 'linux'
  const clean = (dir: string): string => {
    const resolved = stripExtendedLengthPrefixForPlatform(realpathSafe(dir), platform)
    const trimmed = resolved.replace(isWindows ? /[\\/]+$/ : /\/+$/, '')
    return foldPathCase(trimmed === '' ? resolved : trimmed, platform)
  }
  return clean(left) === clean(right)
}

export function runsCurrentVersion(roots: LayoutRoots, current: string | null = readCurrentVersion(roots)): boolean {
  return current !== null && sameDirectory(runningPayloadDir(), join(roots.versionsDir, current), roots.isWindows)
}

export function readNativeCommand(roots: LayoutRoots): NativeCommandState {
  if (!roots.isWindows) return { state: 'none' }
  const version = readCurrentVersion(roots)
  if (version === null) return { state: 'none' }
  const launcher = join(roots.versionsDir, version, WIN32_NATIVE_COMMAND)
  const bytes = readBytes(launcher)
  if (bytes === null) return { state: 'none' }
  const seen = { path: nativeCommandPath(roots), version, launcher, digest: digestOf(bytes) }
  const marker = nativeRefusedMarker(join(roots.versionsDir, version), bytes.length)
  if (marker !== null && existsSync(marker)) {
    return { ...seen, state: 'refused', why: `the release scripts found that Windows does not start ${launcher} here (${marker})`, marked: true }
  }
  const record = readNativeRecord(roots)
  if (record === null || record.launcher !== seen.digest || !sameDirectory(record.binDir, roots.binDir, true)) return { ...seen, state: 'untried' }
  return record.kept ? { ...seen, state: 'kept' } : { ...seen, state: 'refused', why: record.why ?? `${seen.path} did not start here`, marked: false }
}

function isOwnNativeCommand(roots: LayoutRoots, bytes: Buffer): boolean {
  if (readNativeRecord(roots)?.launcher === digestOf(bytes)) return true
  return listInstalledVersions(roots).some(version => readBytes(join(roots.versionsDir, version, WIN32_NATIVE_COMMAND))?.equals(bytes) === true)
}

export function keptNativeCommand(roots: LayoutRoots): string | null {
  try {
    const seen = readNativeCommand(roots)
    if (seen.state !== 'kept') return null
    return readBytes(seen.path)?.equals(readFileSync(seen.launcher)) === true ? seen.path : null
  } catch (error) {
    passedOver(error)
    return null
  }
}

function nativeMemberOutcome(roots: LayoutRoots, path: string): ShimOutcome {
  try {
    const existing = readBytes(path)
    if (existing === null) return { state: 'absent', path }
    return isOwnNativeCommand(roots, existing) ? { state: 'current', path } : { state: 'refused-foreign', path, note: FOREIGN_NATIVE_NOTE }
  } catch (error) {
    return { state: 'refused-foreign', path, note: errorMessage(error) }
  }
}

function placeNativeCommand(roots: LayoutRoots, launcher: string): ShimOutcome {
  const path = nativeCommandPath(roots)
  const bytes = readFileSync(launcher)
  const existing = readBytes(path)
  if (existing?.equals(bytes)) return { state: 'current', path }
  if (existing !== null && !isOwnNativeCommand(roots, existing)) return { state: 'refused-foreign', path, note: FOREIGN_NATIVE_NOTE }
  mkdirSync(roots.binDir, { recursive: true })
  clearReplacedCommand(path)
  const tmp = `${path}.tmp.${process.pid}`
  writeFileSync(tmp, bytes)
  try {
    renameWithRetry(tmp, path, 'native-rename', roots.isWindows)
  } catch (error) {
    if (existing === null || !isHeldFileErrnoCode((error as NodeJS.ErrnoException).code)) {
      rmSync(tmp, { force: true })
      throw error
    }
    replaceHeldCommand(tmp, path)
  }
  return { state: 'written', path, replaced: existing === null ? 'nothing' : 'managed-shim' }
}

function takeOutNativeCommand(roots: LayoutRoots): ShimOutcome {
  const path = nativeCommandPath(roots)
  const existing = readBytes(path)
  if (existing === null) return { state: 'absent', path }
  if (!isOwnNativeCommand(roots, existing)) return { state: 'refused-foreign', path, note: FOREIGN_NATIVE_NOTE }
  clearReplacedCommand(path)
  try {
    rmSync(path, { force: true })
  } catch (error) {
    if (!isHeldFileErrnoCode((error as NodeJS.ErrnoException).code)) throw error
    renameSync(path, heldAside(path))
  }
  return { state: 'removed', path }
}

export async function settleNativeCommand(roots: LayoutRoots, run: NativeTrialRun = nativeTrialRunner()): Promise<NativeCommandState> {
  if (!roots.isWindows) return { state: 'none' }
  try {
    return await decideNativeCommand(roots, run)
  } catch (error) {
    logError(new Error(`${nativeCommandPath(roots)} was not settled (${errorMessage(error)}); it stays as it was until a later run settles it`))
    return { state: 'none' }
  }
}

async function decideNativeCommand(roots: LayoutRoots, run: NativeTrialRun): Promise<NativeCommandState> {
  const seen = readNativeCommand(roots)
  if (seen.state === 'none') {
    takeOutNativeCommand(roots)
    return seen
  }
  if (seen.state === 'kept') {
    placeNativeCommand(roots, seen.launcher)
    return seen
  }
  if (seen.state === 'refused') {
    if (seen.marked) rememberNativeDecision(roots, seen, false, seen.why)
    takeOutNativeCommand(roots)
    return seen
  }
  const placed = placeNativeCommand(roots, seen.launcher)
  if (placed.state === 'refused-foreign') return { ...seen, state: 'refused', why: placed.note, marked: false }
  const answer = await run(seen.path, { LOCALAPPDATA: dirname(dirname(roots.binDir)), MERCURY_VERSIONS_DIR: roots.versionsDir })
  const said = answer.stdout.trim()
  if (answer.code === 0 && said === `Mercury ${seen.version}`) {
    rememberNativeDecision(roots, seen, true)
    return { ...seen, state: 'kept' }
  }
  const why = answer.code === 0 ? `${seen.path} --version answered ${JSON.stringify(said.slice(0, 80))} where Mercury ${seen.version} was due` : `${seen.path} did not start here (exit ${answer.code})`
  rememberNativeDecision(roots, seen, false, why)
  takeOutNativeCommand(roots)
  return { ...seen, state: 'refused', why, marked: false }
}

const foreignPowershellEntryWords = (path: string, exe: string): string =>
  `${path} is not Mercury's and is left as found; PowerShell runs it for the word mercury before ${exe}`

function retirePowershellEntry(roots: LayoutRoots, path: string, exe: string, opts: ShimWriteOptions): ShimOutcome {
  let existing: string | null
  try {
    existing = readText(path)
  } catch (error) {
    return { state: 'refused-foreign', path, note: errorMessage(error) }
  }
  if (existing === null) return { state: 'absent', path }
  if (isManagedCommand(existing)) {
    removeWithRetry(path, 'shim-retire', roots.isWindows)
    return { state: 'removed', path }
  }
  const note = foreignPowershellEntryWords(path, exe)
  const record = readNativeRecord(roots)
  if (record !== null && !(record.named ?? []).some(named => samePathCase(named, path))) {
    (opts.onNotice ?? (lines => console.error(lines.join('\n'))))([note])
    writeNativeRecord(roots, { ...record, named: [...(record.named ?? []), path] })
  }
  return { state: 'refused-foreign', path, note }
}

export function foreignPowershellEntry(roots: LayoutRoots): string | null {
  const exe = keptNativeCommand(roots)
  if (exe === null) return null
  const path = join(roots.binDir, WIN32_POWERSHELL_ENTRY)
  const existing = readText(path)
  return existing === null || isManagedCommand(existing) ? null : foreignPowershellEntryWords(path, exe)
}

export function writeShimSet(roots: LayoutRoots, opts: ShimWriteOptions = {}): ShimSetOutcome {
  mkdirSync(roots.binDir, { recursive: true })
  const kept = roots.isWindows ? keptNativeCommand(roots) : null
  const members: ShimOutcome[] = []
  for (const path of shimSetPathsOf(roots)) {
    const kind = shimKindOf(path, roots.isWindows)
    if (kind === 'native') {
      members.push(nativeMemberOutcome(roots, path))
    } else if (kind === 'powershell' && kept !== null) {
      members.push(retirePowershellEntry(roots, path, kept, opts))
    } else {
      const { text, executable } = shimMemberContent(kind)
      members.push(writeOneShim(path, text, executable, roots.isWindows, opts))
    }
  }
  if (roots.isWindows && kept === null && members.some(member => member.state === 'written')) {
    const notice = windowsScriptPolicyNotice((opts.readScriptPolicies ?? readWindowsScriptPolicies)())
    if (notice.length > 0) (opts.onNotice ?? (lines => console.error(lines.join('\n'))))(notice)
  }
  return { members, complete: members.every(m => m.state !== 'refused-foreign') }
}

function shimSetHolds(roots: LayoutRoots): boolean {
  const seen = readNativeCommand(roots)
  if (seen.state === 'untried') return false
  if (seen.state === 'refused' && seen.marked) {
    const record = readNativeRecord(roots)
    if (record === null || record.launcher !== seen.digest || record.kept) return false
  }
  const kept = keptNativeCommand(roots)
  if (seen.state === 'kept' ? kept === null : nativeMemberOutcome(roots, nativeCommandPath(roots)).state === 'current') return false
  const named = readNativeRecord(roots)?.named ?? []
  return shimSetPathsOf(roots).every(path => {
    const kind = shimKindOf(path, roots.isWindows)
    if (kind === 'native') return true
    const existing = readText(path)
    if (kind === 'powershell' && kept !== null) return existing === null || (!isManagedCommand(existing) && named.some(seenBefore => samePathCase(seenBefore, path)))
    return existing === shimMemberContent(kind).text || (existing !== null && !isManagedCommand(existing))
  })
}

function writeGitBashCommand(roots: LayoutRoots): void {
  const paths = shimSetPathsOf(roots).filter(path => shimKindOf(path, roots.isWindows) === 'git-bash')
  if (paths.length === 0) return
  mkdirSync(roots.binDir, { recursive: true })
  const { text, executable } = shimMemberContent('git-bash')
  for (const path of paths) writeOneShim(path, text, executable, roots.isWindows, {})
}

export function writeShim(roots: LayoutRoots, opts: { force?: boolean } = {}): ShimOutcome & { set: ShimSetOutcome } {
  const set = writeShimSet(roots, opts)
  const primary = set.members[0] ?? { state: 'refused-foreign' as const, path: roots.shimPath, note: 'empty launcher set' }
  return { ...primary, set }
}

export function shimStatus(roots: LayoutRoots): 'absent' | 'managed' | 'foreign' {
  try {
    const existing = readFileSync(roots.shimPath, 'utf8')
    return isManagedCommand(existing) ? 'managed' : 'foreign'
  } catch (error) {
    passedOver(error)
    return 'absent'
  }
}

export function shimStatusStrict(roots: LayoutRoots): 'absent' | 'managed' | 'foreign' {
  try {
    const existing = readFileSync(roots.shimPath, 'utf8')
    return isManagedCommand(existing) ? 'managed' : 'foreign'
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent'
    throw error
  }
}

export async function reconcileManagedShims(roots: LayoutRoots = resolveLayoutRoots(), run?: NativeTrialRun): Promise<ShimSetOutcome | null> {
  try {
    if (nixInstallRoot() !== null) return null
    const current = readCurrentVersion(roots)
    if (current === null) return null
    if (!roots.isWindows) return writeShimSet(roots)
    if (!runsCurrentVersion(roots, current) || shimSetHolds(roots)) return null
    if (acquireUpdateLock(roots).state === 'held') return null
    try {
      await settleNativeCommand(roots, run)
      return writeShimSet(roots)
    } finally {
      releaseUpdateLock(roots)
    }
  } catch (error) {
    logError(new Error(`the mercury command in ${roots.binDir} could not be brought up to date with the installed version (${errorMessage(error)}); it stays as it was until a later run writes it`))
    return null
  }
}


export type SmokeOutcome = { state: 'ok'; printed: string } | { state: 'failed'; note: string }

export function smokeVersion(dir: string, expectedVersion: string, primaryBundle?: string): SmokeOutcome {
  const validated = primaryBundle ? null : validatePayloadDir(dir)
  let bundle: string | null = primaryBundle ?? (validated?.state === 'ok' ? validated.bundle : null)
  if (!bundle) {
    try {
      bundle = resolveBundleMember(dirMembers(dir))
    } catch (e) {
      return { state: 'failed', note: errorMessage(e) }
    }
  }
  if (!bundle) {
    return { state: 'failed', note: `no runtime bundle (${BUNDLE_MEMBER_NAMES.join(' | ')}) in ${dir}` }
  }
  const node = payloadVendoredRuntime(dir)?.binaryPath ?? process.execPath
  try {
    const printed = execFileSync(node, [join(dir, bundle), '--version'], {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...subprocessEnv() },
    }).trim()
    if (!printed.includes(expectedVersion)) {
      return { state: 'failed', note: `--version printed "${printed}" (expected ${expectedVersion})` }
    }
    return { state: 'ok', printed }
  } catch (e) {
    return { state: 'failed', note: e instanceof Error ? e.message.slice(0, 300) : String(e) }
  }
}


export interface UninstallReport {
  removedVersionsDir: boolean
  removedVersionMembers: string[]
  leftVersionMembers: string[]
  preservedVersionsDir: boolean
  removedShim: boolean
  removedSetMembers: string[]
  leftSetMembers: string[]
  afterExit: string[]
  preservedForeign: string[]
  preservedConfigHome: string
}

export interface UninstallDeps {
  runningFrom?: string
  removeAfterExit?: (paths: string[], onceEmpty: string[]) => boolean
  commands?: readonly string[]
}

const LAYOUT_FILES = new Set(['current.txt', 'previous.txt', 'last-install.json', 'last-update.json', NATIVE_COMMAND_RECORD])
const LAYOUT_RESIDUE = /^(?:\.update\.lock|\.download-\d+|\.staging-.+-\d+|\.replaced-.+-\d+|(?:(?:current|previous)\.txt|native-command\.json)\.tmp\.\d+)$/

function isOwnProvenanceMarker(versionsDir: string, entry: string): boolean {
  const version = provenanceNoticeVersion(entry)
  return version !== null && parsePrivateVersion(version) !== null && lstatSync(join(versionsDir, entry), { throwIfNoEntry: false })?.isFile() === true
}

function layoutMembers(versionsDir: string): { members: string[]; marked: boolean } {
  const members: string[] = []
  let marked = false
  for (const entry of dirMembers(versionsDir)) {
    if (LAYOUT_FILES.has(entry)) {
      marked = true
      members.push(entry)
    } else if (LAYOUT_RESIDUE.test(entry) || isOwnProvenanceMarker(versionsDir, entry)) {
      members.push(entry)
    } else if (parsePrivateVersion(entry) !== null) {
      const dir = join(versionsDir, entry)
      let isDir = false
      try {
        isDir = statSync(dir).isDirectory()
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      if (!isDir) continue
      if (existsSync(join(dir, 'manifest.json'))) marked = true
      members.push(entry)
    }
  }
  return { members, marked }
}

function liesInside(root: string, path: string, isWindows: boolean): boolean {
  const norm = (p: string): string => {
    const slashed = (isWindows ? p.replace(/\\/g, '/') : p).replace(/\/+$/, '')
    return isWindows ? slashed.toLowerCase() : slashed
  }
  const r = norm(root)
  const t = norm(path)
  return r !== '' && (t === r || t.startsWith(`${r}/`))
}

const UNINSTALL_AFTER_EXIT_SCRIPT = [
  "if ($env:MERCURY_UNINSTALL_READY) { try { [System.IO.File]::WriteAllText($env:MERCURY_UNINSTALL_READY, 'ready') } catch { } }",
  "$paths = $env:MERCURY_UNINSTALL_PATHS -split '\\|'",
  '$owner = 0',
  'if ([int]::TryParse($env:MERCURY_UNINSTALL_PID, [ref]$owner) -and $owner -gt 0) { Wait-Process -Id $owner -Timeout 120 -ErrorAction SilentlyContinue }',
  'for ($i = 0; $i -lt 20; $i++) {',
  '  Start-Sleep -Milliseconds 1500',
  '  $left = 0',
  '  foreach ($p in $paths) { if ($p -and (Test-Path -LiteralPath $p)) { Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction SilentlyContinue; if (Test-Path -LiteralPath $p) { $left++ } } }',
  '  if ($left -eq 0) { break }',
  '}',
  "foreach ($d in ($env:MERCURY_UNINSTALL_DIRS -split '\\|')) { if ($d -and (Test-Path -LiteralPath $d) -and -not (Get-ChildItem -LiteralPath $d -Force | Select-Object -First 1)) { Remove-Item -LiteralPath $d -Force -ErrorAction SilentlyContinue } }",
  'if ($env:MERCURY_UNINSTALL_READY) { Remove-Item -LiteralPath $env:MERCURY_UNINSTALL_READY -Force -ErrorAction SilentlyContinue }',
].join('\n')

function startDetachedAndAwaitWord(file: string, args: string[], env: NodeJS.ProcessEnv, word: string, tenths: number = 150): boolean {
  try {
    const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: true, cwd: homedir(), env: { ...env, MERCURY_UNINSTALL_READY: word } })
    child.on('error', () => {})
    if (child.pid === undefined) return false
    child.unref()
    for (let waited = 0; waited < tenths && !existsSync(word); waited++) sleepSync(100)
    return existsSync(word)
  } catch (error) {
    passedOver(error)
    return false
  }
}

function removeAfterExitOnWindows(paths: string[], onceEmpty: string[]): boolean {
  if (process.platform !== 'win32') return false
  return startDetachedAndAwaitWord(
    'conhost.exe',
    ['--headless', 'powershell.exe', '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(UNINSTALL_AFTER_EXIT_SCRIPT, 'utf16le').toString('base64')],
    { ...subprocessEnv(), MERCURY_UNINSTALL_PATHS: paths.join('|'), MERCURY_UNINSTALL_DIRS: onceEmpty.join('|'), MERCURY_UNINSTALL_PID: String(process.pid) },
    join(tmpdir(), `mercury-uninstall-${randomBytes(8).toString('hex')}.ready`),
  )
}

function win32LayoutFolders(roots: LayoutRoots): string[] {
  if (!roots.isWindows) return []
  const above = dirname(roots.binDir)
  return basename(above) === WIN32_LAYOUT_FOLDER ? [roots.binDir, above] : [roots.binDir]
}

export function uninstallLayout(roots: LayoutRoots, deps: UninstallDeps = {}): UninstallReport {
  const ownSet: string[] = []
  const preservedForeign: string[] = []
  for (const path of shimSetPathsOf(roots)) {
    try {
      const own = shimKindOf(path, roots.isWindows) === 'native' ? isOwnNativeCommand(roots, readFileSync(path)) : isManagedCommand(readFileSync(path, 'utf8'))
      if (!own) {
        preservedForeign.push(path)
        continue
      }
      clearReplacedCommand(path)
      ownSet.push(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  ownSet.push(...(deps.commands ?? []))
  const layout = existsSync(roots.versionsDir) ? layoutMembers(roots.versionsDir) : null
  const ownMembers = layout !== null && layout.marked ? layout.members : []
  const preservedConfigHome = getMercuryHome()
  for (const version of ownMembers) if (parsePrivateVersion(version) !== null) removeInstalledBytecode(join(roots.versionsDir, version))
  const pending = [...ownSet, ...ownMembers.map(member => join(roots.versionsDir, member))]
  const inUse = roots.isWindows && liesInside(roots.versionsDir, deps.runningFrom ?? runningPayloadDir(), true)
  if (inUse && pending.length > 0 && (deps.removeAfterExit ?? removeAfterExitOnWindows)(pending, [roots.versionsDir, ...win32LayoutFolders(roots)])) {
    return { removedVersionsDir: false, removedVersionMembers: [], leftVersionMembers: [], preservedVersionsDir: layout !== null && dirMembers(roots.versionsDir).length > ownMembers.length, removedShim: false, removedSetMembers: [], leftSetMembers: [], afterExit: pending, preservedForeign, preservedConfigHome }
  }
  const removedSetMembers: string[] = []
  const leftSetMembers: string[] = []
  for (const path of ownSet) {
    try {
      removeWithRetry(path, 'uninstall-rm', roots.isWindows)
      removedSetMembers.push(path)
    } catch {
      leftSetMembers.push(path)
    }
  }
  const removedVersionMembers: string[] = []
  const leftVersionMembers: string[] = []
  let removedVersionsDir = false
  let preservedVersionsDir = false
  if (layout !== null) {
    for (const member of ownMembers) {
      try {
        removeWithRetry(join(roots.versionsDir, member), 'uninstall-rm', roots.isWindows)
        removedVersionMembers.push(member)
      } catch {
        leftVersionMembers.push(member)
      }
    }
    if (ownMembers.length > 0) dropStore()
    preservedVersionsDir = true
    try {
      if (dirMembers(roots.versionsDir).length === 0) {
        removeWithRetry(roots.versionsDir, 'uninstall-rm', roots.isWindows)
        removedVersionsDir = true
        preservedVersionsDir = false
      }
    } catch (error) {
      passedOver(error)
    }
  }
  for (const folder of win32LayoutFolders(roots)) {
    try {
      rmdirSync(folder)
    } catch (error) {
      passedOver(error)
      break
    }
  }
  const removedShim = removedSetMembers.includes(roots.shimPath)
  return { removedVersionsDir, removedVersionMembers, leftVersionMembers, preservedVersionsDir, removedShim, removedSetMembers, leftSetMembers, afterExit: [], preservedForeign, preservedConfigHome }
}

function versionsDirLine(roots: LayoutRoots, report: UninstallReport): string {
  if (report.removedVersionsDir) return `removed: ${roots.versionsDir}`
  if (report.afterExit.some(path => liesInside(roots.versionsDir, path, roots.isWindows))) return `removed once this command has ended (this Mercury runs from it until then): the Mercury versions in ${roots.versionsDir}${report.preservedVersionsDir ? ' (its other files are left as found)' : ''}`
  if (!report.preservedVersionsDir) return `nothing to remove at ${roots.versionsDir}`
  if (report.leftVersionMembers.length > 0) return `not removed whole (a file in it is still in use, or could not be deleted) — delete it yourself: ${report.leftVersionMembers.map(member => join(roots.versionsDir, member)).join(', ')}`
  if (report.removedVersionMembers.length > 0) return `removed: the Mercury versions and pointer files in ${roots.versionsDir} (its other files were left as found)`
  return `preserved (not a Mercury versions folder — left as found): ${roots.versionsDir}`
}

export function formatUninstallReport(roots: LayoutRoots, report: UninstallReport, commands: readonly string[] = [], homes: readonly string[] = []): string {
  const lines = [versionsDirLine(roots, report)]
  for (const path of [...shimSetPathsOf(roots), ...commands]) {
    if (report.removedSetMembers.includes(path)) lines.push(`removed: ${path}`)
    else if (report.afterExit.includes(path)) lines.push(`removed once this command has ended: ${path}`)
    else if (report.leftSetMembers.includes(path)) lines.push(`not removed (it could not be deleted) — delete it yourself: ${path}`)
    else if (report.preservedForeign.includes(path)) lines.push(`preserved (not a Mercury-managed command — left as found): ${path}`)
    else lines.push(`nothing to remove at ${path} (absent)`)
  }
  for (const home of [report.preservedConfigHome, ...homes]) lines.push(`preserved: ${home} (configuration, sessions, extensions — uninstalling never deletes user state)`)
  return lines.join('\n')
}

export function runningPayloadDir(): string {
  const raw = process.argv[1] ?? ''
  return hostOrWin32PathModule().dirname(stripExtendedLengthPrefixForPlatform(raw))
}
