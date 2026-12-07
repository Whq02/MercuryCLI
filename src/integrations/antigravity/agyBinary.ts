import { homedir } from 'node:os'
import { join } from 'node:path'
import { isProofShapeRun } from '../../models/roads/privacyLevel.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'
import { resolveProgramInPath } from '../../platform/host-os/programs.js'
import { execFileNoThrowWithCwd } from '../../platform/processes/execFileNoThrow.js'
import { flagEnv } from '../../platform/substrate/flagRegistry.js'

export interface AgyFound {
  path: string
  version: string
}

export interface AgyLookupWorld {
  platform: NodeJS.Platform
  path: string
  home: string
  localAppData?: string
}

const VERSION_TIMEOUT_MS = 15_000
const UPDATE_TIMEOUT_MS = 10 * 60_000
const VERSION_PATTERN = /\b(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\b/

export function agyLookupCandidates(world: AgyLookupWorld): string[] {
  const onPath = resolveProgramInPath(world.platform === 'win32' ? 'agy.exe' : 'agy', world.path, world.platform)
  const atHome =
    world.platform === 'win32'
      ? join(world.localAppData || join(world.home, 'AppData', 'Local'), 'agy', 'bin', 'agy.exe')
      : join(world.home, '.local', 'bin', 'agy')
  return [...new Set([onPath, atHome].filter((p): p is string => p !== null))]
}

export function agyCandidates(): string[] {
  const named = flagEnv('MERCURY_AGY_PATH')
  if (named !== undefined && named !== '') return named === 'none' ? [] : [named]
  if (isProofShapeRun()) return []
  return agyLookupCandidates({ platform: process.platform, path: hostEnv().PATH ?? '', home: homedir(), localAppData: hostEnv().LOCALAPPDATA })
}

export async function readAgyVersion(path: string): Promise<string | null> {
  const run = await execFileNoThrowWithCwd(path, ['--version'], { timeout: VERSION_TIMEOUT_MS })
  if (run.code !== 0) return null
  return VERSION_PATTERN.exec(`${run.stdout}\n${run.stderr}`)?.[1] ?? null
}

export async function findAgy(candidates: readonly string[] = agyCandidates()): Promise<AgyFound | null> {
  for (const path of candidates) {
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
