import { flagEnv } from '../substrate/flagRegistry.js'
import type * as bindings from './bindings.js'
import { cpuFloorRefusal, probeCpuFloor, type CpuFloorAnswer, type CpuFloorProbe } from './cpuFloor.js'
import { NATIVE_EXPORTS } from './exports.js'
import { nativeOpenScript } from './open.js'
import { nativeBuildCommandFor, nativeCheckoutRoot, type NativePack } from './pack.js'
import { NATIVE_PACK_DIR_FLAG, openNativePack, resolveNativePack, type Resolved, type Unavailable } from './resolve.js'

export { NATIVE_PACK_DIR_FLAG, nativePackAbsentPrefix, resolveNativePack, type NativePackResolution } from './resolve.js'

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
export type NativePackLoad<P extends NativePack> = ({ state: 'ok'; addon: NativeAddon<P> } & Resolved) | Unavailable

const ADDON_WORDS: Record<NativePack, string> = {
  tty: 'terminal hand-back',
  embed: 'on-device embedding',
  desktop: 'desktop',
  voice: 'voice',
  whisper: 'on-device transcriber',
}

function askFloor(file: string, pack: NativePack): CpuFloorAnswer {
  const library = openNativePack(file)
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

function nativeExportsEverywhere(pack: NativePack): string[] {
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

function openResolved(pack: NativePack, resolved: { state: 'ok' } & Resolved): NativePackLoad<NativePack> {
  const library = openNativePack(resolved.file)
  if (library.state === 'failed') {
    return { state: 'unavailable', note: `the ${ADDON_WORDS[pack]} addon at ${resolved.file} failed to load: ${library.message} — ${loadRemedy(pack, library.message)}` }
  }
  const refusal = stampRefusal(pack, resolved, library.exports) ?? exportRefusal(pack, resolved, library.exports)
  if (refusal !== null) return { state: 'unavailable', note: refusal }
  return { ...resolved, addon: library.exports[pack] as NativeAddon<NativePack> }
}

const loads = new Map<string, NativePackLoad<NativePack>>()

export function loadNativePack<P extends NativePack>(pack: P): NativePackLoad<P> {
  const pinned = `${pack}\n${flagEnv(NATIVE_PACK_DIR_FLAG) ?? ''}`
  let load = loads.get(pinned)
  if (load === undefined) {
    const resolution = resolveNativePack(pack)
    if (resolution.state === 'unavailable') return resolution
    const heldBack = resolution.packs.includes('whisper') ? floorRefusal(pack, resolution) : null
    if (heldBack !== null) return heldBack
    load = openResolved(pack, resolution)
    loads.set(pinned, load)
  }
  return ((load.state === 'ok' ? floorRefusal(pack, load) : null) ?? load) as NativePackLoad<P>
}

export function nativeChildOpen(pack: NativePack): string {
  return `${nativeOpenScript()}.${pack}`
}
