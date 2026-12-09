import { existsSync, lstatSync, readlinkSync } from 'node:fs'
import { join } from 'node:path'

const LAUNCHER_LINK = '../runtime/current/mercury'
export const LAUNCHER_REDEPLOY = ['bash', 'scripts/ops/deploy-launcher.sh'] as const

const RETIRED_HOME_ARTIFACTS = [
  'patches.json',
  'patches.d',
  'splash.mjs',
  'splash-core.mjs',
] as const

interface DeployedAssetsAssessment {
  status: 'ok' | 'warn' | 'stale' | 'info'
  evidence: string
  fix?: string
  launcherStale: boolean
  cruft: string[]
}

function launcherState(home: string): 'absent' | 'linked' | 'other' {
  const path = join(home, 'bin', 'mercury')
  const entry = lstatSync(path, { throwIfNoEntry: false })
  if (entry === undefined) return 'absent'
  return entry.isSymbolicLink() && readlinkSync(path) === LAUNCHER_LINK ? 'linked' : 'other'
}

export function assessDeployedAssets(home: string): DeployedAssetsAssessment {
  const launcher = launcherState(home)
  const launcherStale = launcher === 'other'
  const cruft = RETIRED_HOME_ARTIFACTS.filter(name => existsSync(join(home, name)))
  const parts: string[] = []
  if (launcher === 'linked') parts.push('bin/mercury starts the native launcher of runtime/current')
  if (launcherStale) parts.push(`bin/mercury is not the link to runtime/current/mercury`)
  if (cruft.length > 0) parts.push(`retired artifact(s) linger: ${cruft.join(', ')}`)

  if (launcherStale) {
    return { status: 'stale', evidence: parts.join(' · '), fix: `Redeploy: ${LAUNCHER_REDEPLOY.join(' ')}`, launcherStale, cruft }
  }
  if (cruft.length > 0) {
    return {
      status: 'warn',
      evidence: parts.join(' · '),
      fix: `Delete from ${home}: ${cruft.join(', ')} (the runtime boots as built — nothing is patched at launch)`,
      launcherStale,
      cruft,
    }
  }
  if (launcher === 'absent') {
    return { status: 'info', evidence: `nothing deployed to ${home} (direct-run setup) — drift n/a`, launcherStale, cruft }
  }
  return { status: 'ok', evidence: parts.join(' · '), launcherStale, cruft }
}
