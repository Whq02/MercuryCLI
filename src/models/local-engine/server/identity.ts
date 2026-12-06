import { accessSync, constants } from 'node:fs'
import { cpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { MERCURY_VERSION } from '../../../platform/product/product.js'
import { passedOver } from '../../../platform/errors/passedOver.js'

export const ENGINE_SERVED_BY = 'mercury-llamacpp'
export const ENGINE_OWNER = 'mercury'
export const ENGINE_FLAG = '--local-engine'
export const ENGINE_BUNDLE = 'local-engine.mjs'
export const ENGINE_VERSION = MERCURY_VERSION
export const ENGINE_WORDS = "Mercury's engine"
export const ENGINE_SENTENCE = "served by Mercury's engine on this machine"
export const ENGINE_SPEAKER = 'mercury-engine'
export const ENGINE_USER_AGENT = `mercury-engine/${ENGINE_VERSION}`
export const ENGINE_CHILD_PREFIX = '[llama.cpp] '
export const LLAMACPP_RELEASE = { build: 'b12977', commit: '1579b02545274244eb159d204218d8dfab37baf0' } as const
export const LLAMACPP_RELEASE_ASSETS = {
  'win32-x64': {
    name: 'llama-b12977-bin-win-cpu-x64.zip',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-win-cpu-x64.zip',
    bytes: 25_598_865,
    sha256: '1c61e1b217253870cd32b1f8b066c8d9873776b30a3f26720f33468361dd78f8',
  },
  'darwin-arm64': {
    name: 'llama-b12977-bin-macos-arm64.tar.gz',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-macos-arm64.tar.gz',
    bytes: 17_066_377,
    sha256: '3eca6041c3a4e1a42c56136c34b88c55f5dc52028b8947f3e688548de1d7b1c9',
  },
} as const
export const LLAMACPP_RUNTIME_BIN = ['.local', 'share', 'mercury-host', 'runtime', 'llama.cpp', 'build', 'bin'] as const

export type LlamaReleaseAsset = { name: string; url: string; bytes: number; sha256: string }

export function llamaReleaseAsset(platform: NodeJS.Platform, arch: string): LlamaReleaseAsset | undefined {
  const key = `${platform}-${arch}`
  return Object.hasOwn(LLAMACPP_RELEASE_ASSETS, key) ? LLAMACPP_RELEASE_ASSETS[key as keyof typeof LLAMACPP_RELEASE_ASSETS] : undefined
}

export function engineChildPidFile(port: number): string {
  return join(tmpdir(), 'mercury-engine', `port-${port}.pid`)
}

export function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch (error) {
    passedOver(error)
    return false
  }
}

export function llamaCppWords(engine: { build?: string; commit?: string } | undefined): string {
  if (engine === undefined) return 'llama.cpp'
  const build = engine.build !== undefined && engine.build !== '1' ? `b${engine.build.replace(/^b/, '')}` : undefined
  const commit = engine.commit?.slice(0, 7)
  return ['llama.cpp', build ?? commit].filter(part => part !== undefined).join(' ')
}

export function engineVersionLine(): string {
  return `Mercury engine ${ENGINE_VERSION}`
}

export function cpuModelWords(model: string | undefined = cpus()[0]?.model): string | undefined {
  if (model === undefined) return undefined
  const words = model
    .replace(/\((?:R|TM|tm|r)\)/g, '')
    .replace(/\bCPU\b/g, '')
    .replace(/@\s*[\d.]+\s*GHz/gi, '')
    .replace(/\d+-Core Processor/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
  return words === '' ? undefined : words
}
