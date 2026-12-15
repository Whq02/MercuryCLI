import { normalizedOsPlatform } from '../../../platform/host-os/programs.js'

type EngineUserPlatform = 'win32' | 'darwin' | 'linux'

function engineUserPlatform(): EngineUserPlatform {
  return normalizedOsPlatform(process.platform)
}

export function engineUserEnv(dir: string): Record<string, string> {
  switch (engineUserPlatform()) {
    case 'win32':
      return { APPDATA: dir }
    case 'darwin':
      return { HOME: dir }
    case 'linux':
      return { XDG_DATA_HOME: dir, XDG_CONFIG_HOME: dir, XDG_CACHE_HOME: dir }
  }
}
