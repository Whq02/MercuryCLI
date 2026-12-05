import { cpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { MERCURY_VERSION } from '../../../platform/product/product.js'

export const ADAPTER_SERVED_BY = 'mercury-llamacpp'
export const ADAPTER_FLAG = '--tensorfold-adapter'
export const ADAPTER_BUNDLE = 'tensorfold-adapter.mjs'
export const ADAPTER_VERSION = MERCURY_VERSION
export const ADAPTER_NAME = 'TensorFold adapter'
export const ADAPTER_ENGINE_WORDS = "Mercury's engine"
export const ADAPTER_SENTENCE = "served by Mercury's engine on this machine until TensorFold ships for Windows"
export const ADAPTER_HEADING_WORDS = "served by Mercury's engine until TensorFold ships for Windows"
export const ADAPTER_NO_SHARING_WORDS = 'not shared · sharing from Mercury\'s engine comes later'
export const ADAPTER_SPEAKER = 'tensorfold-adapter'
export const ADAPTER_CHILD_PREFIX = '[llama.cpp] '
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

export function adapterChildPidFile(port: number): string {
  return join(tmpdir(), 'mercury-tensorfold-adapter', `port-${port}.pid`)
}

export function servedByAdapter(servedBy: string | undefined): boolean {
  return servedBy === ADAPTER_SERVED_BY
}

export function isAdapterEntry(binary: string): boolean {
  return /\.(?:mjs|ts|tsx)$/.test(binary)
}

export function tensorFoldEngineLabel(version: string | undefined, servedBy?: string): string {
  if (servedByAdapter(servedBy)) return `${ADAPTER_NAME}${version ? ` ${version}` : ''} (${ADAPTER_ENGINE_WORDS})`
  return version ? `TensorFold ${version}` : 'TensorFold'
}

export function llamaCppWords(engine: { build?: string; commit?: string } | undefined): string {
  if (engine === undefined) return 'llama.cpp'
  const build = engine.build !== undefined && engine.build !== '1' ? `b${engine.build.replace(/^b/, '')}` : undefined
  const commit = engine.commit?.slice(0, 7)
  return ['llama.cpp', build ?? commit].filter(part => part !== undefined).join(' ')
}

export function adapterVersionLine(): string {
  return `Mercury ${ADAPTER_NAME} ${ADAPTER_VERSION}`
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
