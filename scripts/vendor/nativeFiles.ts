import type { NativePack } from '../../src/platform/native/pack.ts'

export interface NativeFileSpec {
  stem: string
  packs: readonly NativePack[]
}

export const NATIVE_FILES: readonly NativeFileSpec[] = [
  { stem: 'mercury_native', packs: ['tty', 'embed'] },
  { stem: 'mercury_native_desktop', packs: ['desktop'] },
  { stem: 'mercury_native_voice', packs: ['voice'] },
  { stem: 'mercury_native_whisper', packs: ['whisper'] },
]

export function nativeFileName(spec: NativeFileSpec, platform: string): string {
  return `${spec.stem}.${platform}.node`
}

export function nativeFileOf(pack: NativePack): NativeFileSpec {
  const spec = NATIVE_FILES.find(file => file.packs.includes(pack))
  if (spec === undefined) throw new Error(`no native file holds ${pack}: add it to NATIVE_FILES in scripts/vendor/nativeFiles.ts`)
  return spec
}

export const NATIVE_PACK_CRATES: Record<NativePack, string> = {
  tty: 'mercury_native',
  embed: 'mercury_embed',
  desktop: 'mercury_desktop',
  voice: 'mercury_voice',
  whisper: 'mercury_whisper',
}

export const NATIVE_ENGINE_NAMES = { embed: 'gguf-bert', whisper: 'whisper.cpp' } as const

export function nativeGpuFor(pack: 'embed' | 'whisper', platform: string, arch: string): 'accelerate' | 'metal' | 'none' {
  if (pack === 'embed') return platform === 'darwin' && (arch === 'arm64' || arch === 'x64') ? 'accelerate' : 'none'
  return platform === 'darwin' && arch === 'arm64' ? 'metal' : 'none'
}
