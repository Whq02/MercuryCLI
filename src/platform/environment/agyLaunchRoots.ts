import { homedir } from 'node:os'
import { pathModuleFor } from '../host-os/paths.js'
import { programSearchDirs } from '../host-os/programs.js'
import { passedOver } from '../errors/passedOver.js'
import { isRecord } from '../primitives/isRecord.js'
import { spawnSelfStamped, stampSpawnReceipt } from '../substrate/envStamps.js'
import { flagEnv, stampFlagOnEnv } from '../substrate/flagRegistry.js'
import { hostEnv } from './hostEnv.js'

const ROOTS_ENV = 'MERCURY_AGY_LAUNCH_ROOTS'

export function agyLaunchPath(path: string, platform: NodeJS.Platform = process.platform, cwd?: string): string {
  const paths = pathModuleFor(platform)
  if (!path) return ''
  return programSearchDirs(path, platform).flatMap(dir => {
    if (paths.isAbsolute(dir)) return [dir]
    try {
      return [paths.resolve(cwd ?? '.', dir)]
    } catch (error) {
      passedOver(error)
      return []
    }
  }).join(paths.delimiter)
}

function readRoots(): { path: string; home: string; localAppData?: string } {
  const raw = flagEnv(ROOTS_ENV)
  if (raw !== undefined && spawnSelfStamped().get(ROOTS_ENV) === raw) {
    try {
      const roots: unknown = JSON.parse(raw)
      if (isRecord(roots) && typeof roots.path === 'string' && typeof roots.home === 'string' && (roots.localAppData === undefined || typeof roots.localAppData === 'string')) {
        return { path: roots.path, home: roots.home, localAppData: roots.localAppData }
      }
    } catch (error) {
      passedOver(error)
    }
  }
  return { path: agyLaunchPath(hostEnv().PATH ?? ''), home: homedir(), localAppData: hostEnv().LOCALAPPDATA }
}

export const agyLaunchRoots = Object.freeze(readRoots())

export function stampAgyLaunchRoots(env: NodeJS.ProcessEnv): void {
  stampFlagOnEnv(env, ROOTS_ENV, JSON.stringify(agyLaunchRoots))
  stampSpawnReceipt(env, [ROOTS_ENV])
}
