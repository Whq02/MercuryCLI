import { lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { samePathCase } from '../host-os/paths.js'

export const WIN32_COMPILE_CACHE_DIR_MAX = 200

export function compileCacheDirUsable(dir: string, platform: string = process.platform): boolean {
  if (platform !== 'win32') return true
  if (dir.startsWith('\\\\?\\')) return true
  return dir.length <= WIN32_COMPILE_CACHE_DIR_MAX
}

export const VERSION_CACHES = '.compile-cache'
export const VERSION_CACHE_OWNER = '.mercury-version-caches'
const realDir = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true
export const managedCacheDir = (versionsDir: string, version: string): string => join(versionsDir, VERSION_CACHES, version)

export function ownsVersionCaches(versionsDir: string): boolean {
  const root = join(versionsDir, VERSION_CACHES)
  return realDir(root) && lstatSync(join(root, VERSION_CACHE_OWNER), { throwIfNoEntry: false })?.isFile() === true
}

export function launchCacheDir(home: string, versionsDir: string, payloadDir: string | null): string {
  const legacy = join(home, 'compile-cache')
  if (!payloadDir || !ownsVersionCaches(versionsDir)) return legacy
  const dir = managedCacheDir(versionsDir, basename(payloadDir))
  if (!realDir(dir)) return legacy
  const parent = resolve(dirname(payloadDir))
  return samePathCase(parent, resolve(versionsDir)) || samePathCase(realpathSync.native(parent), realpathSync.native(versionsDir)) ? dir : legacy
}
