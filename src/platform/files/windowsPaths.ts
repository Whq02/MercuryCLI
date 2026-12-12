import { spawnSync } from 'node:child_process'
import { flagEnv } from '../substrate/flagRegistry.js'
import { subprocessEnv } from '../processes/subprocessEnv.js'
import { writeSync } from 'node:fs'
import { resolve, sep, win32 as pathWin32 } from 'node:path'
import { hostEnv } from '../environment/hostEnv.js'
import { releaseLauncherAltHoldNow } from '../../screen/renderer/launcherAltHold.js'

import { logForDebugging } from '../logs/debugLog.js'
import { memoizeWithLRU } from '../async/memoize.js'
import { passedOver } from '../errors/passedOver.js'
import {
  pathExists,
  posixToWin32Path,
  stripExtendedLengthPrefixForPlatform,
  win32ToPosixPath,
} from '../host-os/paths.js'


const CLASSIC_GIT_PATHS = [
  'C:\\Program Files\\Git\\cmd\\git.exe',
  'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
] as const

const CLASSIC_BASH_PATHS = [
  'C:\\Program Files\\Git\\bin\\bash.exe',
  'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
] as const

function whereGit(): string {
  try {
    const result = spawnSync('where.exe', ['git'], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
      env: subprocessEnv(),
    })
    if (result.status === 0 && !result.error && typeof result.stdout === 'string') return result.stdout
  } catch (error) {
    passedOver(error)
  }
  return ''
}

function gitPaths(output: string, exists: (file: string) => boolean): string[] {
  const candidates: string[] = []
  const resolvedCwd = resolve(process.cwd()).toLowerCase()
  const cwdPrefix = resolvedCwd.endsWith(sep) ? resolvedCwd : `${resolvedCwd}${sep}`
  for (const line of output.split(/\r?\n/)) {
    const entry = line.trim()
    if (entry === '') continue
    const resolvedEntry = resolve(entry).toLowerCase()
    if (resolvedEntry === resolvedCwd || resolvedEntry.startsWith(cwdPrefix)) {
      logForDebugging(`windowsPaths: skipping git ${entry} (inside the working directory)`)
      continue
    }
    candidates.push(entry)
  }
  return [...candidates, ...CLASSIC_GIT_PATHS.filter(exists)]
}

const GIT_TOOLCHAIN_FOLDERS: ReadonlySet<string> = new Set(['mingw64', 'mingw32', 'ucrt64', 'clang64', 'clangarm64', 'usr'])

function gitBashCandidatePaths(gitPaths: string[]): string[] {
  const candidates: string[] = []
  const seen = new Set<string>()
  const add = (candidate: string): void => {
    const key = candidate.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    candidates.push(candidate)
  }

  for (const gitPath of gitPaths) {
    const gitDir = pathWin32.dirname(gitPath)
    const parentDir = pathWin32.dirname(gitDir)
    add(pathWin32.join(parentDir, 'bin', 'bash.exe'))
    if (
      pathWin32.basename(gitDir).toLowerCase() === 'bin' &&
      GIT_TOOLCHAIN_FOLDERS.has(pathWin32.basename(parentDir).toLowerCase())
    ) {
      add(pathWin32.join(pathWin32.dirname(parentDir), 'bin', 'bash.exe'))
    }
  }

  for (const fallback of CLASSIC_BASH_PATHS) {
    add(fallback)
  }

  return candidates
}

export type GitBashLocation = { path: string } | { absent: true }

export const GIT_BASH_REMEDY =
  'Mercury found no bash for the Bash tool on this Windows machine. Download Git for Windows from https://git-scm.com/downloads/win, ' +
  'set MERCURY_GIT_BASH_PATH=<path to bash.exe> ' +
  '(for example C:\\Program Files\\Git\\bin\\bash.exe) if one is already installed, or turn the shell engine on.'

export function gitBashDiscovery({ search = whereGit, exists = pathExists } = {}) {
  function namedGitBash(): string | undefined {
    const named = flagEnv('MERCURY_GIT_BASH_PATH')?.trim().replace(/^"(.*)"$/, '$1').trim()
    return named !== undefined && named !== '' && !exists(named) && exists(`${named}.exe`) ? `${named}.exe` : named
  }

  const installedGitBashes = memoizeWithLRU(
    (): readonly string[] => gitBashCandidatePaths(gitPaths(search(), exists)).filter(exists),
    () => {
      const env = hostEnv()
      return JSON.stringify([process.cwd(), env.PATH ?? env.Path, env.PATHEXT])
    },
    1,
  )

  function locateGitBash(): GitBashLocation {
    const override = namedGitBash()
    if (override !== undefined && override !== '') {
      if (exists(override)) return { path: override }
      releaseLauncherAltHoldNow()
      try {
        writeSync(2, `Error: unable to find MERCURY_GIT_BASH_PATH at ${override} — the path does not exist.\n`)
      } catch (error) {
        passedOver(error)
      }
      process.exit(1)
    }
    const first = installedGitBashes()[0]
    return first === undefined ? { absent: true } : { path: first }
  }

  function pinnedGitBash(): string | null {
    const override = namedGitBash()
    return override !== undefined && override !== '' && exists(override) ? override : null
  }

  return { locateGitBash, installedGitBashes, pinnedGitBash }
}

export const { locateGitBash, installedGitBashes, pinnedGitBash } = gitBashDiscovery()

export const windowsPathToPosixPath = memoizeWithLRU(
  win32ToPosixPath,
  windowsPath => windowsPath,
  500,
)

export const WINDOWS_STARTS_A_PROGRAM_IN = 258

export function folderWindowsStartsIn(folder: string): string {
  let above = folder
  while (above.length > WINDOWS_STARTS_A_PROGRAM_IN && pathWin32.dirname(above) !== above) above = pathWin32.dirname(above)
  return above
}

export function stripExtendedLengthPrefix(path: string): string {
  return stripExtendedLengthPrefixForPlatform(path, 'win32')
}

export const posixPathToWindowsPath = memoizeWithLRU(
  posixToWin32Path,
  posixPath => posixPath,
  500,
)
