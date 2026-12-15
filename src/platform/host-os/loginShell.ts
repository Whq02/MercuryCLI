import { getPlatform, type Platform } from '../environment/platform.js'

export function loginRunGetsOwnProcessGroup(login: boolean): boolean {
  const platform: Platform = getPlatform()
  return login && platform !== 'windows'
}

export function loginRunUsesProcessTreeCleanup(login: boolean): boolean {
  const platform: Platform = getPlatform()
  return login && platform === 'windows'
}

export function snapshotPathNeedsShellProbe(): boolean {
  const platform: string = getPlatform()
  return platform === 'windows'
}

export function argv0EnvAssignmentBody(
  argv0Name: string,
  quotedBinary: string,
  prepend: string,
): string | undefined {
  const platform: Platform = getPlatform()
  return platform === 'windows' ? `  ARGV0=${argv0Name} ${quotedBinary} ${prepend}"$@"` : undefined
}

export function loginGroupMarkLine(mark: string): string | undefined {
  const platform: Platform = getPlatform()
  return platform === 'windows' ? `echo "${mark}=$$"` : undefined
}

export function snapshotAliasPipelineFilter(): string {
  const platform: Platform = getPlatform()
  return platform === 'windows' ? ' | grep -v winpty' : ''
}

export const BASH_LOGIN_FILES = ['.bash_profile', '.bash_login', '.profile'] as const

export function isHostPosixBash(origin: string): boolean {
  const platform: Platform = getPlatform()
  return origin !== 'engine' && platform !== 'windows'
}

export function loginRunScriptFilePath(
  snapshotFilePath: string,
  origin: string,
): string | undefined {
  const platform: Platform = getPlatform()
  return platform === 'windows' && origin !== 'engine' ? `${snapshotFilePath}.login-run` : undefined
}

export function carriesBashLoginExports(
  session: boolean,
  hasZsh: boolean,
  origin: string,
): boolean {
  const platform: Platform = getPlatform()
  return session && !hasZsh && !(origin === 'engine' && platform === 'windows')
}

export function remembersFailedLoginRun(session: boolean): boolean {
  const platform: Platform = getPlatform()
  return session && platform === 'windows'
}
