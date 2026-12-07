import { homedir } from 'node:os'
import { join } from 'node:path'
import { hostEnv } from '../../platform/environment/hostEnv.js'
import { execFileNoThrowWithCwd } from '../../platform/processes/execFileNoThrow.js'
import { whichSync } from '../../platform/processes/which.js'

export interface AgyFound {
  path: string
  version: string
}

const VERSION_TIMEOUT_MS = 15_000
const UPDATE_TIMEOUT_MS = 10 * 60_000
const VERSION_PATTERN = /\b(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\b/

function agyHomeInstall(platform: NodeJS.Platform): string {
  return platform === 'win32'
    ? join(hostEnv().LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'agy', 'bin', 'agy.exe')
    : join(homedir(), '.local', 'bin', 'agy')
}

export function agyCandidates(platform: NodeJS.Platform = process.platform): string[] {
  const onPath = whichSync(platform === 'win32' ? 'agy.exe' : 'agy')
  return [...new Set([onPath, agyHomeInstall(platform)].filter((p): p is string => p !== null))]
}

export async function readAgyVersion(path: string): Promise<string | null> {
  const run = await execFileNoThrowWithCwd(path, ['--version'], { timeout: VERSION_TIMEOUT_MS })
  if (run.code !== 0) return null
  return VERSION_PATTERN.exec(`${run.stdout}\n${run.stderr}`)?.[1] ?? null
}

export async function findAgy(): Promise<AgyFound | null> {
  for (const path of agyCandidates()) {
    const version = await readAgyVersion(path)
    if (version !== null) return { path, version }
  }
  return null
}

export function agyInstallCommand(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32'
    ? 'irm https://antigravity.google/cli/install.ps1 | iex'
    : 'curl -fsSL https://antigravity.google/cli/install.sh | bash'
}

export async function runAgyUpdate(path: string): Promise<{ ok: boolean; output: string }> {
  const run = await execFileNoThrowWithCwd(path, ['update'], { timeout: UPDATE_TIMEOUT_MS })
  return { ok: run.code === 0, output: [run.stdout, run.stderr].map(s => s.trim()).filter(Boolean).join('\n') }
}
