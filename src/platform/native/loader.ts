import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { flagEnv } from '../substrate/flagRegistry.js'
import type * as bindings from './bindings.js'
import { cpuFloorRefusal, probeCpuFloor, resetCpuFloorForTest, type CpuFloorAnswer, type CpuFloorProbe } from './cpuFloor.js'
import { NATIVE_EXPORTS } from './exports.js'
import { nativeOpenScript, openNativeFile } from './open.js'
import {
  checkNativePackDir,
  NATIVE_PACK_PATH,
  nativeBuildCommandFor,
  nativeCheckoutRoot,
  nativeFileAbsentNote,
  nativePackDirFor,
  nativePlatform,
  type NativeManifest,
  type NativePack,
  type NativePackRecord,
} from './pack.js'

export const NATIVE_PACK_DIR_FLAG = 'MERCURY_NATIVE_PACK_DIR'

type Bindings = {
  tty: typeof bindings.tty
  embed: typeof bindings.embed
  desktop: typeof bindings.desktop
  voice: typeof bindings.voice
  whisper: typeof bindings.whisper
}
type Built = typeof NATIVE_EXPORTS
type Everywhere<P extends NativePack> = Built['darwin'][P][number] & Built['linux'][P][number] & Built['win32'][P][number]

export type NativeAddon<P extends NativePack> = Pick<Bindings[P], Everywhere<P> & keyof Bindings[P]> & Partial<Bindings[P]>
export type NativeSource = 'override' | 'vendored' | 'workspace'

type Unavailable = { state: 'unavailable'; note: string }
type Found = { dir: string; manifest: NativeManifest; source: NativeSource }
type Resolved = Found & { file: string; packs: NativePack[]; record: NativePackRecord }

export type NativePackResolution = ({ state: 'ok' } & Resolved) | Unavailable
export type NativePackLoad<P extends NativePack> = ({ state: 'ok'; addon: NativeAddon<P> } & Resolved) | Unavailable

const PACK_WORDS: Record<NativePack, string> = {
  tty: 'terminal hand-back',
  embed: 'on-device embedding',
  desktop: 'desktop driver',
  voice: 'voice',
  whisper: 'on-device transcriber',
}

const ADDON_WORDS: Record<NativePack, string> = {
  tty: 'terminal hand-back',
  embed: 'on-device embedding',
  desktop: 'desktop',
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

type Opened = { state: 'ok'; exports: Record<string, unknown> } | { state: 'failed'; message: string }

const opened = new Map<string, Opened>()

function open(file: string): Opened {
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

function askFloor(file: string, pack: NativePack): CpuFloorAnswer {
  const library = open(file)
  if (library.state === 'failed') throw new Error(library.message)
  const namespace = library.exports[pack] as { cpuFloor?: () => CpuFloorAnswer } | undefined
  if (typeof namespace?.cpuFloor !== 'function') throw new Error('the addon exports no cpuFloor()')
  return namespace.cpuFloor()
}

type Host = { arch?: string; platform?: string }

function floorOf(pack: 'embed' | 'whisper', resolved: Resolved, host: Host = {}): CpuFloorProbe {
  if (resolved.packs.includes('whisper')) return probeCpuFloor({ ...host, file: resolved.file, pack })
  return probeCpuFloor({ ...host, file: resolved.file, ask: () => askFloor(resolved.file, pack) })
}

export function nativeCpuFloor(pack: 'embed' | 'whisper', host: Host = {}): CpuFloorProbe {
  const resolution = resolveNativePack(pack)
  return resolution.state === 'ok' ? floorOf(pack, resolution, host) : probeCpuFloor(host)
}

function loadRemedy(pack: NativePack, message: string): string {
  if (pack === 'voice' && process.platform === 'linux' && /libasound/.test(message)) {
    return "install ALSA's runtime library (libasound2 on Debian and Ubuntu, alsa-lib on Fedora and Arch)"
  }
  return `rebuild it: ${nativeBuildCommandFor(pack)}`
}

export function nativeExportsEverywhere(pack: NativePack): string[] {
  const { darwin, linux, win32 } = NATIVE_EXPORTS
  return darwin[pack].filter(name => (linux[pack] as readonly string[]).includes(name) && (win32[pack] as readonly string[]).includes(name))
}

function stampRefusal(pack: NativePack, resolved: Resolved, exports: Record<string, unknown>): string | null {
  if (resolved.source !== 'vendored' || typeof MACRO === 'undefined' || typeof MACRO.VERSION !== 'string') return null
  const stamp = typeof exports.version === 'function' ? String((exports.version as () => unknown)()) : ''
  if (stamp === MACRO.VERSION) return null
  const remedy = nativeCheckoutRoot() !== null ? 'rebuild the bundle: bun run build.ts' : 'install the complete Mercury archive for this platform'
  return `the ${ADDON_WORDS[pack]} addon at ${resolved.file} is ${stamp === '' ? 'unstamped' : `stamped ${stamp}`} and this is Mercury ${MACRO.VERSION} — ${remedy}`
}

function exportRefusal(pack: NativePack, resolved: Resolved, exports: Record<string, unknown>): string | null {
  const namespace = exports[pack]
  if (typeof namespace !== 'object' || namespace === null) {
    return `the ${ADDON_WORDS[pack]} addon at ${resolved.file} holds no ${pack} namespace — rebuild it: ${nativeBuildCommandFor(pack)}`
  }
  for (const name of nativeExportsEverywhere(pack)) {
    if (typeof (namespace as Record<string, unknown>)[name] !== 'function') {
      return `the ${ADDON_WORDS[pack]} addon at ${resolved.file} exports no ${name}() — rebuild it: ${nativeBuildCommandFor(pack)}`
    }
  }
  return null
}

function floorRefusal(pack: NativePack, resolved: Resolved): Unavailable | null {
  if (pack !== 'embed' && pack !== 'whisper') return null
  const floor = floorOf(pack, resolved)
  if (floor.state === 'met') return null
  return { state: 'unavailable', note: pack === 'embed' ? `${cpuFloorRefusal(floor)}; word match serves` : cpuFloorRefusal(floor) }
}

function loadResolved(pack: NativePack, resolved: { state: 'ok' } & Resolved): NativePackLoad<NativePack> {
  const askedInHelper = resolved.packs.includes('whisper')
  const before = askedInHelper ? floorRefusal(pack, resolved) : null
  if (before !== null) return before
  const library = open(resolved.file)
  if (library.state === 'failed') {
    return { state: 'unavailable', note: `the ${ADDON_WORDS[pack]} addon at ${resolved.file} failed to load: ${library.message} — ${loadRemedy(pack, library.message)}` }
  }
  const refusal = stampRefusal(pack, resolved, library.exports) ?? exportRefusal(pack, resolved, library.exports)
  if (refusal !== null) return { state: 'unavailable', note: refusal }
  return (askedInHelper ? null : floorRefusal(pack, resolved)) ?? { ...resolved, addon: library.exports[pack] as NativeAddon<NativePack> }
}

const loads = new Map<NativePack, NativePackLoad<NativePack>>()

export function loadNativePack<P extends NativePack>(pack: P): NativePackLoad<P> {
  const known = loads.get(pack)
  if (known !== undefined) return known as NativePackLoad<P>
  const resolution = resolveNativePack(pack)
  if (resolution.state === 'unavailable') return resolution
  const load = loadResolved(pack, resolution)
  loads.set(pack, load)
  return load as NativePackLoad<P>
}

export function nativeChildOpen(pack: NativePack): string {
  return `${nativeOpenScript()}.${pack}`
}

export function resetNativeForTest(): void {
  loads.clear()
  for (const [file, result] of opened) if (result.state === 'failed') opened.delete(file)
  resetCpuFloorForTest()
}
