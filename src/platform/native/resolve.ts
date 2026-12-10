import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { flagEnv } from '../substrate/flagRegistry.js'
import { openNativeFile } from './open.js'
import { checkNativePackDir, NATIVE_PACK_PATH, nativeFileAbsentNote, nativePackDirFor, nativePlatform, type NativeManifest, type NativePack, type NativePackRecord } from './pack.js'

export const NATIVE_PACK_DIR_FLAG = 'MERCURY_NATIVE_PACK_DIR'

type NativeSource = 'override' | 'vendored' | 'workspace'

export type Unavailable = { state: 'unavailable'; note: string }
type Found = { dir: string; manifest: NativeManifest; source: NativeSource }
export type Resolved = Found & { file: string; packs: NativePack[]; record: NativePackRecord }

export type NativePackResolution = ({ state: 'ok' } & Resolved) | Unavailable

const PACK_WORDS: Record<NativePack, string> = {
  tty: 'terminal hand-back',
  embed: 'on-device embedding',
  desktop: 'desktop driver',
  voice: 'voice',
  whisper: 'on-device transcriber',
}

export function nativePackAbsentPrefix(pack: NativePack): string {
  return `no ${PACK_WORDS[pack]} pack for `
}

function findNativeDir(): ({ state: 'ok' } & Found) | { state: 'absent' } | Unavailable {
  const override = flagEnv(NATIVE_PACK_DIR_FLAG)
  if (override !== undefined && override.trim() !== '') {
    const check = checkNativePackDir(override)
    if (check.state === 'ok') return { state: 'ok', dir: override, manifest: check.manifest, source: 'override' }
    return { state: 'unavailable', note: `${NATIVE_PACK_DIR_FLAG} is unusable (${check.note})` }
  }
  const moduleDir = path.dirname(fileURLToPath(import.meta.url))
  const platform = nativePlatform()
  const vendored = nativePackDirFor(moduleDir, platform)
  const vendoredCheck = checkNativePackDir(vendored)
  if (vendoredCheck.state === 'ok') return { state: 'ok', dir: vendored, manifest: vendoredCheck.manifest, source: 'vendored' }
  let dir = moduleDir
  for (let i = 0; i < 6; i++) {
    const candidate = nativePackDirFor(dir, platform)
    const check = checkNativePackDir(candidate)
    if (check.state === 'ok') return { state: 'ok', dir: candidate, manifest: check.manifest, source: 'workspace' }
    if (check.state === 'mismatch') return { state: 'unavailable', note: check.note }
    if (existsSync(path.join(dir, 'package.json')) || existsSync(path.join(dir, '.git'))) break
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  if (vendoredCheck.state === 'mismatch') return { state: 'unavailable', note: vendoredCheck.note }
  return { state: 'absent' }
}

export function resolveNativePack(pack: NativePack): NativePackResolution {
  const found = findNativeDir()
  if (found.state === 'unavailable') return found
  const platform = nativePlatform()
  if (found.state === 'absent') {
    return { state: 'unavailable', note: `${nativePackAbsentPrefix(pack)}${platform}: neither ${NATIVE_PACK_PATH}/${platform} beside the bundle nor the checkout's own` }
  }
  const entry = found.manifest.files.find(file => file.packs.includes(pack))
  const record = found.manifest.packs[pack]
  if (entry === undefined || record === undefined) {
    return { state: 'unavailable', note: `${nativePackAbsentPrefix(pack)}${platform}: the native pack at ${found.dir} was built without it` }
  }
  const file = path.join(found.dir, entry.file)
  if (!existsSync(file)) return { state: 'unavailable', note: nativeFileAbsentNote(found.dir, entry.file) }
  return { state: 'ok', dir: found.dir, manifest: found.manifest, source: found.source, file, packs: entry.packs, record }
}

export type Opened = { state: 'ok'; exports: Record<string, unknown> } | { state: 'failed'; message: string }

const opened = new Map<string, Opened>()

export function openNativePack(file: string): Opened {
  const key = path.resolve(file)
  const known = opened.get(key)
  if (known !== undefined) return known
  let result: Opened
  try {
    result = { state: 'ok', exports: openNativeFile(key) }
  } catch (error) {
    result = { state: 'failed', message: error instanceof Error ? error.message : String(error) }
  }
  opened.set(key, result)
  return result
}
