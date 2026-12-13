import { spawn } from 'node:child_process'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { hostEnv } from '../environment/hostEnv.js'
import { getPlatform } from '../environment/platform.js'
import { whichSync } from '../processes/which.js'
import { passedOver } from '../errors/passedOver.js'

type PowerShellEdition = 'core' | 'desktop'

const LINUX_NON_SNAP_CANDIDATES = ['/opt/microsoft/powershell/7/pwsh', '/usr/bin/pwsh']

function resolveSymlink(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

function isUnderSnap(path: string): boolean {
  return path.startsWith('/snap/') || resolveSymlink(path).startsWith('/snap/')
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch (error) {
    passedOver(error)
    return false
  }
}

function candidates(): string[] {
  if (getPlatform() === 'windows') {
    const env = hostEnv()
    const listed = [
      ...(env.PATH ?? '').split(delimiter).filter(Boolean).map(dir => join(dir, 'pwsh.exe')),
      join(env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe'),
      join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ]
    return [...new Set(listed.filter(exe => existsSync(exe)))]
  }
  const pwsh = whichSync('pwsh')
  const powershell = whichSync('powershell')
  const nonSnap = pwsh !== null && getPlatform() === 'linux' && isUnderSnap(pwsh) ? LINUX_NON_SNAP_CANDIDATES.filter(candidate => isFile(candidate) && !isUnderSnap(candidate)) : []
  return [...nonSnap, ...(pwsh === null ? [] : [pwsh]), ...(powershell === null ? [] : [powershell])]
}

function starts(exe: string): boolean {
  try {
    const child = spawn(exe, ['-NoProfile', '-NonInteractive', '-Command', 'exit'], { stdio: 'ignore', windowsHide: true })
    child.on('error', passedOver)
    if (child.pid === undefined) return false
    child.kill()
    return true
  } catch (error) {
    passedOver(error)
    return false
  }
}

let found: string | null | undefined

export function powerShellPath(): string | null {
  if (found === undefined) found = candidates().find(starts) ?? null
  return found
}

export function getPowerShellEdition(): PowerShellEdition | null {
  const path = powerShellPath()
  if (path === null) return null
  const base = (path.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.exe$/, '')
  return base === 'pwsh' ? 'core' : 'desktop'
}
