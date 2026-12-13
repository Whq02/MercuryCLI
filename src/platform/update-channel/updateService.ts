import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { prewarmInstalledBundle } from './installedCompileCache.js'
import { logForDebugging } from '../logs/debugLog.js'
import { subprocessEnv } from '../processes/subprocessEnv.js'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readDaemonState } from '../../daemon/control/controlSocket.js'
import { isProcessAlive } from '../../daemon/control/ownerWatch.js'
import {
  CHECKSUM_MANIFEST_NAME,
  formatPrivateVersion,
  judgeExtractedLayout,
  lookupChecksum,
  parsePrivateVersion,
  PAYLOAD_ROOT,
  selectRelease,
  SIGNED_ARCHIVES_FIRST_VERSION,
  type ArchiveSignatureListing,
  type ReleaseSelection,
} from './channelCore.js'
import { checkArchiveBeforeUnpack, updateCeilings, type UpdateCeilings } from './archiveListing.js'
import { unpackedFolderRefusal } from './unpackedFolder.js'
import { describeSignatureVerdict, verifyArchiveSignature, type SignatureVerdict } from './artifactSigning.js'
import { verifyPayloadDir } from './artifactVerify.js'
import { trustedSigningKeys, type TrustedSigningKey } from './signingTrust.js'
import {
  channelRepoSlug,
  checkChannelAccess,
  downloadChannelAssets,
  listChannelReleases,
  type ChannelAccess,
  type ChannelAccessRefusal,
  type ChannelRoadName,
} from './channelTransport.js'
import {
  acquireUpdateLock,
  installPayload,
  listInstalledVersions,
  listInstalledVersionsStrict,
  nativeCommandPath,
  pathEntryEquals,
  PointerHeldError,
  pruneSupersededVersions,
  readCurrentVersion,
  readCurrentVersionState,
  readNativeCommand,
  readPreviousVersion,
  releaseUpdateLock,
  restoreCurrent,
  runningPayloadDir,
  settleShimSet,
  shimStatusStrict,
  smokeVersion,
  sweepUpdaterResidue,
  switchCurrent,
  validatePayloadDir,
  versionDirIntact,
  type LayoutRoots,
  type NativeCommandState,
  type SettledShimSet,
  type ShimOutcome,
} from './installLayout.js'
import { flagEnv } from '../substrate/flagRegistry.js'
import { ensureBinDirOnPath, manualPathLine, planBinDirOnPath, realPathEntryIo, type PathEntryIo, type PathEntryOutcome } from './installPath.js'
import { foreignInstallerOf, resolveInstallProvenance } from './installProvenance.js'
import { listProfiles, refreshProfileCommands } from '../profiles/profiles.js'
import { describeRunningRuntime, payloadRuntimeLine, runningBundlePayloadDir, runtimeLine, type RunningRuntime } from './vendoredRuntime.js'
import { passedOver } from '../errors/passedOver.js'
import { hostEnv } from '../environment/hostEnv.js'

export function runningRuntime(): RunningRuntime {
  return describeRunningRuntime({
    payloadDir: runningBundlePayloadDir(),
    execPath: process.execPath,
    execVersion: process.versions.node,
    explicitNode: flagEnv('MERCURY_NODE') ?? null,
  })
}

type ProgressLine =
  | 'checking'
  | 'release found'
  | 'downloading'
  | 'verifying'
  | 'staging'
  | 'activating'
  | 'complete'
  | 'restored previous version'
  | 'no update'
  | 'action required'

export type Progress = (state: ProgressLine, detail?: string) => void

function installedVersionTruth(roots: LayoutRoots): { version: string; source: 'pointer' | 'running' } {
  if (foreignInstallerOf(resolveInstallProvenance()) !== null) return { version: MACRO.VERSION, source: 'running' }
  const pointer = readCurrentVersion(roots)
  if (pointer) return { version: pointer, source: 'pointer' }
  return { version: MACRO.VERSION, source: 'running' }
}


interface ChannelStatus {
  runningVersion: string
  installedVersion: string | null
  installedPointer: 'ok' | 'absent' | 'empty' | 'unreadable'
  previousVersion: string | null
  versionsPresent: string[]
  versionsReadError?: string
  versionsDir: string
  shim: 'absent' | 'managed' | 'foreign' | 'unreadable'
  shimReadError?: string
  shimPath: string
  native: NativeCommandState
  runtime: RunningRuntime
  channelRepo: string
  access: ChannelAccess
}

export async function channelStatus(roots: LayoutRoots): Promise<ChannelStatus> {
  const slug = channelRepoSlug()
  let versionsPresent: string[] = []
  let versionsReadError: string | undefined
  try {
    versionsPresent = listInstalledVersionsStrict(roots)
  } catch (error) {
    passedOver(error)
    versionsReadError = error instanceof Error ? error.message : String(error)
  }
  let shim: ChannelStatus['shim'] = 'unreadable'
  let shimReadError: string | undefined
  try {
    shim = shimStatusStrict(roots)
  } catch (error) {
    passedOver(error)
    shimReadError = error instanceof Error ? error.message : String(error)
  }
  let native: NativeCommandState = { state: 'none' }
  try {
    native = readNativeCommand(roots)
  } catch (error) {
    passedOver(error)
  }
  return {
    runningVersion: MACRO.VERSION,
    installedVersion: readCurrentVersion(roots),
    installedPointer: readCurrentVersionState(roots).state,
    previousVersion: readPreviousVersion(roots),
    versionsPresent,
    ...(versionsReadError !== undefined ? { versionsReadError } : {}),
    versionsDir: roots.versionsDir,
    shim,
    ...(shimReadError !== undefined ? { shimReadError } : {}),
    shimPath: roots.shimPath,
    native,
    runtime: runningRuntime(),
    channelRepo: slug,
    access: await checkChannelAccess(slug, parsePrivateVersion(installedVersionTruth(roots).version)),
  }
}

export const statusRuntimeLine = (status: Pick<ChannelStatus, 'runtime'>): string => runtimeLine(status.runtime)

export function statusStableCommandLine(status: Pick<ChannelStatus, 'shim' | 'shimPath' | 'shimReadError' | 'native'>): string {
  const scripts = status.shimReadError !== undefined ? `the launcher at ${status.shimPath} could not be read (${status.shimReadError})` : `${status.shimPath} (${status.shim})`
  switch (status.native.state) {
    case 'kept':
      return `${status.native.path} (managed) · beside it ${scripts}`
    case 'refused':
      return `${scripts} · ${status.native.path} is not kept: ${status.native.why}`
    case 'untried':
      return `${scripts} · ${status.native.path} is tried by the next Mercury window`
    case 'foreign':
      return `${scripts} · a mercury.exe that is not Mercury's stands in the folder (${status.native.path})`
    case 'none':
      return scripts
  }
}

async function livePayloadDirs(roots: LayoutRoots): Promise<string[]> {
  const live = [runningPayloadDir()]
  const daemon = await readDaemonState()
  if (daemon !== null && isProcessAlive(daemon.pid)) {
    if (typeof daemon.version === 'string' && daemon.version.length > 0) live.push(join(roots.versionsDir, daemon.version))
    if (typeof daemon.script === 'string' && daemon.script.length > 0) live.push(dirname(daemon.script))
  }
  live.push(...((await runningBundleDirs()) ?? listInstalledVersions(roots).map(version => join(roots.versionsDir, version))))
  return live
}

async function runningBundleDirs(): Promise<string[] | null> {
  try {
    const { readCockpitRegistrations, readMercuryProcesses } = await import('../../daemon/process-sweep/processSweepRun.js')
    const { bundleArgOf, bundleDirOf, processNamesMercury, tokenBinding } = await import('../../daemon/process-sweep/processSweep.js')
    const census = await readMercuryProcesses({ rpc: async () => ({ ok: false, code: 'ENOTSUP', error: 'the update reads command lines only' }) })
    const running = census.entries.filter(entry => !entry.state.startsWith('Z'))
    const dirs = running.flatMap(entry => {
      const bundle = bundleArgOf(entry.process.args)
      return bundle === null ? [] : [bundleDirOf(bundle)]
    })
    const listed = listProfiles()
    if (!listed.ok) throw new Error(listed.reason)
    for (const profile of listed.profiles) {
      for (const window of (await readCockpitRegistrations(profile.home)) ?? []) {
        if (typeof window.bundle !== 'string') continue
        const holder = running.find(entry => entry.process.pid === window.pid)
        if (holder === undefined || !processNamesMercury(holder.process.args) || tokenBinding(window.startToken, holder.startToken) === 'stranger') continue
        dirs.push(bundleDirOf(window.bundle))
      }
    }
    return dirs
  } catch (error) {
    logForDebugging(`update: the running Mercury windows could not be read (${String(error)}), so every installed version is kept this time; the next update prunes`)
    return null
  }
}


export type CheckOutcome =
  | {
      state: 'update-available'
      installed: string
      tag: string
      version: string
      assetName: string
      channelRepo: string
      road: ChannelRoadName
      assetUrl: string | null
      checksumUrl: string | null
      archiveSignature: ArchiveSignatureListing
    }
  | { state: 'current'; installed: string; channelRepo: string; road: ChannelRoadName }
  | { state: 'no-releases'; installed: string; channelRepo: string; road: ChannelRoadName }
  | { state: 'access-unavailable'; access: ChannelAccessRefusal }
  | { state: 'unsupported-platform'; note: string }
  | { state: 'malformed-release'; tag: string; note: string }
  | { state: 'invalid-installed-version'; installed: string }
  | { state: 'pointer-unreadable'; note: string }

export async function checkForUpdate(roots: LayoutRoots, progress: Progress): Promise<CheckOutcome> {
  progress('checking')
  const slug = channelRepoSlug()
  const pointer = readCurrentVersionState(roots)
  if (pointer.state === 'unreadable') return { state: 'pointer-unreadable', note: pointer.note }
  const installed = installedVersionTruth(roots)
  const installedParsed = parsePrivateVersion(installed.version)
  if (!installedParsed) return { state: 'invalid-installed-version', installed: installed.version }

  const listed = await listChannelReleases(slug, installedParsed)
  if (listed.state !== 'ok') return { state: 'access-unavailable', access: listed.access }
  const selection: ReleaseSelection = selectRelease(listed.releases, installedParsed, process.platform, process.arch)
  switch (selection.state) {
    case 'update-available':
      progress('release found', `${selection.tag} (installed: ${installed.version})`)
      return {
        state: 'update-available',
        installed: installed.version,
        tag: selection.tag,
        version: formatPrivateVersion(selection.version),
        assetName: selection.assetName,
        channelRepo: slug,
        road: listed.road,
        assetUrl: selection.assetUrl,
        checksumUrl: selection.checksumUrl,
        archiveSignature: selection.archiveSignature,
      }
    case 'current':
      progress('no update')
      return { state: 'current', installed: installed.version, channelRepo: slug, road: listed.road }
    case 'no-releases':
      progress('no update')
      return { state: 'no-releases', installed: installed.version, channelRepo: slug, road: listed.road }
    case 'unsupported-platform':
      return { state: 'unsupported-platform', note: selection.note }
    case 'malformed-release':
      return { state: 'malformed-release', tag: selection.tag, note: selection.note }
  }
}


const NOTHING_ACTIVATED_WORDS = 'nothing was activated — the active installation was not changed'

type UpdateStage =
  | 'lock'
  | 'download'
  | 'checksum'
  | 'archive-signature'
  | 'extract-tool-absent'
  | 'extract'
  | 'envelope'
  | 'payload'
  | 'verify'
  | 'staged-smoke'
  | 'staging'
  | 'pointer'
  | 'post-switch-smoke'

type StageRefusal = { stage: UpdateStage; reason: string; remedy: string; retryable?: boolean }

function stagingRefusal(failed: { note: string; retryable?: boolean }, rerun: string): StageRefusal {
  return {
    stage: 'staging',
    reason: `staging into the versions directory failed: ${failed.note}`,
    remedy: `${NOTHING_ACTIVATED_WORDS}; ${failed.retryable ? '' : 'free disk space and '}rerun \`${rerun}\``,
    retryable: failed.retryable,
  }
}

function pointerRefusal(error: unknown, rerun: string): StageRefusal {
  if (error instanceof PointerHeldError) {
    return {
      stage: 'pointer',
      reason: `pointer selection failed: ${error.message}`,
      remedy: `the active installation is unchanged; close the program that holds the version file open (often the PowerShell window this ran from), or run \`${rerun}\` once from Command Prompt`,
      retryable: true,
    }
  }
  return {
    stage: 'pointer',
    reason: `pointer selection failed: ${error instanceof Error ? error.message.slice(0, 200) : String(error)}`,
    remedy: `the active installation is unchanged; rerun \`${rerun}\``,
    retryable: true,
  }
}

type UpdateOutcome =
  | {
      state: 'updated'
      compileCache: Awaited<ReturnType<typeof prewarmInstalledBundle>>
      from: string
      to: string
      previousKept: boolean
      pruned: string[]
      left: string[]
      shim: ShimOutcome
      road: ChannelRoadName
      signature: SignatureVerdict['state']
      unsignedOverride: boolean
      receiptPath?: string
    }
  | { state: 'no-update'; check: CheckOutcome }
  | { state: 'refused'; stage: UpdateStage; reason: string; remedy: string; retryable?: boolean; road?: ChannelRoadName; signature?: SignatureVerdict['state']; unsignedOverride?: boolean; receiptPath?: string }
  | { state: 'restored'; stage: UpdateStage; reason: string; activeVersion: string; road?: ChannelRoadName; receiptPath?: string }

const SIGNATURE_REMEDY = `${NOTHING_ACTIVATED_WORDS}; require the Mercury release key in this build's compiled-in trusted roster (src/platform/update-channel/signingTrust.ts); download the official release again, and report an unexpected verdict through the repository's Security tab`

function signatureRefusal(verdict: SignatureVerdict, allowUnsigned: boolean): Extract<UpdateOutcome, { state: 'refused' }> | null {
  if (verdict.state === 'signed' || (verdict.state === 'unsigned' && allowUnsigned)) return null
  return {
    state: 'refused',
    stage: 'verify',
    signature: verdict.state,
    unsignedOverride: false,
    reason: `signature verdict ${verdict.state}: ${describeSignatureVerdict(verdict)}`,
    remedy: SIGNATURE_REMEDY,
  }
}

function archiveSignatureRefusal(
  check: Extract<CheckOutcome, { state: 'update-available' }>,
  staging: string,
  sha256: string,
  allowUnsigned: boolean,
  roster: TrustedSigningKey[],
): Extract<UpdateOutcome, { state: 'refused' }> | null {
  const signature = check.archiveSignature
  switch (signature.state) {
    case 'before-signing':
      return null
    case 'removed':
      if (allowUnsigned) return null
      return {
        state: 'refused',
        stage: 'archive-signature',
        reason: `release ${check.tag} carries no ${signature.name}, and every release from v${SIGNED_ARCHIVES_FIRST_VERSION} on carries one for each archive: it was removed after the release was published`,
        remedy: SIGNATURE_REMEDY,
      }
    case 'listed': {
      const signaturePath = join(staging, signature.name)
      if (!existsSync(signaturePath)) {
        return { state: 'refused', stage: 'download', reason: `download finished but ${signature.name} is absent`, remedy: 'rerun `mercury update`', retryable: true }
      }
      const verdict = verifyArchiveSignature(readFileSync(signaturePath, 'utf8'), check.assetName, sha256, roster)
      switch (verdict.state) {
        case 'signed':
          return null
        case 'unrecognized-key':
          return { state: 'refused', stage: 'archive-signature', reason: `${signature.name} is signed by key ${verdict.keyId}, which is not in this build's trusted roster`, remedy: SIGNATURE_REMEDY }
        case 'tampered':
        case 'malformed':
          return { state: 'refused', stage: 'archive-signature', reason: `${signature.name} does not vouch for the downloaded ${check.assetName}: ${verdict.note}`, remedy: SIGNATURE_REMEDY }
      }
    }
  }
}

const sha256File = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')

type ExtractOutcome = { state: 'ok' } | { state: 'refused'; reason: string } | { state: 'tool-absent'; note: string } | { state: 'failed'; note: string }

function resolveWindowsShell(): string | null {
  for (const exe of ['pwsh', 'powershell']) {
    try {
      execFileSync(exe, ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { windowsHide: true, stdio: 'pipe', timeout: 30_000, env: { ...subprocessEnv() } })
      return exe
    } catch (error) {
      passedOver(error)
    }
  }
  return null
}

function extractorEnv(shell: string, archivePath: string, destDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...subprocessEnv(), MERCURY_UPDATE_ARCHIVE: archivePath, MERCURY_UPDATE_DEST: destDir }
  if (shell === 'powershell') {
    for (const key of Object.keys(env)) {
      if (key.toUpperCase() === 'PSMODULEPATH') delete env[key]
    }
  }
  return env
}

async function extractArchive(archivePath: string, destDir: string, isWindows: boolean, ceilings: UpdateCeilings): Promise<ExtractOutcome> {
  const listed = await checkArchiveBeforeUnpack(archivePath, isWindows ? 'zip' : 'tar.gz', ceilings)
  if (listed.state === 'refused') return listed
  if (listed.state === 'unreadable') return { state: 'failed', note: listed.note }
  mkdirSync(destDir, { recursive: true })
  const unpacked = runUnpacker(archivePath, destDir, isWindows)
  if (unpacked.state !== 'ok') return unpacked
  const left = unpackedFolderRefusal(destDir, ceilings)
  return left === null ? unpacked : { state: 'refused', reason: left }
}

function runUnpacker(archivePath: string, destDir: string, isWindows: boolean): ExtractOutcome {
  if (isWindows) {
    const tar = join(hostEnv().SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
    const unpackedByTar = existsSync(tar) ? runExtractor(tar, ['-xf', archivePath, '-C', destDir], { ...subprocessEnv() }) : null
    if (unpackedByTar?.state === 'ok') return unpackedByTar
    const shell = resolveWindowsShell()
    if (!shell) {
      return unpackedByTar ?? { state: 'tool-absent', note: 'no PowerShell found (pwsh or powershell) to expand the archive — install PowerShell 7' }
    }
    return runExtractor(
      shell,
      ['-NoProfile', '-NonInteractive', '-Command', "$ProgressPreference = 'SilentlyContinue'; Expand-Archive -LiteralPath $env:MERCURY_UPDATE_ARCHIVE -DestinationPath $env:MERCURY_UPDATE_DEST -Force"],
      extractorEnv(shell, archivePath, destDir),
    )
  }
  return runExtractor('tar', ['-xzf', archivePath, '-C', destDir], { ...subprocessEnv() })
}

function runExtractor(file: string, args: string[], env: NodeJS.ProcessEnv): ExtractOutcome {
  try {
    execFileSync(file, args, { windowsHide: true, stdio: 'pipe', timeout: 300_000, env })
    return { state: 'ok' }
  } catch (e) {
    return { state: 'failed', note: e instanceof Error ? e.message.slice(0, 200) : String(e) }
  }
}

function writeUpdateReceipt(roots: LayoutRoots, startedAt: string, outcome: UpdateOutcome | InstallVerbOutcome, operation: 'update' | 'install', allowUnsigned: boolean): string | null {
  try {
    mkdirSync(roots.versionsDir, { recursive: true })
    const path = join(roots.versionsDir, `last-${operation}.json`)
    writeFileSync(
      path,
      JSON.stringify(
        {
          schema: 1,
          txn: `${process.pid}-${startedAt}`,
          startedAt,
          finishedAt: new Date().toISOString(),
          outcome: outcome.state,
          operation,
          allowUnsigned,
          stage: 'stage' in outcome ? outcome.stage : outcome.state === 'updated' || outcome.state === 'installed' ? 'complete' : undefined,
          ...('road' in outcome && outcome.road !== undefined ? { road: outcome.road } : {}),
          ...('signature' in outcome && outcome.signature !== undefined ? { signature: outcome.signature, unsignedOverride: outcome.unsignedOverride === true } : {}),
          ...(outcome.state === 'updated' ? { from: outcome.from, to: outcome.to, compileCache: outcome.compileCache } : {}),
          ...(outcome.state === 'installed' ? { version: outcome.version, activated: outcome.activated, compileCache: outcome.compileCache } : {}),
          ...(outcome.state === 'refused' ? { reason: outcome.reason, retryable: 'retryable' in outcome && outcome.retryable === true } : {}),
          ...(outcome.state === 'restored' ? { reason: outcome.reason, activeVersion: outcome.activeVersion } : {}),
        },
        null,
        1,
      ) + '\n',
    )
    return path
  } catch (error) {
    passedOver(error)
    return null
  }
}

export async function performUpdate(roots: LayoutRoots, progress: Progress, opts: { allowUnsigned?: boolean; ceilings?: UpdateCeilings; roster?: TrustedSigningKey[] } = {}): Promise<UpdateOutcome> {
  const startedAt = new Date().toISOString()
  const allowUnsigned = opts.allowUnsigned === true
  const outcome = await performUpdateTransaction(roots, progress, allowUnsigned, opts.ceilings ?? updateCeilings(), opts.roster ?? trustedSigningKeys())
  if (outcome.state === 'no-update') return outcome
  const receiptPath = writeUpdateReceipt(roots, startedAt, outcome, 'update', allowUnsigned)
  return receiptPath ? { ...outcome, receiptPath } : outcome
}

async function performUpdateTransaction(roots: LayoutRoots, progress: Progress, allowUnsigned: boolean, ceilings: UpdateCeilings, roster: TrustedSigningKey[]): Promise<UpdateOutcome> {
  const check = await checkForUpdate(roots, progress)
  if (check.state !== 'update-available') return { state: 'no-update', check }
  const outcome = await acquireAndActivate(roots, progress, check, allowUnsigned, ceilings, roster)
  return outcome.state === 'refused' || outcome.state === 'restored' ? { ...outcome, road: check.road } : outcome
}

function tryAcquireUpdateLock(roots: LayoutRoots): ReturnType<typeof acquireUpdateLock> | { state: 'error'; note: string } {
  try {
    return acquireUpdateLock(roots)
  } catch (e) {
    return { state: 'error', note: e instanceof Error ? e.message.slice(0, 200) : String(e) }
  }
}

async function pruneAfterActivation(roots: LayoutRoots): Promise<{ removed: string[]; left: string[] }> {
  try {
    return pruneSupersededVersions(roots, await livePayloadDirs(roots))
  } catch (error) {
    logForDebugging(`update: pruning older versions skipped (${String(error)})`)
    return { removed: [], left: [] }
  }
}

async function acquireAndActivate(
  roots: LayoutRoots,
  progress: Progress,
  check: Extract<CheckOutcome, { state: 'update-available' }>,
  allowUnsigned: boolean,
  ceilings: UpdateCeilings,
  roster: TrustedSigningKey[],
): Promise<UpdateOutcome> {
  const lock = tryAcquireUpdateLock(roots)
  if (lock.state === 'error') {
    return {
      state: 'refused',
      stage: 'lock',
      reason: lock.note,
      remedy: NOTHING_ACTIVATED_WORDS,
    }
  }
  if (lock.state === 'held') {
    return {
      state: 'refused',
      stage: 'lock',
      reason: `another update is already running${lock.byPid ? ` (pid ${lock.byPid})` : ''}`,
      remedy: 'wait for it to finish; if it crashed, remove <versions>/.update.lock and retry',
    }
  }
  const staging = join(roots.versionsDir, `.download-${process.pid}`)
  try {
    sweepUpdaterResidue(roots)
    rmSync(staging, { recursive: true, force: true })
    mkdirSync(staging, { recursive: true })

    progress('downloading', `${check.assetName} + ${CHECKSUM_MANIFEST_NAME} from ${check.tag} (${check.road === 'gh' ? 'through gh' : 'anonymously'})`)
    const dl = await downloadChannelAssets(
      check.road,
      check.channelRepo,
      check.tag,
      [
        { name: check.assetName, url: check.assetUrl, maxBytes: ceilings.archiveBytes },
        { name: CHECKSUM_MANIFEST_NAME, url: check.checksumUrl, maxBytes: ceilings.checksumManifestBytes },
        ...(check.archiveSignature.state === 'listed' ? [{ name: check.archiveSignature.name, url: check.archiveSignature.url, maxBytes: ceilings.checksumManifestBytes }] : []),
      ],
      staging,
    )
    if (dl.state !== 'ok') return { state: 'refused', stage: 'download', reason: dl.note, remedy: dl.remedy, retryable: true }

    progress('verifying')
    const archivePath = join(staging, check.assetName)
    const sumsPath = join(staging, CHECKSUM_MANIFEST_NAME)
    if (!existsSync(archivePath))
      return { state: 'refused', stage: 'download', reason: `download finished but ${check.assetName} is absent`, remedy: 'rerun `mercury update`', retryable: true }
    if (!existsSync(sumsPath))
      return { state: 'refused', stage: 'download', reason: `download finished but ${CHECKSUM_MANIFEST_NAME} is absent`, remedy: 'rerun `mercury update`', retryable: true }
    const looked = lookupChecksum(readFileSync(sumsPath, 'utf8'), check.assetName)
    if (looked.state !== 'ok') {
      return {
        state: 'refused',
        stage: 'checksum',
        reason:
          looked.state === 'missing-entry'
            ? `${CHECKSUM_MANIFEST_NAME} has no entry for ${check.assetName}`
            : looked.state === 'duplicate-entry'
              ? `${CHECKSUM_MANIFEST_NAME} lists ${check.assetName} ${looked.count} times`
              : `checksum manifest malformed: ${looked.note}`,
        remedy: `the release publication is inconsistent — report it; ${NOTHING_ACTIVATED_WORDS}`,
      }
    }
    const actual = sha256File(archivePath)
    if (actual !== looked.sha256) {
      return {
        state: 'refused',
        stage: 'checksum',
        reason: `SHA-256 mismatch for ${check.assetName} (expected ${looked.sha256.slice(0, 12)}…, got ${actual.slice(0, 12)}…)`,
        remedy: `the downloaded bytes do not match the release manifest — rerun \`mercury update\`; ${NOTHING_ACTIVATED_WORDS}`,
        retryable: true,
      }
    }
    const unvouched = archiveSignatureRefusal(check, staging, actual, allowUnsigned, roster)
    if (unvouched) return unvouched

    const extracted = join(staging, 'extracted')
    const extraction = await extractArchive(archivePath, extracted, roots.isWindows, ceilings)
    if (extraction.state === 'refused') {
      return { state: 'refused', stage: 'envelope', reason: extraction.reason, remedy: `report the release as malformed; ${NOTHING_ACTIVATED_WORDS}` }
    }
    if (extraction.state === 'tool-absent') {
      return { state: 'refused', stage: 'extract-tool-absent', reason: extraction.note, remedy: 'install PowerShell 7 (pwsh) and rerun `mercury update`' }
    }
    if (extraction.state === 'failed') {
      return {
        state: 'refused',
        stage: 'extract',
        reason: `archive extraction failed: ${extraction.note}`,
        remedy: 'rerun `mercury update` — the download may have been interrupted',
        retryable: true,
      }
    }
    const layout = judgeExtractedLayout(
      readdirSync(extracted),
      existsSync(join(extracted, PAYLOAD_ROOT)) ? readdirSync(join(extracted, PAYLOAD_ROOT)) : [],
    )
    if (layout.state !== 'ok') {
      return { state: 'refused', stage: 'envelope', reason: `unexpected archive layout: ${layout.note}`, remedy: `report the release as malformed; ${NOTHING_ACTIVATED_WORDS}` }
    }
    const payloadDir = join(extracted, PAYLOAD_ROOT)
    const payload = validatePayloadDir(payloadDir)
    if (payload.state !== 'ok') {
      return { state: 'refused', stage: 'payload', reason: `payload incomplete: ${payload.note}`, remedy: `report the release as malformed; ${NOTHING_ACTIVATED_WORDS}` }
    }
    if (payload.version !== check.version) {
      return {
        state: 'refused',
        stage: 'payload',
        reason: `embedded version ${payload.version} does not equal the selected release ${check.version}`,
        remedy: `report the release as malformed; ${NOTHING_ACTIVATED_WORDS}`,
      }
    }
    const provenance = verifyPayloadDir(payloadDir, { depth: 'deep', roster })
    const refusal = signatureRefusal(provenance.verdict, allowUnsigned)
    if (refusal) return refusal
    const unsignedOverride = allowUnsigned && (provenance.verdict.state === 'unsigned' || check.archiveSignature.state === 'removed')

    progress('staging')
    const staged = smokeVersion(payloadDir, check.version, payload.bundle)
    if (staged.state !== 'ok') {
      return { state: 'refused', stage: 'staged-smoke', reason: `staged smoke failed: ${staged.note}`, remedy: `${NOTHING_ACTIVATED_WORDS}; report this build` }
    }
    const installed = installPayload(roots, payloadDir, check.version)
    if (installed.state === 'failed') return { state: 'refused', ...stagingRefusal(installed, 'mercury update') }

    const compileCache = await prewarmInstalledBundle(installed.versionDir, payload.bundle)
    progress('activating', check.version)
    const from = check.installed
    let switched: ReturnType<typeof switchCurrent>
    try {
      switched = switchCurrent(roots, check.version)
    } catch (e) {
      return { state: 'refused', ...pointerRefusal(e, 'mercury update') }
    }
    const previous = switched.previous
    const post = smokeVersion(join(roots.versionsDir, check.version), check.version, payload.bundle)
    if (post.state !== 'ok') {
      restoreCurrent(roots, switched)
      progress('restored previous version', previous ?? '(none)')
      return {
        state: 'restored',
        stage: 'post-switch-smoke',
        reason: `post-switch smoke failed: ${post.note}`,
        activeVersion: previous ?? from,
      }
    }
    const { shim } = await settleShimSet(roots, { lock: 'held', beforeRetire: () => refreshProfileCommands(roots) })
    const { removed: pruned, left } = await pruneAfterActivation(roots)
    progress('complete', check.version)
    return {
      state: 'updated',
      compileCache,
      from,
      to: check.version,
      previousKept: previous !== null && versionDirIntact(roots, previous),
      pruned,
      left,
      shim,
      road: check.road,
      signature: provenance.verdict.state,
      unsignedOverride,
    }
  } finally {
    try {
      rmSync(staging, { recursive: true, force: true })
    } catch (sweepError) {
      logForDebugging(`update: staging sweep failed (ignored — the verdict stands): ${String(sweepError)}`)
    }
    releaseUpdateLock(roots)
  }
}


type RollbackOutcome =
  | { state: 'rolled-back'; from: string | null; to: string }
  | { state: 'refused'; reason: string; remedy: string }

export async function performRollback(roots: LayoutRoots, progress: Progress): Promise<RollbackOutcome> {
  const lock = tryAcquireUpdateLock(roots)
  if (lock.state === 'error') {
    return {
      state: 'refused',
      reason: lock.note,
      remedy: 'the active version was left unchanged',
    }
  }
  if (lock.state === 'held') {
    return {
      state: 'refused',
      reason: `another update is already running${lock.byPid ? ` (pid ${lock.byPid})` : ''}`,
      remedy: 'wait for it to finish; if it crashed, remove <versions>/.update.lock and retry',
    }
  }
  try {
    const current = readCurrentVersion(roots)
    const previous = readPreviousVersion(roots)
    if (!previous) {
      return {
        state: 'refused',
        reason: 'no previous installed version is recorded for this managed install',
        remedy: 'nothing to roll back to — install an older release archive explicitly if you need one',
      }
    }
    if (!versionDirIntact(roots, previous)) {
      return {
        state: 'refused',
        reason: `the previous version ${previous} is no longer intact under ${roots.versionsDir}`,
        remedy: 'download and install that release archive again if you need it',
      }
    }
    progress('activating', previous)
    const prevDir = join(roots.versionsDir, previous)
    const prevCheck = validatePayloadDir(prevDir)
    const smoke = smokeVersion(prevDir, previous, prevCheck.state === 'ok' ? prevCheck.bundle : undefined)
    if (smoke.state !== 'ok') {
      return { state: 'refused', reason: `the previous version fails its start smoke: ${smoke.note}`, remedy: 'the active version was left unchanged' }
    }
    try {
      switchCurrent(roots, previous)
    } catch (e) {
      const { reason, remedy } = pointerRefusal(e, 'mercury update --rollback')
      return { state: 'refused', reason, remedy }
    }
    progress('complete', previous)
    return { state: 'rolled-back', from: current, to: previous }
  } finally {
    releaseUpdateLock(roots)
  }
}


type InstallVerbOutcome =
  | {
      state: 'installed'
      compileCache: Awaited<ReturnType<typeof prewarmInstalledBundle>>
      version: string
      versionDir: string
      changed: boolean
      activated: boolean
      pruned: string[]
      left: string[]
      shim: SettledShimSet['shim']
      native: NativeCommandState
      binDirOnPath: boolean
      path: PathEntryOutcome
      signature: SignatureVerdict['state']
      unsignedOverride: boolean
      receiptPath?: string
    }
  | { state: 'refused'; stage?: UpdateStage; reason: string; remedy: string; retryable?: boolean; signature?: SignatureVerdict['state']; unsignedOverride?: boolean; receiptPath?: string }
  | { state: 'dry-run'; version: string | null; wouldInstallTo: string; shimPath: string; nativePath?: string; runtime: string; note: string; path: PathEntryOutcome }

export const pathEntryIo = (): PathEntryIo => realPathEntryIo({ powershell: resolveWindowsShell })

export function describeInstall(roots: LayoutRoots): InstallVerbOutcome {
  const payloadDir = runningPayloadDir()
  const payload = validatePayloadDir(payloadDir)
  return {
    state: 'dry-run',
    version: payload.state === 'ok' ? payload.version : null,
    wouldInstallTo: join(roots.versionsDir, payload.state === 'ok' ? payload.version : '<version>'),
    shimPath: roots.shimPath,
    ...(roots.isWindows ? { nativePath: nativeCommandPath(roots) } : {}),
    runtime: payloadRuntimeLine(payloadDir),
    note:
      payload.state === 'ok'
        ? 'no changes made (dry run); configuration and sessions are never touched'
        : `refusal expected: ${payload.note}`,
    path: planBinDirOnPath(roots, pathEntryIo()),
  }
}

export async function performInstall(roots: LayoutRoots, progress: Progress, opts: { force?: boolean; allowUnsigned?: boolean } = {}): Promise<InstallVerbOutcome> {
  const startedAt = new Date().toISOString()
  const outcome = await performInstallTransaction(roots, progress, opts)
  const receiptPath = writeUpdateReceipt(roots, startedAt, outcome, 'install', opts.allowUnsigned === true)
  return receiptPath ? { ...outcome, receiptPath } : outcome
}

async function performInstallTransaction(roots: LayoutRoots, progress: Progress, opts: { force?: boolean; allowUnsigned?: boolean }): Promise<Exclude<InstallVerbOutcome, { state: 'dry-run' }>> {
  const payloadDir = runningPayloadDir()
  const payload = validatePayloadDir(payloadDir)
  if (payload.state !== 'ok') {
    return {
      state: 'refused',
      reason: payload.note,
      remedy: 'run `mercury install` from the mercury/ directory of an extracted release archive (its own launcher)',
    }
  }
  const lock = tryAcquireUpdateLock(roots)
  if (lock.state === 'error') {
    return {
      state: 'refused',
      stage: 'lock',
      reason: lock.note,
      remedy: NOTHING_ACTIVATED_WORDS,
    }
  }
  if (lock.state === 'held') {
    return {
      state: 'refused',
      reason: `another install/update is already running${lock.byPid ? ` (pid ${lock.byPid})` : ''}`,
      remedy: 'wait for it to finish; if it crashed, remove <versions>/.update.lock and retry',
    }
  }
  try {
    const provenance = verifyPayloadDir(payloadDir, { depth: 'deep' })
    const allowUnsigned = opts.allowUnsigned === true
    const refusal = signatureRefusal(provenance.verdict, allowUnsigned)
    if (refusal) return refusal
    const unsignedOverride = provenance.verdict.state === 'unsigned' && allowUnsigned
    sweepUpdaterResidue(roots)
    const staged = smokeVersion(payloadDir, payload.version, payload.bundle)
    if (staged.state !== 'ok') {
      return { state: 'refused', reason: `staged smoke failed: ${staged.note}`, remedy: 're-extract the archive and rerun `mercury install`' }
    }
    const installed = installPayload(roots, payloadDir, payload.version, () => progress('staging', payload.version))
    if (installed.state === 'failed') return { state: 'refused', ...stagingRefusal(installed, 'mercury install') }
    const before = readCurrentVersion(roots)
    const pointerMoves = before !== payload.version
    const compileCache = await prewarmInstalledBundle(installed.versionDir, payload.bundle)
    if (pointerMoves) progress('activating', payload.version)
    let switched: ReturnType<typeof switchCurrent>
    try {
      switched = switchCurrent(roots, payload.version)
    } catch (e) {
      return { state: 'refused', ...pointerRefusal(e, 'mercury install') }
    }
    const post = smokeVersion(join(roots.versionsDir, payload.version), payload.version, payload.bundle)
    if (post.state !== 'ok') {
      restoreCurrent(roots, switched)
      return { state: 'refused', reason: `post-activation smoke failed: ${post.note}`, remedy: 'the previous pointer was restored' }
    }
    const { shim, native } = await settleShimSet(roots, { lock: 'held', force: opts.force, beforeRetire: () => refreshProfileCommands(roots) })
    const { removed: pruned, left } = await pruneAfterActivation(roots)
    const binDirOnPath = (hostEnv().PATH ?? '')
      .split(roots.isWindows ? ';' : ':')
      .some(p => pathEntryEquals(p, roots.binDir, roots.isWindows))
    const io = pathEntryIo()
    const path: PathEntryOutcome =
      shim.state === 'refused-foreign'
        ? { state: 'refused', dir: roots.binDir, reason: 'the stable command was not written', line: manualPathLine(roots, io) }
        : ensureBinDirOnPath(roots, io)
    progress('complete', installed.changed || pointerMoves ? payload.version : `${payload.version} (already present — no bytes changed)`)
    return {
      state: 'installed',
      compileCache,
      version: payload.version,
      versionDir: installed.versionDir,
      changed: installed.changed,
      activated: true,
      pruned,
      left,
      shim,
      native,
      binDirOnPath,
      path,
      signature: provenance.verdict.state,
      unsignedOverride,
    }
  } finally {
    releaseUpdateLock(roots)
  }
}
