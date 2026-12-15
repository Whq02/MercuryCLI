import { constants as fsConstants, lstatSync, statSync, type Stats } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { sleep } from '../async/sleep.js'
import { hostEnv } from '../environment/hostEnv.js'
import { getPlatform, type Platform } from '../environment/platform.js'

type PathEntryKind = 'absent' | 'directory' | 'other'

export function pathEntryKindSync(target: string): PathEntryKind {
  try {
    return lstatSync(target).isDirectory() ? 'directory' : 'other'
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent'
    throw error
  }
}

export function isDirAbsentOnRmdirError(
  error: unknown,
  priorKind: PathEntryKind,
): boolean {
  const platform: NodeJS.Platform = process.platform
  if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') return false
  if (platform === 'win32') return priorKind !== 'other'
  return true
}

export function posixFileModesApply(): boolean {
  const platform: NodeJS.Platform = process.platform
  return platform !== 'win32'
}

export function isPrivateFileMode(
  mode: number,
): boolean {
  const forbiddenMask: number = 0o077
  const platform: NodeJS.Platform = process.platform
  if (platform === 'win32') return true
  return (mode & forbiddenMask) === 0
}

export function readExposedFileModeSync(
  file: string,
): number | null {
  const forbiddenMask: number = 0o077
  const platform: NodeJS.Platform = process.platform
  if (platform === 'win32') return null
  const mode = statSync(file).mode & 0o777
  return (mode & forbiddenMask) !== 0 ? mode : null
}

export function isOwnedPrivateEntry(
  stats: Pick<Stats, 'mode' | 'uid'>,
): boolean {
  const platform: NodeJS.Platform = process.platform
  if (platform === 'win32') return true
  return (stats.mode & 0o077) === 0 && stats.uid === process.getuid?.()
}

export function exclusiveCreateNoFollowFlags(
  platform: NodeJS.Platform = process.platform,
): string | number {
  if (platform === 'win32') return 'wx'
  return fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0)
}

export function appendNoFollowFlags(
  win32Flag: 'a' | 'w' = 'a',
  platform: Platform = getPlatform(),
): string | number {
  if (platform === 'windows') return win32Flag
  return fsConstants.O_WRONLY | fsConstants.O_APPEND | fsConstants.O_CREAT | (fsConstants.O_NOFOLLOW ?? 0)
}

export function symlinksMayRequirePrivilege(
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform === 'win32'
}

export function symlinkDeniedByPrivilege(
  error: unknown,
): boolean {
  const platform: NodeJS.Platform = process.platform
  const code = (error as NodeJS.ErrnoException | null)?.code
  return symlinksMayRequirePrivilege(platform) && (code === 'EPERM' || code === 'EACCES')
}

export const HELD_FILE_RETRY_DELAYS_MS: readonly number[] = [50, 100, 200]

export const HELD_FILE_PATIENT_RETRY_DELAYS_MS: readonly number[] = [50, 100, 200, 400, 800, 1600]

export function isHeldFileErrnoCode(code: string | undefined): boolean {
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES'
}

const DIR_FSYNC_UNSUPPORTED_CODES = new Set([
  'EISDIR',
  'EPERM',
  'EACCES',
  'EINVAL',
  'ENOTSUP',
  'EBADF',
])

export function heldFileRetriesApply(
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform === 'win32'
}

export function isTransientHeldFileCode(
  code: string | undefined,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return heldFileRetriesApply(platform) && isHeldFileErrnoCode(code)
}

export function heldFileRetryDelayMs(
  code: string | undefined,
  attempt: number,
  platform: NodeJS.Platform = process.platform,
  ladder: readonly number[] = HELD_FILE_RETRY_DELAYS_MS,
): number | null {
  if (!isTransientHeldFileCode(code, platform)) return null
  if (attempt < 1 || attempt > ladder.length) return null
  return ladder[attempt - 1]!
}

export async function rideOutHeldFile<T>(
  attempt: () => T | Promise<T>,
  isHeld: (error: unknown) => boolean,
  initialFailure?: { error: unknown },
): Promise<T> {
  let last: unknown
  if (initialFailure !== undefined) {
    last = initialFailure.error
  } else {
    try {
      return await attempt()
    } catch (error) {
      if (!isHeld(error)) throw error
      last = error
    }
  }
  for (const wait of HELD_FILE_PATIENT_RETRY_DELAYS_MS.slice(HELD_FILE_RETRY_DELAYS_MS.length)) {
    await sleep(wait)
    try {
      return await attempt()
    } catch (error) {
      if (!isHeld(error)) throw error
      last = error
    }
  }
  throw last
}

export function dirFsyncErrorIsFatal(
  error: unknown,
): boolean {
  const platform: NodeJS.Platform = process.platform
  if (platform === 'win32') return false
  const code = (error as { code?: string } | null)?.code
  return code === undefined || !DIR_FSYNC_UNSUPPORTED_CODES.has(code)
}

export function localIpcDoorKind(
  platform: NodeJS.Platform = process.platform,
): 'named-pipe' | 'unix-socket' {
  return platform === 'win32' ? 'named-pipe' : 'unix-socket'
}

export function userHomeDir(): string {
  const env: NodeJS.ProcessEnv = hostEnv()
  const platform: NodeJS.Platform = process.platform
  return platform === 'win32' ? homedir() : env.HOME?.trim() || homedir()
}

export function envUserHomeDir(): string {
  const env: NodeJS.ProcessEnv = hostEnv()
  const platform: NodeJS.Platform = process.platform
  const named = platform === 'win32' ? env.USERPROFILE : env.HOME
  return named !== undefined && named !== '' ? named : homedir()
}

export function mountedVolumeRoots(): readonly string[] {
  const platform: NodeJS.Platform = process.platform
  return platform === 'win32' ? [] : ['/Volumes', '/mnt']
}

export function userConfigRoot(
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === 'win32') return join(home, 'AppData', 'Roaming')
  if (platform === 'darwin') return join(home, 'Library', 'Application Support')
  return join(home, '.config')
}

export function xdgAndRoamingConfigRoots(): string[] {
  const env: NodeJS.ProcessEnv = hostEnv()
  const home: string = homedir()
  const platform: NodeJS.Platform = process.platform
  const roots = [env.XDG_CONFIG_HOME || join(home, '.config')]
  if (platform === 'win32' && env.APPDATA) roots.push(env.APPDATA)
  return roots
}

export function platformTempRoots(
  includePrivateTmp: boolean = false,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (platform === 'win32') return [tmpdir()]
  return includePrivateTmp ? [tmpdir(), '/tmp', '/private/tmp'] : [tmpdir(), '/tmp']
}

export function mercuryTempDirName(): string {
  const platform: Platform = getPlatform()
  if (platform === 'windows') return 'mercury'
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0
  return `mercury-${uid}`
}

export function defaultMercuryTempBase(): string {
  const platform: Platform = getPlatform()
  return platform === 'windows' ? tmpdir() : '/tmp'
}

export function boundedProjectTempName(
  sanitized: string,
  shortHash: string,
  bound: number = 48,
  platform: Platform = getPlatform(),
): string {
  if (platform !== 'windows' || sanitized.length <= bound) return sanitized
  return `${sanitized.slice(9 - bound)}-${shortHash}`
}

export function canonicalHomePathSpelling(
  raw: string,
  platform: string = process.platform,
): string {
  let s = raw.normalize('NFC')
  if (platform === 'win32') {
    s = s.replace(/\//g, '\\').replace(/^([a-z]):/, (_, letter: string) => `${letter.toUpperCase()}:`)
  }
  const bareRoot = platform === 'win32' ? /^(?:[A-Za-z]:\\|\\\\[^\\]+\\[^\\]+\\?)$/ : /^\/$/
  if (bareRoot.test(s)) return s
  s = s.replace(platform === 'win32' ? /[\\/]+$/ : /\/+$/, '')
  return s.length === 0 ? raw.normalize('NFC') : s
}
