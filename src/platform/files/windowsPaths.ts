import { isExecutableFile, pathLookupExtensions, programSearchDirs } from '../host-os/programs.js'
import { flagEnv } from '../substrate/flagRegistry.js'
import { subprocessEnv } from '../processes/subprocessEnv.js'
import { writeSync } from 'node:fs'
import { resolve, sep, win32 as pathWin32 } from 'node:path'
import once from 'lodash-es/once.js'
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

function gitOnPath(env: NodeJS.ProcessEnv): string[] {
  const found: string[] = []
  const suffixes = pathLookupExtensions(env, 'win32')
  for (const dir of new Set(programSearchDirs(env.PATH ?? env.Path ?? '', 'win32'))) {
    for (const suffix of suffixes) {
      const file = resolve(dir, `git${suffix}`)
      if (!pathExists(file) || !isExecutableFile(file, 'win32')) continue
      found.push(file)
      break
    }
  }
  return found
}

function gitPaths(found: string[], exists: (file: string) => boolean): string[] {
  const candidates: string[] = []
  const resolvedCwd = resolve(process.cwd()).toLowerCase()
  const cwdPrefix = resolvedCwd.endsWith(sep) ? resolvedCwd : `${resolvedCwd}${sep}`
  for (const entry of found) {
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

export function gitBashDiscovery({ search = gitOnPath, exists = pathExists } = {}) {
  const pin = once(() => {
    const named = flagEnv('MERCURY_GIT_BASH_PATH')?.trim().replace(/^"(.*)"$/, '$1').trim()
    if (!named) return { path: null }
    if (exists(named)) return { path: named }
    if (exists(`${named}.exe`)) return { path: `${named}.exe` }
    return { path: null, missing: named }
  })

  const discover = memoizeWithLRU(
    (env: NodeJS.ProcessEnv): readonly string[] => gitBashCandidatePaths(gitPaths(search(env), exists)).filter(exists),
    (env: NodeJS.ProcessEnv) => JSON.stringify([process.cwd(), env.PATH ?? env.Path, env.PATHEXT]),
    1,
  )
  const installedGitBashes = (): readonly string[] => discover(subprocessEnv())
  const pinnedGitBash = (): string | null => pin().path

  function locateGitBash(): GitBashLocation {
    const first = pinnedGitBash() ?? installedGitBashes()[0]
    return first === undefined ? { absent: true } : { path: first }
  }

  return { locateGitBash, installedGitBashes, pinnedGitBash, missingPin: () => pin().missing }
}

const discovery = gitBashDiscovery()
export const { locateGitBash, installedGitBashes, pinnedGitBash } = discovery

export function checkGitBashPinAtBoot(): void {
  const missing = discovery.missingPin()
  if (missing === undefined) return
  releaseLauncherAltHoldNow()
  try {
    writeSync(2, `Error: unable to find MERCURY_GIT_BASH_PATH at ${missing} — the path does not exist.\n`)
  } catch (error) {
    passedOver(error)
  }
  process.exit(1)
}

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
