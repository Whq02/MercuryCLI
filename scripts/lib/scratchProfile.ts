import { join } from 'node:path'

export function scratchProfile(home: string, temp = join(home, 'tmp')): Record<string, string> {
  return {
    HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local'),
    XDG_CACHE_HOME: join(home, '.cache'), XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local', 'share'),
    TEMP: temp, TMP: temp, TMPDIR: temp,
  }
}
